-- ============================================================================
-- Radisson Eventos — 0017 Administração de usuários
--
-- Aplicar DEPOIS de 0001–0016, primeiro em staging. NÃO aplicar remotamente
-- sem revisão e aprovação.
--
-- Esta migration é incremental e preserva os dados existentes:
--   * `user_roles` ganha controles de desativação e troca obrigatória de senha;
--   * ausência de linha em `user_roles` continua significando operator ativo;
--   * linhas explícitas de operator passam a ser permitidas para guardar
--     status/senha sem alterar o papel efetivo;
--   * o owner é fixo: administração de usuários nunca concede/revoga owner e
--     nunca altera, desativa ou remove a conta owner;
--   * ninguém altera o próprio papel e ninguém desativa a si mesmo;
--   * toda mudança administrativa é auditada em `audit_logs`.
--
-- A autorização dinâmica por permissões (`users.manage`, etc.) vive na 0018;
-- aqui as funções usam `is_admin()`, que a 0018 reescreve para exigir sessão
-- ativa e `users.manage`. O resultado final das duas migrations é fail-closed.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Colunas de estado da administração de usuários
-- ---------------------------------------------------------------------------
alter table public.user_roles
  add column if not exists disabled_at timestamptz,
  add column if not exists disabled_by uuid,
  add column if not exists must_change_password boolean not null default false,
  add column if not exists updated_at timestamptz not null default now();

drop trigger if exists user_roles_set_updated_at on public.user_roles;
create trigger user_roles_set_updated_at
  before update on public.user_roles
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Sessão ativa (conta existente, não desativada e não banida no Auth)
-- ---------------------------------------------------------------------------
-- Ausência de linha em `user_roles` = operator ativo (compatibilidade legada).
-- `auth.users.banned_until` é a fonte do banimento aplicado pela Admin API.
create or replace function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from auth.users u
      left join public.user_roles r on r.user_id = u.id
      where u.id = auth.uid()
        and r.disabled_at is null
        and (u.banned_until is null or u.banned_until <= now())
    );
$$;

revoke all on function public.is_active_user() from public;
grant execute on function public.is_active_user() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Auditoria automática de mudanças em user_roles
-- ---------------------------------------------------------------------------
-- Cobre alterações feitas por RPC, SQL direto e fluxos service_role (que
-- registram o ator em `app.actor_user_id` / `app.actor_label`).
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
  v_actor_setting text := nullif(current_setting('app.actor_user_id', true), '');
  v_label_setting text := nullif(current_setting('app.actor_label', true), '');
  v_user_id uuid;
  v_action text;
  v_before jsonb;
  v_after jsonb;
  v_old_state jsonb;
  v_new_state jsonb;
  v_prev_setting text := nullif(current_setting('app.user_role_previous_state', true), '');
  v_prev jsonb;
  v_changed text[] := '{}';
begin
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
    v_user_id := new.user_id;
    v_new_state := jsonb_build_object(
      'userId', new.user_id,
      'role', new.role,
      'active', new.disabled_at is null,
      'mustChangePassword', new.must_change_password
    );
    v_after := v_new_state;

    -- Alguns RPCs insertam linha explícita para alvo legado que antes não
    -- tinha linha (implicitamente operator ativo). Nesses casos o estado
    -- anterior vem de `app.user_role_previous_state` para a auditoria refletir
    -- a mudança real (papel_alterado / usuario_desativado) e não uma criação.
    if v_prev_setting is not null then
      begin
        v_prev := v_prev_setting::jsonb;
      exception when others then
        v_prev := null;
      end;
      if v_prev is not null and jsonb_typeof(v_prev) <> 'object' then
        v_prev := null;
      end if;
      perform set_config('app.user_role_previous_state', '', true);
    end if;

    if v_prev is not null then
      v_before := v_prev;
      if v_prev->>'role' is distinct from new.role then
        v_changed := array_append(v_changed, 'role');
      end if;
      if coalesce((v_prev->>'active')::boolean, false) is distinct from (new.disabled_at is null) then
        v_changed := array_append(v_changed, 'active');
      end if;
      if coalesce((v_prev->>'mustChangePassword')::boolean, false)
         is distinct from new.must_change_password then
        v_changed := array_append(v_changed, 'mustChangePassword');
      end if;

      if array_length(v_changed, 1) is null then
        return new;
      end if;

      if 'role' = any(v_changed) then
        v_action := 'papel_alterado';
      elsif 'active' = any(v_changed) then
        v_action := case when new.disabled_at is not null then 'usuario_desativado' else 'usuario_reativado' end;
      else
        v_action := case when new.must_change_password then 'senha_temporaria_exigida' else 'senha_definida' end;
      end if;
    else
      v_action := 'papel_atribuido';
      v_before := null;
    end if;
  elsif tg_op = 'UPDATE' then
    v_user_id := new.user_id;
    v_old_state := jsonb_build_object(
      'userId', old.user_id,
      'role', old.role,
      'active', old.disabled_at is null,
      'mustChangePassword', old.must_change_password
    );
    v_new_state := jsonb_build_object(
      'userId', new.user_id,
      'role', new.role,
      'active', new.disabled_at is null,
      'mustChangePassword', new.must_change_password
    );
    v_before := v_old_state;
    v_after := v_new_state;

    if old.role is distinct from new.role then
      v_changed := array_append(v_changed, 'role');
    end if;
    if old.disabled_at is distinct from new.disabled_at then
      v_changed := array_append(v_changed, 'active');
    end if;
    if old.must_change_password is distinct from new.must_change_password then
      v_changed := array_append(v_changed, 'mustChangePassword');
    end if;

    -- Sem mudança efetiva de estado (ex.: apenas updated_at): não audita.
    if array_length(v_changed, 1) is null then
      return new;
    end if;

    if 'role' = any(v_changed) then
      v_action := 'papel_alterado';
    elsif 'active' = any(v_changed) then
      v_action := case when new.disabled_at is not null then 'usuario_desativado' else 'usuario_reativado' end;
    else
      v_action := case when new.must_change_password then 'senha_temporaria_exigida' else 'senha_definida' end;
    end if;
  else
    v_user_id := old.user_id;
    v_action := 'papel_removido';
    v_before := jsonb_build_object(
      'userId', old.user_id,
      'role', old.role,
      'active', old.disabled_at is null,
      'mustChangePassword', old.must_change_password
    );
    -- Ausência de linha equivale a operator ativo.
    v_after := jsonb_build_object(
      'userId', old.user_id,
      'role', 'operator',
      'active', true,
      'mustChangePassword', false
    );
    v_changed := array_append(v_changed, 'role');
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
      'userId', v_user_id,
      'changedFields', to_jsonb(v_changed)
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
-- 4. Validação comum: alvo administrável
-- ---------------------------------------------------------------------------
-- Exige sessão ativa de admin/owner (via is_admin(), reescrito na 0018),
-- recusa owner, conta inexistente e o próprio usuário.
create or replace function public.admin_assert_user_manageable(p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text;
begin
  if auth.uid() is null then
    raise exception 'Sessão necessária.' using errcode = '42501';
  end if;
  if not public.is_admin() then
    raise exception 'Você não tem permissão para administrar usuários.' using errcode = '42501';
  end if;
  if p_user_id is null then
    raise exception 'Usuário inválido.' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception 'Usuário não encontrado.' using errcode = 'P0002';
  end if;

  -- Ausência de linha = operator ativo (subconsulta escalar garante fallback
  -- mesmo quando o SELECT não retorna linha).
  v_role := coalesce(
    (select r.role from public.user_roles r where r.user_id = p_user_id limit 1),
    'operator'
  );

  if v_role = 'owner' then
    raise exception 'O owner é fixo e não pode ser alterado.' using errcode = '42501';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'Você não pode alterar o próprio acesso.' using errcode = '42501';
  end if;

  return jsonb_build_object('userId', p_user_id, 'role', v_role);
end;
$$;

revoke all on function public.admin_assert_user_manageable(uuid) from public;
revoke all on function public.admin_assert_user_manageable(uuid) from anon;
grant execute on function public.admin_assert_user_manageable(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Alterar papel (sem owner, sem self, preservando flags em operator)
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
  v_target jsonb;
  v_current_role text;
  v_actor_role text := coalesce(public.current_app_role(), 'operator');
begin
  if auth.uid() is null then
    raise exception 'Sessão necessária.' using errcode = '42501';
  end if;
  if not public.is_admin() then
    raise exception 'Você não tem permissão para administrar usuários.' using errcode = '42501';
  end if;

  if p_role is null or p_role not in ('admin', 'eventos', 'operator') then
    raise exception 'Papel inválido. O owner é fixo e não pode ser atribuído.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('user_roles_admin'));
  v_target := public.admin_assert_user_manageable(p_user_id);

  perform set_config('app.audit_request_id', coalesce(p_request_id, ''), true);

  select r.role
    into v_current_role
  from public.user_roles r
  where r.user_id = p_user_id
  for update;

  -- Ausência de linha = operator ativo.
  if coalesce(v_current_role, 'operator') = p_role then
    return jsonb_build_object(
      'ok', true,
      'changed', false,
      'userId', p_user_id,
      'role', p_role
    );
  end if;

  if v_current_role is null then
    -- Alvo legado sem linha: cria linha explícita preservando o operator
    -- anterior como estado auditado e guardando papel/status/senha.
    perform set_config(
      'app.user_role_previous_state',
      jsonb_build_object(
        'userId', p_user_id,
        'role', 'operator',
        'active', true,
        'mustChangePassword', false
      )::text,
      true
    );
    insert into public.user_roles (user_id, role, must_change_password)
    values (p_user_id, p_role, false);
  else
    -- Mantém disabled_at/must_change_password ao trocar apenas o papel.
    update public.user_roles
       set role = p_role
     where user_id = p_user_id;
  end if;

  return jsonb_build_object(
    'ok', true,
    'changed', true,
    'userId', p_user_id,
    'previousRole', coalesce(v_current_role, 'operator'),
    'role', p_role,
    'actorRole', v_actor_role
  );
end;
$$;

revoke all on function public.admin_set_user_role(uuid, text, text) from public;
revoke all on function public.admin_set_user_role(uuid, text, text) from anon;
grant execute on function public.admin_set_user_role(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Ativar/desativar usuário (sem owner, sem self)
-- ---------------------------------------------------------------------------
create or replace function public.admin_set_user_active(
  p_user_id uuid,
  p_active boolean,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_target jsonb;
  v_role text;
  v_current_disabled timestamptz;
  v_has_row boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Sessão necessária.' using errcode = '42501';
  end if;
  if not public.is_admin() then
    raise exception 'Você não tem permissão para administrar usuários.' using errcode = '42501';
  end if;
  if p_active is null then
    raise exception 'Estado inválido.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('user_roles_admin'));
  v_target := public.admin_assert_user_manageable(p_user_id);
  v_role := coalesce(v_target->>'role', 'operator');

  perform set_config('app.audit_request_id', coalesce(p_request_id, ''), true);

  select r.disabled_at
    into v_current_disabled
  from public.user_roles r
  where r.user_id = p_user_id
  for update;
  v_has_row := found;

  if p_active then
    -- Legado sem linha já é operator ativo.
    if not v_has_row or v_current_disabled is null then
      return jsonb_build_object(
        'ok', true,
        'changed', false,
        'userId', p_user_id,
        'role', v_role,
        'active', true
      );
    end if;
    update public.user_roles
       set disabled_at = null,
           disabled_by = null
     where user_id = p_user_id;
  else
    if v_has_row and v_current_disabled is not null then
      return jsonb_build_object(
        'ok', true,
        'changed', false,
        'userId', p_user_id,
        'role', v_role,
        'active', false
      );
    end if;
    if v_has_row then
      update public.user_roles
         set disabled_at = now(),
             disabled_by = auth.uid()
       where user_id = p_user_id;
    else
      perform set_config(
        'app.user_role_previous_state',
        jsonb_build_object(
          'userId', p_user_id,
          'role', 'operator',
          'active', true,
          'mustChangePassword', false
        )::text,
        true
      );
      insert into public.user_roles (user_id, role, disabled_at, disabled_by, must_change_password)
      values (p_user_id, 'operator', now(), auth.uid(), false);
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'changed', true,
    'userId', p_user_id,
    'role', v_role,
    'active', p_active
  );
end;
$$;

revoke all on function public.admin_set_user_active(uuid, boolean, text) from public;
revoke all on function public.admin_set_user_active(uuid, boolean, text) from anon;
grant execute on function public.admin_set_user_active(uuid, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Listagem administrativa (somente admin/owner ativos)
-- ---------------------------------------------------------------------------
create or replace function public.admin_list_users()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb;
begin
  if auth.uid() is null then
    raise exception 'Sessão necessária.' using errcode = '42501';
  end if;
  if not public.is_admin() then
    raise exception 'Você não tem permissão para administrar usuários.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(item order by item->>'createdAt' desc, item->>'email' asc), '[]'::jsonb)
    into v_result
  from (
    select jsonb_build_object(
      'userId', u.id,
      'email', coalesce(u.email, ''),
      'role', coalesce(r.role, 'operator'),
      'active', (
        r.disabled_at is null
        and (u.banned_until is null or u.banned_until <= now())
      ),
      'mustChangePassword', coalesce(r.must_change_password, false),
      'createdAt', u.created_at,
      'updatedAt', coalesce(r.updated_at, u.created_at),
      'disabledAt', r.disabled_at,
      'lastSignInAt', u.last_sign_in_at
    ) as item
    from auth.users u
    left join public.user_roles r on r.user_id = u.id
  ) rows;

  return v_result;
end;
$$;

revoke all on function public.admin_list_users() from public;
revoke all on function public.admin_list_users() from anon;
grant execute on function public.admin_list_users() to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Registro no banco após criação no Supabase Auth (service_role)
-- ---------------------------------------------------------------------------
-- O servidor cria o usuário via Admin API (auto-confirmado) e em seguida
-- registra papel/senha temporária aqui usando service_role. O ator é validado
-- novamente no banco e o trigger de auditoria usa `app.actor_user_id`.
create or replace function public.admin_register_user(
  p_user_id uuid,
  p_role text,
  p_must_change_password boolean default true,
  p_actor_user_id uuid default null,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_role text;
  v_actor_disabled timestamptz;
  v_actor_banned timestamptz;
  v_actor_email text;
begin
  if coalesce(auth.role(), '') not in ('service_role', '') then
    raise exception 'admin_register_user exige contexto de serviço (service_role).'
      using errcode = '42501';
  end if;
  if p_user_id is null then
    raise exception 'Usuário inválido.' using errcode = '22023';
  end if;
  if p_role is null or p_role not in ('admin', 'eventos', 'operator') then
    raise exception 'Papel inválido. O owner é fixo e não pode ser atribuído.' using errcode = '22023';
  end if;
  if p_actor_user_id is null then
    raise exception 'Ator obrigatório.' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception 'Usuário não encontrado.' using errcode = 'P0002';
  end if;

  select coalesce(r.role, 'operator'), r.disabled_at, u.banned_until, u.email
    into v_actor_role, v_actor_disabled, v_actor_banned, v_actor_email
  from auth.users u
  left join public.user_roles r on r.user_id = u.id
  where u.id = p_actor_user_id;

  if not found
     or v_actor_disabled is not null
     or (v_actor_banned is not null and v_actor_banned > now())
     or v_actor_role not in ('owner', 'admin') then
    raise exception 'Ator sem permissão para administrar usuários.' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext('user_roles_admin'));

  if exists (select 1 from public.user_roles r where r.user_id = p_user_id) then
    raise exception 'Usuário já registrado.' using errcode = '23505';
  end if;

  perform set_config('app.actor_user_id', p_actor_user_id::text, true);
  perform set_config('app.actor_label', coalesce(nullif(v_actor_email, ''), 'Administrador'), true);
  perform set_config('app.audit_request_id', coalesce(p_request_id, ''), true);

  insert into public.user_roles (
    user_id, role, must_change_password, disabled_at, disabled_by, updated_at
  ) values (
    p_user_id, p_role, coalesce(p_must_change_password, true), null, null, now()
  );

  return jsonb_build_object(
    'ok', true,
    'userId', p_user_id,
    'role', p_role,
    'mustChangePassword', coalesce(p_must_change_password, true)
  );
end;
$$;

revoke all on function public.admin_register_user(uuid, text, boolean, uuid, text) from public;
revoke all on function public.admin_register_user(uuid, text, boolean, uuid, text) from anon;
revoke all on function public.admin_register_user(uuid, text, boolean, uuid, text) from authenticated;
grant execute on function public.admin_register_user(uuid, text, boolean, uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 9. Conclusão da troca obrigatória de senha (pelo próprio usuário)
-- ---------------------------------------------------------------------------
create or replace function public.complete_password_change(
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_changed integer := 0;
  v_must_change boolean := false;
  v_marker_pending boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Sessão necessária.' using errcode = '42501';
  end if;
  if not public.is_active_user() then
    raise exception 'Conta desativada ou sessão inválida.' using errcode = '42501';
  end if;

  -- A marca é gravada pela Admin API no mesmo PUT da nova senha em
  -- `auth.users.raw_app_meta_data` (app_metadata, não editável pelo cliente).
  -- Sem ela, um usuário com senha temporária não pode chamar este RPC
  -- diretamente via PostgREST para remover o próprio bloqueio.
  select coalesce(
    u.raw_app_meta_data->>'radisson_password_change_pending' = 'true',
    false
  )
    into v_marker_pending
  from auth.users u
  where u.id = auth.uid();

  select coalesce(
    (select r.must_change_password
       from public.user_roles r
      where r.user_id = auth.uid()
      limit 1),
    false
  )
    into v_must_change;

  if not v_marker_pending then
    if v_must_change then
      raise exception 'Nenhuma alteração de senha pendente para finalizar.'
        using errcode = '42501';
    end if;
    return jsonb_build_object('ok', true, 'changed', false);
  end if;

  perform set_config('app.audit_request_id', coalesce(p_request_id, ''), true);

  update public.user_roles
     set must_change_password = false
   where user_id = auth.uid()
     and must_change_password = true;
  get diagnostics v_changed = row_count;

  return jsonb_build_object('ok', true, 'changed', v_changed > 0);
end;
$$;

revoke all on function public.complete_password_change(text) from public;
revoke all on function public.complete_password_change(text) from anon;
grant execute on function public.complete_password_change(text) to authenticated;

commit;