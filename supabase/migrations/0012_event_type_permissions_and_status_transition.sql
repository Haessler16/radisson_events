-- ============================================================================
-- Radisson Eventos — 0012 Permissões de tipos, invariante de período e transição
--
-- Aplicar DEPOIS de 0001–0011, primeiro em staging.
--
-- Esta migration é incremental e não remove dados de negócio:
--
--   1. `event_types` passa a ter o mesmo modelo de `events`:
--        SELECT  → qualquer usuário autenticado (consulta);
--        escrita → somente public.is_admin().
--      A policy permissiva `authenticated_access_event_types` (0005) é removida.
--
--   2. Reforça no banco a invariante do período operacional:
--        edição encerrada ou arquivada nunca fica com is_current_period = true.
--      Edições legadas nesse estado são retiradas do período (o estado
--      comercial em si não é alterado e nenhuma reserva é tocada). Em
--      seguida, a migration exige que ainda exista ao menos uma edição
--      válida no período; caso contrário, aborta e reverte tudo.
--
--   3. Cria `change_event_edition_status`, transacional e serializada pelo
--      MESMO advisory lock de `set_current_period` (0010):
--        * valida o ator (admin ou service_role);
--        * recusa encerrar/arquivar a última edição válida do período com o
--          código `last_current_edition`;
--        * retira da edição do período quando ela vira closed/archived;
--        * registra auditoria na mesma transação.
--
-- A garantia "período nunca vazio" é mantida por:
--   * `set_current_period` exige ao menos uma edição;
--   * `change_event_edition_status` recusa a última edição válida;
--   * ambos usam pg_advisory_xact_lock(hashtext('set_current_period')),
--     eliminando a corrida entre fechar a última edição e trocar o período.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. event_types: leitura para autenticados, escrita somente admin
-- ---------------------------------------------------------------------------
alter table public.event_types enable row level security;

drop policy if exists authenticated_access_event_types on public.event_types;

drop policy if exists event_types_select_authenticated on public.event_types;
create policy event_types_select_authenticated
  on public.event_types for select to authenticated
  using (true);

drop policy if exists event_types_insert_admin on public.event_types;
create policy event_types_insert_admin
  on public.event_types for insert to authenticated
  with check (public.is_admin());

drop policy if exists event_types_update_admin on public.event_types;
create policy event_types_update_admin
  on public.event_types for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists event_types_delete_admin on public.event_types;
create policy event_types_delete_admin
  on public.event_types for delete to authenticated
  using (public.is_admin());

revoke all on public.event_types from anon;
grant select, insert, update, delete on public.event_types to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Invariante: closed/archived nunca no período operacional atual
-- ---------------------------------------------------------------------------
-- Normaliza eventuais linhas legadas antes de aplicar a constraint. A flag é
-- derivada; o status da edição e as reservas permanecem intactos.
update public.events
set is_current_period = false
where is_current_period = true
  and status in ('closed', 'archived');

-- Depois da normalização, o período NÃO pode ficar vazio. Se todas as
-- edições que estavam no período eram encerradas/arquivadas, a exceção
-- abaixo cancela a transação inteira: a normalização acima é desfeita, a
-- migration não é aplicada e nenhum estado comercial é escolhido
-- automaticamente.
do $$
begin
  if not exists (
    select 1
    from public.events
    where is_current_period = true
      and status not in ('closed', 'archived')
  ) then
    raise exception
      'A migration 0012 não pode ser aplicada: o período operacional ficaria vazio após remover edições encerradas ou arquivadas. Inclua ao menos uma edição em planejamento ou aberta no período atual (is_current_period = true) antes de aplicar esta migration.'
      using errcode = '23514';
  end if;
end;
$$;

alter table public.events
  drop constraint if exists events_current_period_not_archived;

alter table public.events
  drop constraint if exists events_current_period_status_check;

alter table public.events
  add constraint events_current_period_status_check
  check (not (is_current_period and status in ('closed', 'archived')));

-- ---------------------------------------------------------------------------
-- 3. Transição de estado atômica e serializada com a troca de período
-- ---------------------------------------------------------------------------
create or replace function public.change_event_edition_status(
  p_event_id uuid,
  p_status text,
  p_actor_employee_id uuid,
  p_actor_user_id text,
  p_request_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before public.events%rowtype;
  v_actor_id uuid := p_actor_employee_id;
  v_actor_user_id text := auth.uid()::text;
  v_is_current boolean;
  v_changed boolean := false;
begin
  -- SECURITY DEFINER ignora RLS. Repetimos a regra de `events_update_admin`.
  if coalesce(auth.role(), '') <> 'service_role' then
    if v_actor_user_id is null then
      raise exception 'Sessão necessária.' using errcode = '42501';
    end if;
    if not public.is_admin() then
      raise exception 'Apenas administradores podem alterar o estado de uma edição.'
        using errcode = '42501';
    end if;
  end if;

  if p_status is null or p_status not in ('planning', 'open', 'closed', 'archived') then
    raise exception 'Estado de edição inválido.' using errcode = '22023';
  end if;

  -- Mesmo lock de set_current_period: fechar a última edição e trocar o
  -- período não podem se intercalar.
  perform pg_advisory_xact_lock(hashtext('set_current_period'));

  select * into v_before
  from public.events
  where id = p_event_id
  for update;

  if not found then
    raise exception 'Evento não encontrado.' using errcode = 'P0002';
  end if;

  v_is_current := v_before.is_current_period;

  if coalesce(v_before.status, 'open') = p_status then
    return jsonb_build_object(
      'ok', true,
      'changed', false,
      'status', v_before.status,
      'isCurrentPeriod', v_is_current
    );
  end if;

  -- Encerrar/arquivar a última edição válida esvaziaria o período. `planning`
  -- continua válido para o período; `closed`/`archived`, não.
  if p_status in ('closed', 'archived') and v_before.is_current_period then
    if not exists (
      select 1
      from public.events e
      where e.id <> p_event_id
        and e.is_current_period = true
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    ) then
      return jsonb_build_object(
        'ok', false,
        'code', 'last_current_edition',
        'status', v_before.status,
        'isCurrentPeriod', v_is_current
      );
    end if;
    v_is_current := false;
  end if;

  -- Ator operacional precisa existir e estar ativo; senão fica como
  -- "Operação compartilhada" na auditoria.
  if v_actor_id is not null and not exists (
    select 1 from public.employees where id = v_actor_id and active
  ) then
    v_actor_id := null;
  end if;

  update public.events
  set status = p_status,
      is_current_period = v_is_current
  where id = p_event_id;

  v_changed := true;

  insert into public.audit_logs (
    entity_type, entity_id, action, actor_employee_id, actor_user_id, actor_label,
    request_id, before_state, after_state, metadata
  ) values (
    'event', p_event_id, 'estado_edicao_alterado',
    v_actor_id, v_actor_user_id,
    coalesce(
      (select e.name from public.employees e where e.id = v_actor_id),
      'Operação compartilhada'
    ),
    p_request_id,
    to_jsonb(v_before),
    jsonb_build_object(
      'id', p_event_id,
      'status', p_status,
      'isCurrentPeriod', v_is_current
    ),
    jsonb_build_object(
      'estadoAnterior', v_before.status,
      'estadoNovo', p_status,
      'saiuDoPeriodo', v_before.is_current_period and not v_is_current
    )
  );

  return jsonb_build_object(
    'ok', true,
    'changed', v_changed,
    'status', p_status,
    'isCurrentPeriod', v_is_current
  );
end;
$$;

revoke all on function public.change_event_edition_status(uuid, text, uuid, text, text) from public;
grant execute on function public.change_event_edition_status(uuid, text, uuid, text, text)
  to authenticated;
grant execute on function public.change_event_edition_status(uuid, text, uuid, text, text)
  to service_role;

commit;
