-- ============================================================================
-- Radisson Eventos — 0010 Troca atômica do período operacional atual
--
-- Aplicar DEPOIS de 0001–0009, primeiro em staging.
--
-- Antes desta migration a troca de período fazia uma chamada REST por edição.
-- Uma falha no meio da sequência deixava bandeiras parcialmente atualizadas.
-- Agora `set_current_period` faz tudo em uma única transação:
--   1. exige ao menos uma edição (e no máximo 50);
--   2. verifica que todas as edições existem;
--   3. recusa edições encerradas ou arquivadas;
--   4. atualiza todas as bandeiras `is_current_period` de uma vez;
--   5. registra a auditoria da operação;
--   6. qualquer erro desfaz o conjunto inteiro (rollback implícito).
--
-- Não remove colunas, não altera reservas e não muda preços/data das edições.
-- ============================================================================

begin;

create or replace function public.set_current_period(
  p_event_ids uuid[],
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
  v_ids uuid[];
  v_count integer;
  v_selected integer;
  v_blocked text;
  v_before jsonb;
  v_after jsonb;
  v_changed integer := 0;
  v_actor_id uuid := p_actor_employee_id;
  v_actor_user_id text := auth.uid()::text;
  v_names jsonb;
begin
  -- SECURITY DEFINER ignora RLS. A troca de período é uma edição em `events`,
  -- que a policy events_update_admin libera apenas para administradores.
  -- Repetimos a mesma regra aqui para não abrir um caminho alternativo.
  -- service_role é o papel de sistema (sem JWT de usuário) e continua liberado.
  if coalesce(auth.role(), '') <> 'service_role' then
    if v_actor_user_id is null then
      raise exception 'Sessão necessária.' using errcode = '42501';
    end if;
    if not public.is_admin() then
      raise exception 'Apenas administradores podem alterar o período atual.'
        using errcode = '42501';
    end if;
  end if;

  -- Normaliza a seleção: remove duplicatas e ordena para auditoria estável.
  select array_agg(id order by id)
    into v_ids
  from (select distinct id from unnest(coalesce(p_event_ids, '{}'::uuid[])) as id) t
  where id is not null;

  v_count := coalesce(array_length(v_ids, 1), 0);
  if v_count = 0 then
    raise exception 'Selecione ao menos uma edição para o período atual.' using errcode = '22023';
  end if;
  if v_count > 50 then
    raise exception 'Selecione no máximo 50 edições para o período atual.' using errcode = '22023';
  end if;

  -- Serializa trocas concorrentes de período.
  perform pg_advisory_xact_lock(hashtext('set_current_period'));

  -- 2. Todas as edições precisam existir.
  select count(*) into v_selected from public.events where id = any(v_ids);
  if v_selected <> v_count then
    raise exception 'Evento não encontrado.' using errcode = 'P0002';
  end if;

  -- 3. Edição encerrada ou arquivada nunca entra no período atual.
  select string_agg(name, ', ' order by name)
    into v_blocked
  from public.events
  where id = any(v_ids)
    and status in ('closed', 'archived');
  if v_blocked is not null then
    raise exception 'A edição % está encerrada ou arquivada e não pode fazer parte do período atual.',
      v_blocked using errcode = '22023';
  end if;

  -- Ator operacional precisa existir e estar ativo; senão fica como
  -- "Operação compartilhada" na auditoria.
  if v_actor_id is not null and not exists (
    select 1 from public.employees where id = v_actor_id and active
  ) then
    v_actor_id := null;
  end if;

  -- Estado anterior, para a auditoria.
  select coalesce(jsonb_agg(id order by id), '[]'::jsonb)
    into v_before
  from public.events
  where is_current_period;

  -- 4. Atualiza todas as bandeiras de uma vez. Só linhas que realmente mudam.
  update public.events
  set is_current_period = (id = any(v_ids))
  where is_current_period is distinct from (id = any(v_ids));
  get diagnostics v_changed = row_count;

  v_after := to_jsonb(v_ids);

  -- 5. Auditoria na mesma transação.
  if v_changed > 0 then
    select coalesce(jsonb_agg(name order by name), '[]'::jsonb)
      into v_names
    from public.events
    where id = any(v_ids);

    insert into public.audit_logs (
      entity_type, entity_id, action, actor_employee_id, actor_user_id, actor_label,
      request_id, before_state, after_state, metadata
    ) values (
      'event_period', 'current', 'periodo_atual_alterado',
      v_actor_id, v_actor_user_id,
      coalesce(
        (select e.name from public.employees e where e.id = v_actor_id),
        'Operação compartilhada'
      ),
      p_request_id,
      jsonb_build_object('eventIds', v_before),
      jsonb_build_object('eventIds', v_after),
      jsonb_build_object('edicoes', v_names)
    );
  end if;

  return jsonb_build_object(
    'eventIds', v_after,
    'changed', v_changed
  );
end;
$$;

revoke all on function public.set_current_period(uuid[], uuid, text, text) from public;
grant execute on function public.set_current_period(uuid[], uuid, text, text) to authenticated;
grant execute on function public.set_current_period(uuid[], uuid, text, text) to service_role;

commit;
