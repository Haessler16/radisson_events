-- ============================================================================
-- Radisson Eventos — 0018 Permissões configuráveis por papel
--
-- Aplicar DEPOIS de 0017, primeiro em staging. NÃO aplicar remotamente sem
-- revisão e aprovação.
--
-- Conteúdo:
--   1. Matriz `role_permissions` para admin/eventos/operator (owner é fixo com
--      todas as permissões e não é armazenado/editável).
--   2. Catálogo de 18 permissões, incluindo `information.manage`.
--   3. Invariantes no banco: `users.manage_owner` nunca concedido a não-owner;
--      `users.manage` sempre true para admin e false para eventos/operator;
--      dependências (manage → view) validadas no RPC e no banco.
--   4. `has_app_permission`, `get_my_access`, matriz owner-only e auditoria.
--   5. Helpers de papel reescritos para exigir sessão ativa (não desativada e
--      não banida no Auth) e permissões dinâmicas.
--   6. RLS de todas as seções passa a consultar `has_app_permission`, de modo
--      que retirar uma permissão no painel também fecha o acesso direto ao
--      banco/PostgREST.
--   7. RPCs de eventos e importação passam a validar as permissões dinâmicas.
--
-- Nenhum dado de negócio (reservas, pagamentos, valores históricos) é
-- alterado por esta migration.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Catálogo de permissões (ordem estável; 18 permissões)
-- ---------------------------------------------------------------------------
create or replace function public.app_permission_catalog()
returns table (
  permission text,
  ord integer,
  protected boolean,
  dependencies text[]
)
language sql
immutable
set search_path = public, pg_temp
as $$
  values
    ('dashboard.view', 1, false, '{}'::text[]),
    ('reservations.view', 2, false, '{}'::text[]),
    ('reservations.manage', 3, false, array['reservations.view']),
    ('reservations.view_sensitive', 4, false, array['reservations.view']),
    ('tables.view', 5, false, '{}'::text[]),
    ('tables.manage', 6, false, array['tables.view']),
    ('analytics.view', 7, false, '{}'::text[]),
    ('events.view', 8, false, '{}'::text[]),
    ('events.manage', 9, false, array['events.view']),
    ('employees.view', 10, false, '{}'::text[]),
    ('employees.manage', 11, false, array['employees.view']),
    ('import.use', 12, false, '{}'::text[]),
    ('sync.use', 13, false, '{}'::text[]),
    ('audit.view', 14, false, '{}'::text[]),
    ('information.view', 15, false, '{}'::text[]),
    ('information.manage', 16, false, array['information.view']),
    ('users.manage', 17, true, '{}'::text[]),
    ('users.manage_owner', 18, true, '{}'::text[]);
$$;

revoke all on function public.app_permission_catalog() from public;
grant execute on function public.app_permission_catalog() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Matriz editável por papel
-- ---------------------------------------------------------------------------
create table if not exists public.role_permissions (
  role text not null check (role in ('admin', 'eventos', 'operator')),
  permission text not null check (permission in (
    'dashboard.view',
    'reservations.view',
    'reservations.manage',
    'reservations.view_sensitive',
    'tables.view',
    'tables.manage',
    'analytics.view',
    'events.view',
    'events.manage',
    'employees.view',
    'employees.manage',
    'import.use',
    'sync.use',
    'audit.view',
    'information.view',
    'information.manage',
    'users.manage',
    'users.manage_owner'
  )),
  allowed boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (role, permission)
);

alter table public.role_permissions enable row level security;
revoke all on public.role_permissions from anon;
revoke all on public.role_permissions from authenticated;

-- Sementes = matriz padrão da aplicação. `on conflict do nothing` preserva
-- edições já existentes caso a migration seja reaplicada.
insert into public.role_permissions (role, permission, allowed)
select
  r.role,
  p.permission,
  case
    when r.role = 'admin' and p.permission <> 'users.manage_owner' then true
    when r.role = 'eventos' and p.permission in (
      'dashboard.view',
      'reservations.view',
      'reservations.manage',
      'tables.view',
      'tables.manage',
      'events.view',
      'employees.view',
      'employees.manage',
      'import.use',
      'sync.use',
      'audit.view',
      'information.view'
    ) then true
    when r.role = 'operator' and p.permission in (
      'dashboard.view',
      'reservations.view',
      'reservations.manage',
      'events.view',
      'employees.view',
      'employees.manage',
      'import.use',
      'sync.use',
      'audit.view',
      'information.view'
    ) then true
    else false
  end
from (values ('admin'), ('eventos'), ('operator')) as r(role)
cross join public.app_permission_catalog() p
on conflict (role, permission) do nothing;

-- ---------------------------------------------------------------------------
-- 3. Invariantes e auditoria da matriz
-- ---------------------------------------------------------------------------
create or replace function public.guard_role_permissions()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if old.permission in ('users.manage', 'users.manage_owner') then
      raise exception 'Permissões protegidas não podem ser removidas.' using errcode = '42501';
    end if;
    return old;
  end if;

  if new.permission = 'users.manage_owner' and new.allowed then
    raise exception 'users.manage_owner é exclusiva do owner e não pode ser concedida.'
      using errcode = '42501';
  end if;

  if new.permission = 'users.manage' then
    if new.role = 'admin' and not new.allowed then
      raise exception 'O papel admin mantém users.manage permanentemente.'
        using errcode = '42501';
    end if;
    if new.role <> 'admin' and new.allowed then
      raise exception 'Somente owner/admin podem possuir users.manage.'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.guard_role_permissions() from public;

drop trigger if exists role_permissions_guard on public.role_permissions;
create trigger role_permissions_guard
  before insert or update or delete on public.role_permissions
  for each row execute function public.guard_role_permissions();

create or replace function public.check_role_permission_dependencies()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_role text;
  v_pair record;
begin
  if tg_op = 'DELETE' then
    v_role := old.role;
  else
    v_role := new.role;
  end if;

  for v_pair in
    select * from (values
      ('reservations.manage', 'reservations.view'),
      ('reservations.view_sensitive', 'reservations.view'),
      ('tables.manage', 'tables.view'),
      ('events.manage', 'events.view'),
      ('employees.manage', 'employees.view'),
      ('information.manage', 'information.view')
    ) as t(needs, base)
  loop
    if exists (
      select 1 from public.role_permissions rp
      where rp.role = v_role
        and rp.permission = v_pair.needs
        and rp.allowed
    ) and not exists (
      select 1 from public.role_permissions rp
      where rp.role = v_role
        and rp.permission = v_pair.base
        and rp.allowed
    ) then
      raise exception 'A permissão % exige a permissão %.', v_pair.needs, v_pair.base
        using errcode = '23514';
    end if;
  end loop;
  return null;
end;
$$;

revoke all on function public.check_role_permission_dependencies() from public;

drop trigger if exists role_permissions_dependencies on public.role_permissions;
create constraint trigger role_permissions_dependencies
  after insert or update or delete on public.role_permissions
  deferrable initially deferred
  for each row execute function public.check_role_permission_dependencies();

create or replace function public.audit_role_permissions_change()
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
  v_actor_setting text := nullif(current_setting('app.actor_user_id', true), '');
  v_label_setting text := nullif(current_setting('app.actor_label', true), '');
  v_role text;
  v_permission text;
  v_before boolean;
  v_after boolean;
  v_action text;
begin
  if tg_op = 'UPDATE' and old.allowed is not distinct from new.allowed then
    return new;
  end if;

  if coalesce(auth.role(), '') = 'service_role' then
    v_context := 'service_role';
    if v_actor_setting is not null then
      v_actor_user_id := v_actor_setting;
      v_actor_label := coalesce(v_label_setting, 'Administrador');
    else
      v_actor_user_id := null;
      v_actor_label := 'Serviço (service_role)';
    end if;
  elsif auth.uid() is not null then
    v_context := 'authenticated';
    v_actor_label := 'Operação autenticada';
  else
    v_context := 'system';
    v_actor_user_id := null;
    v_actor_label := 'Sistema (acesso direto ao banco)';
  end if;

  if tg_op = 'INSERT' then
    v_role := new.role;
    v_permission := new.permission;
    v_before := null;
    v_after := new.allowed;
    v_action := 'permissao_adicionada';
  elsif tg_op = 'UPDATE' then
    v_role := new.role;
    v_permission := new.permission;
    v_before := old.allowed;
    v_after := new.allowed;
    v_action := 'permissao_alterada';
  else
    v_role := old.role;
    v_permission := old.permission;
    v_before := old.allowed;
    v_after := null;
    v_action := 'permissao_removida';
  end if;

  insert into public.audit_logs (
    entity_type, entity_id, action, actor_user_id, actor_label,
    request_id, before_state, after_state, metadata
  ) values (
    'role_permission',
    v_role || ':' || v_permission,
    v_action,
    v_actor_user_id,
    v_actor_label,
    v_request_id,
    case when v_before is null then null
      else jsonb_build_object('role', v_role, 'permission', v_permission, 'allowed', v_before)
    end,
    jsonb_build_object('role', v_role, 'permission', v_permission, 'allowed', v_after),
    jsonb_build_object('contexto', v_context, 'role', v_role, 'permission', v_permission)
  );

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.audit_role_permissions_change() from public;

drop trigger if exists role_permissions_audit on public.role_permissions;
create trigger role_permissions_audit
  after insert or update or delete on public.role_permissions
  for each row execute function public.audit_role_permissions_change();

-- ---------------------------------------------------------------------------
-- 4. Helpers de sessão/papel e permissões dinâmicas
-- ---------------------------------------------------------------------------
create or replace function public.current_app_role()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when public.is_active_user() then coalesce(
      (select r.role from public.user_roles r where r.user_id = auth.uid() limit 1),
      'operator'
    )
    else null
  end;
$$;

revoke all on function public.current_app_role() from public;
grant execute on function public.current_app_role() to authenticated;

create or replace function public.has_app_permission(p_permission text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text;
  v_allowed boolean;
begin
  if p_permission is null or not exists (
    select 1 from public.app_permission_catalog() c where c.permission = p_permission
  ) then
    return false;
  end if;

  if not public.is_active_user() then
    return false;
  end if;

  v_role := public.current_app_role();
  if v_role is null then
    return false;
  end if;

  -- Owner é fixo com todas as permissões; não depende da matriz.
  if v_role = 'owner' then
    return true;
  end if;

  if p_permission = 'users.manage_owner' then
    return false;
  end if;

  select rp.allowed
    into v_allowed
  from public.role_permissions rp
  where rp.role = v_role
    and rp.permission = p_permission;

  if not coalesce(v_allowed, false) then
    return false;
  end if;

  if p_permission = 'users.manage' and v_role <> 'admin' then
    return false;
  end if;

  -- Dependências explícitas (defesa em profundidade além dos triggers):
  -- se a permissão-base foi retirada, a derivada falha fechado.
  if p_permission = 'reservations.manage'
     and not public.has_app_permission('reservations.view') then
    return false;
  end if;
  if p_permission = 'reservations.view_sensitive'
     and not public.has_app_permission('reservations.view') then
    return false;
  end if;
  if p_permission = 'tables.manage'
     and not public.has_app_permission('tables.view') then
    return false;
  end if;
  if p_permission = 'events.manage'
     and not public.has_app_permission('events.view') then
    return false;
  end if;
  if p_permission = 'employees.manage'
     and not public.has_app_permission('employees.view') then
    return false;
  end if;
  if p_permission = 'information.manage'
     and not public.has_app_permission('information.view') then
    return false;
  end if;

  return true;
end;
$$;

revoke all on function public.has_app_permission(text) from public;
grant execute on function public.has_app_permission(text) to authenticated, service_role;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(public.current_app_role() in ('owner', 'admin'), false)
    and public.has_app_permission('users.manage');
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
  select public.is_active_user()
    and public.current_app_role() = 'owner';
$$;

revoke all on function public.is_owner() from public;
grant execute on function public.is_owner() to authenticated;

create or replace function public.can_manage_tables()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.has_app_permission('tables.manage');
$$;

revoke all on function public.can_manage_tables() from public;
grant execute on function public.can_manage_tables() to authenticated;

create or replace function public.can_view_analytics()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.has_app_permission('analytics.view');
$$;

revoke all on function public.can_view_analytics() from public;
grant execute on function public.can_view_analytics() to authenticated;

-- Acesso efetivo da sessão atual. Usado pelo servidor (rotas, páginas, MCP)
-- para obter papel/permissões/senha pendente sem confiar no cliente.
create or replace function public.get_my_access()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text;
  v_must_change boolean := false;
  v_permissions jsonb;
begin
  if auth.uid() is null or not public.is_active_user() then
    return jsonb_build_object('active', false);
  end if;

  v_role := public.current_app_role();
  if v_role is null then
    return jsonb_build_object('active', false);
  end if;

  select coalesce(r.must_change_password, false)
    into v_must_change
  from public.user_roles r
  where r.user_id = auth.uid();
  v_must_change := coalesce(v_must_change, false);

  select coalesce(jsonb_agg(p.permission order by p.ord), '[]'::jsonb)
    into v_permissions
  from public.app_permission_catalog() p
  where public.has_app_permission(p.permission);

  return jsonb_build_object(
    'active', true,
    'userId', auth.uid(),
    'role', v_role,
    'permissions', v_permissions,
    'mustChangePassword', v_must_change
  );
end;
$$;

revoke all on function public.get_my_access() from public;
grant execute on function public.get_my_access() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Matriz owner-only
-- ---------------------------------------------------------------------------
create or replace function public.owner_get_role_permissions()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb := '{}'::jsonb;
  v_role text;
  v_role_map jsonb;
begin
  if not public.is_owner() then
    raise exception 'Apenas o owner pode consultar a matriz de permissões.'
      using errcode = '42501';
  end if;

  foreach v_role in array array['admin', 'eventos', 'operator'] loop
    select coalesce(
      jsonb_object_agg(p.permission, coalesce(rp.allowed, false) order by p.ord),
      '{}'::jsonb
    )
      into v_role_map
    from public.app_permission_catalog() p
    left join public.role_permissions rp
      on rp.role = v_role and rp.permission = p.permission;
    v_result := v_result || jsonb_build_object(v_role, v_role_map);
  end loop;

  return v_result;
end;
$$;

revoke all on function public.owner_get_role_permissions() from public;
revoke all on function public.owner_get_role_permissions() from anon;
grant execute on function public.owner_get_role_permissions() to authenticated;

create or replace function public.owner_set_role_permissions(
  p_role text,
  p_permissions jsonb,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_catalog_count integer;
  v_input_count integer;
  v_changed integer := 0;
  v_item record;
  v_allowed boolean;
  v_desired boolean;
  v_expected_manage boolean;
  v_total_changed integer := 0;
  v_pair record;
begin
  if not public.is_owner() then
    raise exception 'Apenas o owner pode editar permissões de papéis.'
      using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('admin', 'eventos', 'operator') then
    raise exception 'Papel inválido para edição de permissões.' using errcode = '22023';
  end if;
  if p_permissions is null or jsonb_typeof(p_permissions) <> 'object' then
    raise exception 'Matriz de permissões inválida.' using errcode = '22023';
  end if;

  select count(*) into v_catalog_count from public.app_permission_catalog();
  select count(*) into v_input_count from jsonb_object_keys(p_permissions);

  if v_input_count <> v_catalog_count then
    raise exception 'A matriz de permissões deve conter todas as permissões do catálogo.'
      using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_object_keys(p_permissions) k
    where k not in (select permission from public.app_permission_catalog())
  ) then
    raise exception 'Permissão desconhecida na matriz.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_each(p_permissions) e
    where jsonb_typeof(e.value) <> 'boolean'
  ) then
    raise exception 'Valores da matriz devem ser booleanos.' using errcode = '22023';
  end if;

  -- Protegidas: nunca editáveis.
  if (p_permissions->>'users.manage_owner')::boolean then
    raise exception 'users.manage_owner é exclusiva do owner e não pode ser concedida.'
      using errcode = '42501';
  end if;
  v_expected_manage := (p_role = 'admin');
  if (p_permissions->>'users.manage')::boolean is distinct from v_expected_manage then
    raise exception 'users.manage é fixa: true para admin e false para eventos/operator.'
      using errcode = '42501';
  end if;

  -- Dependências: manage/view e view_sensitive/view.
  for v_pair in
    select * from (values
      ('reservations.manage', 'reservations.view'),
      ('reservations.view_sensitive', 'reservations.view'),
      ('tables.manage', 'tables.view'),
      ('events.manage', 'events.view'),
      ('employees.manage', 'employees.view'),
      ('information.manage', 'information.view')
    ) as t(needs, base)
  loop
    if (p_permissions->>v_pair.needs)::boolean
       and not (p_permissions->>v_pair.base)::boolean then
      raise exception 'A permissão % exige a permissão %.', v_pair.needs, v_pair.base
        using errcode = '22023';
    end if;
  end loop;

  perform set_config('app.audit_request_id', coalesce(p_request_id, ''), true);

  for v_item in
    select p.permission from public.app_permission_catalog() p order by p.ord
  loop
    v_allowed := (p_permissions->>v_item.permission)::boolean;
    insert into public.role_permissions (role, permission, allowed, updated_by, updated_at)
    values (p_role, v_item.permission, v_allowed, auth.uid(), now())
    on conflict (role, permission) do update
      set allowed = excluded.allowed,
          updated_by = auth.uid(),
          updated_at = now()
      where role_permissions.allowed is distinct from excluded.allowed;
    get diagnostics v_changed = row_count;
    v_total_changed := v_total_changed + v_changed;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'role', p_role,
    'changed', v_total_changed
  );
end;
$$;

revoke all on function public.owner_set_role_permissions(text, jsonb, text) from public;
revoke all on function public.owner_set_role_permissions(text, jsonb, text) from anon;
grant execute on function public.owner_set_role_permissions(text, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. RLS dinâmica por permissão
-- ---------------------------------------------------------------------------
-- events / event_types
drop policy if exists events_select_authenticated on public.events;
create policy events_select_authenticated
  on public.events for select to authenticated
  using (public.has_app_permission('events.view'));
drop policy if exists events_insert_admin on public.events;
create policy events_insert_admin
  on public.events for insert to authenticated
  with check (public.has_app_permission('events.manage'));
drop policy if exists events_update_admin on public.events;
create policy events_update_admin
  on public.events for update to authenticated
  using (public.has_app_permission('events.manage'))
  with check (public.has_app_permission('events.manage'));
drop policy if exists events_delete_admin on public.events;
create policy events_delete_admin
  on public.events for delete to authenticated
  using (public.has_app_permission('events.manage'));

drop policy if exists event_types_select_authenticated on public.event_types;
create policy event_types_select_authenticated
  on public.event_types for select to authenticated
  using (public.has_app_permission('events.view'));
drop policy if exists event_types_insert_admin on public.event_types;
create policy event_types_insert_admin
  on public.event_types for insert to authenticated
  with check (public.has_app_permission('events.manage'));
drop policy if exists event_types_update_admin on public.event_types;
create policy event_types_update_admin
  on public.event_types for update to authenticated
  using (public.has_app_permission('events.manage'))
  with check (public.has_app_permission('events.manage'));
drop policy if exists event_types_delete_admin on public.event_types;
create policy event_types_delete_admin
  on public.event_types for delete to authenticated
  using (public.has_app_permission('events.manage'));

-- employees
drop policy if exists employees_select_authenticated on public.employees;
create policy employees_select_authenticated
  on public.employees for select to authenticated
  using (public.has_app_permission('employees.view'));
drop policy if exists employees_insert_authenticated on public.employees;
drop policy if exists employees_insert_admin on public.employees;
create policy employees_insert_authenticated
  on public.employees for insert to authenticated
  with check (public.has_app_permission('employees.manage'));
drop policy if exists employees_update_authenticated on public.employees;
drop policy if exists employees_update_admin on public.employees;
create policy employees_update_authenticated
  on public.employees for update to authenticated
  using (public.has_app_permission('employees.manage'))
  with check (public.has_app_permission('employees.manage'));
drop policy if exists employees_delete_authenticated on public.employees;
drop policy if exists employees_delete_admin on public.employees;
create policy employees_delete_authenticated
  on public.employees for delete to authenticated
  using (public.has_app_permission('employees.manage'));

-- reservations (mantém as guardas históricas de 0011)
drop policy if exists reservations_select_authenticated on public.reservations;
create policy reservations_select_authenticated
  on public.reservations for select to authenticated
  using (public.has_app_permission('reservations.view'));

drop policy if exists reservations_insert_authenticated on public.reservations;
create policy reservations_insert_authenticated
  on public.reservations for insert to authenticated
  with check (
    public.has_app_permission('reservations.manage')
    and (
      created_by_employee_id is null
      or exists (
        select 1 from public.employees e
        where e.id = created_by_employee_id and e.active
      )
    )
  );

drop policy if exists reservations_update_authenticated on public.reservations;
create policy reservations_update_authenticated
  on public.reservations for update to authenticated
  using (
    public.has_app_permission('reservations.manage')
    and not is_historical
    and exists (
      select 1 from public.events e
      where e.id = reservations.event_id
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
  )
  with check (
    public.has_app_permission('reservations.manage')
    and not is_historical
    and exists (
      select 1 from public.events e
      where e.id = reservations.event_id
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
  );

-- reservation_guests
drop policy if exists reservation_guests_select_authenticated on public.reservation_guests;
create policy reservation_guests_select_authenticated
  on public.reservation_guests for select to authenticated
  using (
    public.has_app_permission('reservations.view')
    and exists (select 1 from public.reservations r where r.id = reservation_id)
  );

drop policy if exists reservation_guests_insert_authenticated on public.reservation_guests;
create policy reservation_guests_insert_authenticated
  on public.reservation_guests for insert to authenticated
  with check (
    public.has_app_permission('reservations.manage')
    and exists (
      select 1 from public.reservations r
      join public.events e on e.id = r.event_id
      where r.id = reservation_id
        and not r.is_historical
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
  );

drop policy if exists reservation_guests_update_authenticated on public.reservation_guests;
create policy reservation_guests_update_authenticated
  on public.reservation_guests for update to authenticated
  using (
    public.has_app_permission('reservations.manage')
    and exists (
      select 1 from public.reservations r
      join public.events e on e.id = r.event_id
      where r.id = reservation_id
        and not r.is_historical
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
  )
  with check (
    public.has_app_permission('reservations.manage')
    and exists (
      select 1 from public.reservations r
      join public.events e on e.id = r.event_id
      where r.id = reservation_id
        and not r.is_historical
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
  );

drop policy if exists reservation_guests_delete_authenticated on public.reservation_guests;
create policy reservation_guests_delete_authenticated
  on public.reservation_guests for delete to authenticated
  using (
    public.has_app_permission('reservations.manage')
    and exists (
      select 1 from public.reservations r
      join public.events e on e.id = r.event_id
      where r.id = reservation_id
        and not r.is_historical
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
  );

-- payments
drop policy if exists payments_select_authenticated on public.payments;
create policy payments_select_authenticated
  on public.payments for select to authenticated
  using (public.has_app_permission('reservations.view'));

drop policy if exists payments_insert_authenticated on public.payments;
create policy payments_insert_authenticated
  on public.payments for insert to authenticated
  with check (
    public.has_app_permission('reservations.manage')
    and exists (
      select 1 from public.reservations r
      join public.events e on e.id = r.event_id
      where r.id = reservation_id
        and r.canceled_at is null
        and not r.is_historical
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
    and (
      created_by_employee_id is null
      or exists (select 1 from public.employees emp where emp.id = created_by_employee_id)
    )
  );

drop policy if exists payments_delete_authenticated on public.payments;
create policy payments_delete_authenticated
  on public.payments for delete to authenticated
  using (
    public.has_app_permission('reservations.manage')
    and exists (
      select 1 from public.reservations r
      join public.events e on e.id = r.event_id
      where r.id = reservation_id
        and not r.is_historical
        and coalesce(e.status, 'open') not in ('closed', 'archived')
    )
  );

-- info_blocks
drop policy if exists info_blocks_select_authenticated on public.info_blocks;
create policy info_blocks_select_authenticated
  on public.info_blocks for select to authenticated
  using (public.has_app_permission('information.view'));
drop policy if exists info_blocks_insert_admin on public.info_blocks;
create policy info_blocks_insert_admin
  on public.info_blocks for insert to authenticated
  with check (public.has_app_permission('information.manage'));
drop policy if exists info_blocks_update_admin on public.info_blocks;
create policy info_blocks_update_admin
  on public.info_blocks for update to authenticated
  using (public.has_app_permission('information.manage'))
  with check (public.has_app_permission('information.manage'));
drop policy if exists info_blocks_delete_admin on public.info_blocks;
create policy info_blocks_delete_admin
  on public.info_blocks for delete to authenticated
  using (public.has_app_permission('information.manage'));

-- audit_logs
drop policy if exists audit_logs_select_authenticated on public.audit_logs;
create policy audit_logs_select_authenticated
  on public.audit_logs for select to authenticated
  using (public.has_app_permission('audit.view'));
drop policy if exists audit_logs_insert_authenticated on public.audit_logs;
create policy audit_logs_insert_authenticated
  on public.audit_logs for insert to authenticated
  with check (
    public.is_active_user()
    and (actor_user_id is null or actor_user_id = auth.uid()::text)
  );

-- import_batches
drop policy if exists import_batches_select_authenticated on public.import_batches;
create policy import_batches_select_authenticated
  on public.import_batches for select to authenticated
  using (public.has_app_permission('import.use'));

-- analytics e valores legados (somente leitura para authenticated)
drop policy if exists authenticated_access_event_metric_snapshots
  on public.event_metric_snapshots;
drop policy if exists authenticated_read_event_metric_snapshots
  on public.event_metric_snapshots;
create policy authenticated_read_event_metric_snapshots
  on public.event_metric_snapshots for select to authenticated
  using (public.has_app_permission('analytics.view'));

drop policy if exists authenticated_access_reservation_legacy_financials
  on public.reservation_legacy_financials;
drop policy if exists authenticated_read_reservation_legacy_financials
  on public.reservation_legacy_financials;
create policy authenticated_read_reservation_legacy_financials
  on public.reservation_legacy_financials for select to authenticated
  using (
    public.has_app_permission('reservations.view')
    or public.has_app_permission('analytics.view')
  );

-- event_tables / table_assignments
drop policy if exists event_tables_select_tables on public.event_tables;
create policy event_tables_select_tables
  on public.event_tables for select to authenticated
  using (public.has_app_permission('tables.view'));
drop policy if exists event_tables_insert_tables on public.event_tables;
create policy event_tables_insert_tables
  on public.event_tables for insert to authenticated
  with check (public.has_app_permission('tables.manage'));
drop policy if exists event_tables_update_tables on public.event_tables;
create policy event_tables_update_tables
  on public.event_tables for update to authenticated
  using (public.has_app_permission('tables.manage'))
  with check (public.has_app_permission('tables.manage'));
drop policy if exists event_tables_delete_tables on public.event_tables;
create policy event_tables_delete_tables
  on public.event_tables for delete to authenticated
  using (public.has_app_permission('tables.manage'));

drop policy if exists table_assignments_select_tables on public.table_assignments;
create policy table_assignments_select_tables
  on public.table_assignments for select to authenticated
  using (public.has_app_permission('tables.view'));

-- user_roles: o usuário ativo lê apenas a própria linha; conta desativada ou
-- banida não lê nem a própria linha pelo PostgREST.
drop policy if exists user_roles_select_own on public.user_roles;
create policy user_roles_select_own
  on public.user_roles for select to authenticated
  using (user_id = auth.uid() and public.is_active_user());

-- ---------------------------------------------------------------------------
-- 7. Importação: barra INSERT de quem não tem import.use
-- ---------------------------------------------------------------------------
-- A função SECURITY DEFINER de importação insere `import_batches`; o trigger
-- repete a checagem de permissão com o JWT do usuário, sem confiar na rota.
create or replace function public.import_batches_guard_permission()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null then
    if not public.is_active_user() or not public.has_app_permission('import.use') then
      raise exception 'Você não tem permissão para importar planilhas.' using errcode = '42501';
    end if;
  elsif coalesce(auth.role(), '') = 'anon' then
    raise exception 'Sessão necessária.' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.import_batches_guard_permission() from public;

drop trigger if exists import_batches_guard_permission on public.import_batches;
create trigger import_batches_guard_permission
  before insert on public.import_batches
  for each row execute function public.import_batches_guard_permission();

-- ---------------------------------------------------------------------------
-- 8. RPC de período/estado de edição com permissão dinâmica
-- ---------------------------------------------------------------------------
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
  if coalesce(auth.role(), '') <> 'service_role' then
    if v_actor_user_id is null then
      raise exception 'Sessão necessária.' using errcode = '42501';
    end if;
    if not public.has_app_permission('events.manage') then
      raise exception 'Você não tem permissão para alterar o período atual.'
        using errcode = '42501';
    end if;
  end if;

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

  perform pg_advisory_xact_lock(hashtext('set_current_period'));

  select count(*) into v_selected from public.events where id = any(v_ids);
  if v_selected <> v_count then
    raise exception 'Evento não encontrado.' using errcode = 'P0002';
  end if;

  select string_agg(name, ', ' order by name)
    into v_blocked
  from public.events
  where id = any(v_ids)
    and status in ('closed', 'archived');
  if v_blocked is not null then
    raise exception 'A edição % está encerrada ou arquivada e não pode fazer parte do período atual.',
      v_blocked using errcode = '22023';
  end if;

  if v_actor_id is not null and not exists (
    select 1 from public.employees where id = v_actor_id and active
  ) then
    v_actor_id := null;
  end if;

  select coalesce(jsonb_agg(id order by id), '[]'::jsonb)
    into v_before
  from public.events
  where is_current_period;

  update public.events
  set is_current_period = (id = any(v_ids))
  where is_current_period is distinct from (id = any(v_ids));
  get diagnostics v_changed = row_count;

  v_after := to_jsonb(v_ids);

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
  if coalesce(auth.role(), '') <> 'service_role' then
    if v_actor_user_id is null then
      raise exception 'Sessão necessária.' using errcode = '42501';
    end if;
    if not public.has_app_permission('events.manage') then
      raise exception 'Você não tem permissão para alterar o estado de uma edição.'
        using errcode = '42501';
    end if;
  end if;

  if p_status is null or p_status not in ('planning', 'open', 'closed', 'archived') then
    raise exception 'Estado de edição inválido.' using errcode = '22023';
  end if;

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

-- ---------------------------------------------------------------------------
-- 9. Importação: RPC autenticada com checagem ANTES do replay idempotente
-- ---------------------------------------------------------------------------
-- `import_reservations_batch` (0007) faz o replay de idempotência antes de
-- inserir em `import_batches`, portanto o trigger de permissão não alcança
-- esse caminho. Encapsulamos a chamada em uma função SECURITY DEFINER que
-- valida sessão ativa + `import.use` antes de qualquer ramificação e só então
-- delega para a rotina transacional. Usuários autenticados deixam de executar
-- a rotina interna diretamente; `service_role` continua podendo chamá-la
-- para scripts e para o wrapper.
create or replace function public.import_reservations_batch_authorized(
  p_event_id uuid,
  p_file_name text,
  p_rows jsonb,
  p_skipped_rows integer,
  p_review_rows integer,
  p_errors jsonb,
  p_actor_employee_id uuid,
  p_actor_user_id text,
  p_idempotency_key uuid,
  p_request_id text,
  p_is_historical boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    if auth.uid() is null then
      raise exception 'Sessão necessária.' using errcode = '42501';
    end if;
    if not public.is_active_user() or not public.has_app_permission('import.use') then
      raise exception 'Você não tem permissão para importar planilhas.' using errcode = '42501';
    end if;
  end if;

  return public.import_reservations_batch(
    p_event_id,
    p_file_name,
    p_rows,
    p_skipped_rows,
    p_review_rows,
    p_errors,
    p_actor_employee_id,
    p_actor_user_id,
    p_idempotency_key,
    p_request_id,
    p_is_historical
  );
end;
$$;

revoke all on function public.import_reservations_batch_authorized(
  uuid, text, jsonb, integer, integer, jsonb, uuid, text, uuid, text, boolean
) from public;
revoke all on function public.import_reservations_batch_authorized(
  uuid, text, jsonb, integer, integer, jsonb, uuid, text, uuid, text, boolean
) from anon;
grant execute on function public.import_reservations_batch_authorized(
  uuid, text, jsonb, integer, integer, jsonb, uuid, text, uuid, text, boolean
) to authenticated;
grant execute on function public.import_reservations_batch_authorized(
  uuid, text, jsonb, integer, integer, jsonb, uuid, text, uuid, text, boolean
) to service_role;

revoke all on function public.import_reservations_batch(
  uuid, text, jsonb, integer, integer, jsonb, uuid, text, uuid, text, boolean
) from public;
revoke all on function public.import_reservations_batch(
  uuid, text, jsonb, integer, integer, jsonb, uuid, text, uuid, text, boolean
) from anon;
revoke all on function public.import_reservations_batch(
  uuid, text, jsonb, integer, integer, jsonb, uuid, text, uuid, text, boolean
) from authenticated;
grant execute on function public.import_reservations_batch(
  uuid, text, jsonb, integer, integer, jsonb, uuid, text, uuid, text, boolean
) to service_role;

commit;
