-- ============================================================================
-- Radisson Eventos — 0013 Papéis e permissões
--
-- Aplicar DEPOIS de 0001–0012, primeiro em staging. NÃO aplicar remotamente
-- sem revisão e aprovação.
--
-- Esta migration é incremental e NÃO reatribui papéis existentes:
--   * admins atuais continuam admin; operators atuais continuam operator;
--   * nenhum owner é criado automaticamente;
--   * ausência de linha em `user_roles` continua significando `operator`.
--
-- Conteúdo:
--   1. `user_roles.role` passa a aceitar owner/admin/eventos/operator.
--   2. `is_admin()` passa a reconhecer owner e admin (owner herda as
--      capacidades administrativas atuais sem reescrever 30+ políticas).
--   3. `is_owner()`, `can_manage_tables()`, `can_view_analytics()` e
--      `current_app_role()` centralizam a consulta de papel.
--   4. `bootstrap_owner(email)` (manual, somente service_role) cria o
--      primeiro owner; é idempotente para o mesmo usuário e serializado.
--   5. `admin_set_user_role(user_id, role, request_id)` (RPC para
--      authenticated, com autorização interna): admin administra papéis
--      comuns; somente owner concede/revoga owner; nunca deixa o sistema sem
--      owner.
--   6. Trigger `user_roles_audit` registra INSERT/UPDATE/DELETE em
--      `audit_logs`, inclusive alterações feitas por SQL direto.
--   7. Políticas de `employees`: leitura E escrita para os quatro papéis
--      autenticados (decisão de produto registrada na Ficha 02).
--
-- Nenhuma outra política é alterada: as que usam `is_admin()` continuam
-- restritas a owner/admin.
--
-- Procedimento manual de bootstrap (operador de confiança, uma única vez):
--   -- via service_role (ex.: SQL editor do Supabase ou backend confiável):
--   select public.bootstrap_owner('pessoa@exemplo.com');
--   A função não é executável por authenticated/anon e não há rota HTTP.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Papéis permitidos (compatível com admin/operator existentes)
-- ---------------------------------------------------------------------------
alter table public.user_roles
  drop constraint if exists user_roles_role_check;

alter table public.user_roles
  add constraint user_roles_role_check
  check (role in ('owner', 'admin', 'eventos', 'operator'));

revoke all on public.user_roles from anon;
revoke insert, update, delete on public.user_roles from authenticated;
grant select on public.user_roles to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Helpers de papel (SECURITY DEFINER, search_path fixo, sem recursão RLS)
-- ---------------------------------------------------------------------------
create or replace function public.current_app_role()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select r.role
  from public.user_roles r
  where r.user_id = auth.uid()
  limit 1;
$$;

revoke all on function public.current_app_role() from public;
grant execute on function public.current_app_role() to authenticated;

-- Owner herda o valor administrativo; políticas existentes que usam
-- `is_admin()` passam a valer automaticamente para owner e admin.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_roles r
    where r.user_id = auth.uid()
      and r.role in ('owner', 'admin')
  );
$$;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;

create or replace function public.is_owner()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_roles r
    where r.user_id = auth.uid()
      and r.role = 'owner'
  );
$$;

revoke all on function public.is_owner() from public;
grant execute on function public.is_owner() to authenticated;

-- Preparado para a Ficha 03: owner/admin/eventos administram mesas.
create or replace function public.can_manage_tables()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_roles r
    where r.user_id = auth.uid()
      and r.role in ('owner', 'admin', 'eventos')
  );
$$;

revoke all on function public.can_manage_tables() from public;
grant execute on function public.can_manage_tables() to authenticated;

-- Analytics é restrito a owner/admin também nas RPCs/vistas futuras.
create or replace function public.can_view_analytics()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_roles r
    where r.user_id = auth.uid()
      and r.role in ('owner', 'admin')
  );
$$;

revoke all on function public.can_view_analytics() from public;
grant execute on function public.can_view_analytics() to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Auditoria automática de mudanças em user_roles
-- ---------------------------------------------------------------------------
-- O trigger é o único caminho de auditoria de papéis: cobre INSERT, UPDATE e
-- DELETE (inclusive SQL direto e bootstrap). `admin_set_user_role` não insere
-- auditoria própria para não duplicar registros.
create or replace function public.audit_user_roles_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_user_id text := auth.uid()::text;
  v_context text;
  v_actor_label text;
  v_request_id text := nullif(current_setting('app.audit_request_id', true), '');
  v_user_id uuid;
  v_action text;
  v_before jsonb;
  v_after jsonb;
begin
  -- `service_role` não tem auth.uid(). Registramos o contexto explicitamente,
  -- sem inventar um usuário.
  if coalesce(auth.role(), '') = 'service_role' then
    v_context := 'service_role';
    v_actor_user_id := null;
    v_actor_label := 'Serviço (service_role)';
  elsif v_actor_user_id is not null then
    v_context := 'authenticated';
    v_actor_label := 'Operação autenticada';
  else
    -- Ex.: SQL direto executado por operador de banco (postgres).
    v_context := 'system';
    v_actor_user_id := null;
    v_actor_label := 'Sistema (acesso direto ao banco)';
  end if;

  if tg_op = 'INSERT' then
    v_user_id := new.user_id;
    v_action := 'papel_atribuido';
    v_before := null;
    v_after := jsonb_build_object('userId', new.user_id, 'role', new.role);
  elsif tg_op = 'UPDATE' then
    v_user_id := new.user_id;
    v_action := 'papel_alterado';
    v_before := jsonb_build_object('userId', old.user_id, 'role', old.role);
    v_after := jsonb_build_object('userId', new.user_id, 'role', new.role);
  else
    v_user_id := old.user_id;
    v_action := 'papel_removido';
    v_before := jsonb_build_object('userId', old.user_id, 'role', old.role);
    -- Ausência de linha equivale a operator.
    v_after := jsonb_build_object('userId', old.user_id, 'role', 'operator');
  end if;

  insert into public.audit_logs (
    entity_type, entity_id, action, actor_user_id, actor_label,
    request_id, before_state, after_state, metadata
  ) values (
    'user_role',
    v_user_id::text,
    v_action,
    v_actor_user_id,
    v_actor_label,
    v_request_id,
    v_before,
    v_after,
    jsonb_build_object(
      'contexto', v_context,
      'userId', v_user_id
    )
  );

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.audit_user_roles_change() from public;

drop trigger if exists user_roles_audit on public.user_roles;
create trigger user_roles_audit
  after insert or update or delete on public.user_roles
  for each row execute function public.audit_user_roles_change();

-- ---------------------------------------------------------------------------
-- 4. Bootstrap manual do primeiro owner (somente service_role)
-- ---------------------------------------------------------------------------
create or replace function public.bootstrap_owner(p_email text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid;
  v_existing_role text;
begin
  -- Defesa em profundidade: EXECUTE é revogado de public/anon/authenticated.
  -- Além de service_role, aceitamos contexto sem JWT (SQL editor/postgres,
  -- operador de confiança). authenticated/anon são sempre recusados aqui.
  if coalesce(auth.role(), '') not in ('service_role', '') then
    raise exception 'bootstrap_owner exige contexto de serviço (service_role).'
      using errcode = '42501';
  end if;

  if p_email is null or length(trim(p_email)) = 0 then
    raise exception 'Email obrigatório.' using errcode = '22023';
  end if;

  -- Serializa bootstraps e alterações de papel concorrentes.
  perform pg_advisory_xact_lock(hashtext('user_roles_admin'));

  select u.id
    into v_user_id
  from auth.users u
  where lower(u.email) = lower(trim(p_email))
  limit 1;

  if v_user_id is null then
    raise exception 'Usuário não encontrado para o email informado.' using errcode = 'P0002';
  end if;

  select r.role
    into v_existing_role
  from public.user_roles r
  where r.user_id = v_user_id;

  -- Idempotente se o alvo já é owner.
  if v_existing_role = 'owner' then
    return jsonb_build_object(
      'ok', true,
      'changed', false,
      'userId', v_user_id,
      'role', 'owner'
    );
  end if;

  if exists (select 1 from public.user_roles r where r.role = 'owner') then
    raise exception 'Já existe um owner. Use admin_set_user_role para alterações.'
      using errcode = '23514';
  end if;

  insert into public.user_roles (user_id, role)
  values (v_user_id, 'owner')
  on conflict (user_id) do update set role = excluded.role;

  return jsonb_build_object(
    'ok', true,
    'changed', true,
    'userId', v_user_id,
    'role', 'owner'
  );
end;
$$;

revoke all on function public.bootstrap_owner(text) from public;
revoke all on function public.bootstrap_owner(text) from anon;
revoke all on function public.bootstrap_owner(text) from authenticated;
grant execute on function public.bootstrap_owner(text) to service_role;

-- ---------------------------------------------------------------------------
-- 5. RPC de alteração de papel (authenticated + autorização interna)
-- ---------------------------------------------------------------------------
create or replace function public.admin_set_user_role(
  p_user_id uuid,
  p_role text,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_role text;
  v_is_owner boolean;
  v_current_role text;
  v_effective_current text;
begin
  -- Autorização dentro da RPC (não confia apenas na aplicação/EXECUTE).
  if auth.uid() is null then
    raise exception 'Sessão necessária.' using errcode = '42501';
  end if;
  if not public.is_admin() then
    raise exception 'Você não tem permissão para administrar papéis.' using errcode = '42501';
  end if;

  v_is_owner := public.is_owner();
  v_actor_role := coalesce(public.current_app_role(), 'operator');

  if p_user_id is null then
    raise exception 'Usuário inválido.' using errcode = '22023';
  end if;

  if p_role is null or p_role not in ('owner', 'admin', 'eventos', 'operator') then
    raise exception 'Papel inválido.' using errcode = '22023';
  end if;

  if not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception 'Usuário não encontrado.' using errcode = 'P0002';
  end if;

  -- Serializa alterações e bootstrap: a contagem de owners não pode correr.
  perform pg_advisory_xact_lock(hashtext('user_roles_admin'));

  -- Propaga o request id para o trigger de auditoria (se disponível).
  perform set_config('app.audit_request_id', coalesce(p_request_id, ''), true);

  select r.role
    into v_current_role
  from public.user_roles r
  where r.user_id = p_user_id
  for update;

  -- Ausência de linha = operator.
  v_effective_current := coalesce(v_current_role, 'operator');

  if v_effective_current = p_role then
    return jsonb_build_object(
      'ok', true,
      'changed', false,
      'userId', p_user_id,
      'role', p_role
    );
  end if;

  -- Admin nunca concede/revoga owner nem toca em um owner existente.
  if not v_is_owner then
    if p_role = 'owner' then
      raise exception 'Apenas o owner pode conceder o papel owner.'
        using errcode = '42501';
    end if;
    if v_current_role = 'owner' then
      raise exception 'Apenas o owner pode alterar ou revogar um owner.'
        using errcode = '42501';
    end if;
  end if;

  -- Nunca deixar o sistema sem owner.
  if v_current_role = 'owner' and p_role <> 'owner' then
    if not exists (
      select 1
      from public.user_roles r
      where r.role = 'owner'
        and r.user_id <> p_user_id
    ) then
      raise exception 'O sistema deve manter ao menos um owner.'
        using errcode = '23514';
    end if;
  end if;

  -- `operator` é representado pela ausência de linha (mesma semântica antiga).
  if p_role = 'operator' then
    delete from public.user_roles r where r.user_id = p_user_id;
  else
    insert into public.user_roles (user_id, role)
    values (p_user_id, p_role)
    on conflict (user_id) do update set role = excluded.role;
  end if;

  return jsonb_build_object(
    'ok', true,
    'changed', true,
    'userId', p_user_id,
    'previousRole', v_effective_current,
    'role', p_role,
    'actorRole', v_actor_role
  );
end;
$$;

revoke all on function public.admin_set_user_role(uuid, text, text) from public;
revoke all on function public.admin_set_user_role(uuid, text, text) from anon;
grant execute on function public.admin_set_user_role(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Employees: leitura e escrita para os quatro papéis autenticados
-- ---------------------------------------------------------------------------
-- Decisão explícita de produto (Ficha 02): todos os papéis autenticados podem
-- ler e escrever Funcionários. Ausência de linha em user_roles = operator, que
-- também é um dos quatro papéis. Nenhuma outra tabela é ampliada.
drop policy if exists employees_select_authenticated on public.employees;
create policy employees_select_authenticated
  on public.employees for select to authenticated
  using (true);

drop policy if exists employees_insert_admin on public.employees;
drop policy if exists employees_insert_authenticated on public.employees;
create policy employees_insert_authenticated
  on public.employees for insert to authenticated
  with check (true);

drop policy if exists employees_update_admin on public.employees;
drop policy if exists employees_update_authenticated on public.employees;
create policy employees_update_authenticated
  on public.employees for update to authenticated
  using (true)
  with check (true);

drop policy if exists employees_delete_admin on public.employees;
drop policy if exists employees_delete_authenticated on public.employees;
create policy employees_delete_authenticated
  on public.employees for delete to authenticated
  using (true);

revoke all on public.employees from anon;
grant select, insert, update, delete on public.employees to authenticated;

commit;
