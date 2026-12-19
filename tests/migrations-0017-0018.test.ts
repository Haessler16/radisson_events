import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';

async function readSql(name: string): Promise<string> {
  return fs.readFile(path.resolve('supabase/migrations', name), 'utf8');
}

test('migration 0017: administração de usuários, owner fixo, auditoria e registro service_role', async () => {
  const sql = await readSql('0017_user_administration.sql');

  assert.match(sql, /add column if not exists disabled_at timestamptz/i);
  assert.match(sql, /add column if not exists disabled_by uuid/i);
  assert.match(sql, /add column if not exists must_change_password boolean not null default false/i);
  assert.match(sql, /add column if not exists updated_at timestamptz not null default now\(\)/i);

  assert.match(sql, /function public\.is_active_user\(\)[\s\S]*?auth\.uid\(\) is not null[\s\S]*?r\.disabled_at is null[\s\S]*?u\.banned_until is null or u\.banned_until <= now\(\)/i);

  for (const fn of [
    'admin_assert_user_manageable',
    'admin_set_user_role',
    'admin_set_user_active',
    'admin_list_users',
    'admin_register_user',
    'complete_password_change',
  ]) {
    assert.match(sql, new RegExp(`function public\\.${fn}\\(`, 'i'), fn);
  }

  // Regras de autorização e owner intocável.
  assert.match(sql, /if not public\.is_admin\(\) then/i);
  assert.match(sql, /if v_role = 'owner' then[\s\S]*?O owner é fixo e não pode ser alterado/i);
  assert.match(sql, /p_user_id = auth\.uid\(\)[\s\S]*?Você não pode alterar o próprio acesso/i);
  assert.match(sql, /p_role not in \('admin', 'eventos', 'operator'\)/i);
  assert.match(sql, /O owner é fixo e não pode ser atribuído/i);

  // Auditoria automática e compatibilidade com alvo legado sem linha.
  assert.match(sql, /create trigger user_roles_audit[\s\S]*?after insert or update or delete on public\.user_roles/i);
  assert.match(sql, /app\.user_role_previous_state/);
  for (const action of [
    'papel_atribuido',
    'papel_alterado',
    'papel_removido',
    'usuario_desativado',
    'usuario_reativado',
    'senha_temporaria_exigida',
    'senha_definida',
  ]) {
    assert.match(sql, new RegExp(`'${action}'`), action);
  }
  assert.match(sql, /app\.actor_user_id/);
  assert.match(sql, /app\.actor_label/);
  assert.match(sql, /app\.audit_request_id/);

  // Registro pós-criação só pode ser executado por service_role.
  assert.match(sql, /revoke all on function public\.admin_register_user\(uuid, text, boolean, uuid, text\) from authenticated/i);
  assert.match(sql, /grant execute on function public\.admin_register_user\(uuid, text, boolean, uuid, text\) to service_role/i);
  assert.match(sql, /coalesce\(auth\.role\(\), ''\) not in \('service_role', ''\)/i);

  // Troca de senha conclui pelo próprio usuário, exige sessão ativa e a marca
  // server-only em app_metadata; sem ela não se pode limpar o próprio bloqueio.
  assert.match(sql, /function public\.complete_password_change\([\s\S]*?if not public\.is_active_user\(\) then/i);
  assert.match(sql, /raw_app_meta_data->>'radisson_password_change_pending'/i);
  assert.match(sql, /if not v_marker_pending then[\s\S]*?if v_must_change then[\s\S]*?Nenhuma alteração de senha pendente para finalizar/i);
  assert.match(sql, /where user_id = auth\.uid\(\)[\s\S]*?must_change_password = true/i);

  // Nenhuma tabela duplicada de usuários/auth é criada.
  assert.doesNotMatch(sql, /create table\s+(if not exists\s+)?public\.(users|profiles|app_users)/i);
});

test('migration 0018: matriz protegida, catálogo, helpers dinâmicos e RLS fail-closed', async () => {
  const sql = await readSql('0018_role_permissions.sql');

  assert.match(sql, /create table if not exists public\.role_permissions/i);
  assert.match(sql, /check \(role in \('admin', 'eventos', 'operator'\)\)/i);
  assert.match(sql, /revoke all on public\.role_permissions from authenticated/i);

  for (const permission of [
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
    'users.manage_owner',
  ]) {
    assert.match(sql, new RegExp(`'${permission.replace('.', '\\.')}'`, 'i'), permission);
  }

  // Guarda da matriz: protegidas sempre fixas e dependências validadas.
  assert.match(sql, /function public\.guard_role_permissions\(\)/i);
  assert.match(sql, /new\.permission = 'users\.manage_owner' and new\.allowed[\s\S]*?users\.manage_owner é exclusiva do owner/i);
  assert.match(sql, /new\.role = 'admin' and not new\.allowed/i);
  assert.match(sql, /new\.role <> 'admin' and new\.allowed/i);
  assert.match(sql, /create constraint trigger role_permissions_dependencies[\s\S]*?after insert or update or delete on public\.role_permissions/i);
  assert.match(sql, /create trigger role_permissions_audit[\s\S]*?after insert or update or delete on public\.role_permissions/i);
  assert.match(sql, /'role_permission'/);

  // Helpers dinâmicos exigem sessão ativa e nunca elevam privilégio.
  assert.match(sql, /function public\.has_app_permission\(p_permission text\)[\s\S]*?if not public\.is_active_user\(\) then[\s\S]*?return false/i);
  assert.match(sql, /p_permission = 'users\.manage_owner'[\s\S]*?return false/i);
  assert.match(sql, /p_permission = 'users\.manage' and v_role <> 'admin'[\s\S]*?return false/i);
  assert.match(sql, /function public\.get_my_access\(\)[\s\S]*?'active', true[\s\S]*?'permissions', v_permissions[\s\S]*?'mustChangePassword', v_must_change/i);
  assert.match(sql, /function public\.is_admin\(\)[\s\S]*?public\.has_app_permission\('users\.manage'\)/i);
  assert.match(sql, /function public\.is_owner\(\)[\s\S]*?public\.is_active_user\(\)/i);

  // Matriz somente consultada/editada pelo owner e com sincronização validada.
  assert.match(sql, /function public\.owner_get_role_permissions\(\)[\s\S]*?if not public\.is_owner\(\) then/i);
  assert.match(sql, /function public\.owner_set_role_permissions\([\s\S]*?if not public\.is_owner\(\) then/i);
  assert.match(sql, /if \(p_permissions->>'users\.manage_owner'\)::boolean then/i);
  assert.match(sql, /v_expected_manage := \(p_role = 'admin'\)/i);
  assert.match(sql, /for v_item in[\s\S]*?public\.app_permission_catalog\(\)/i);

  // RLS por permissão dinâmica nas seções.
  for (const [policy, permission] of [
    ['events_select_authenticated', 'events.view'],
    ['event_types_select_authenticated', 'events.view'],
    ['employees_select_authenticated', 'employees.view'],
    ['reservations_select_authenticated', 'reservations.view'],
    ['payments_select_authenticated', 'reservations.view'],
    ['info_blocks_select_authenticated', 'information.view'],
    ['audit_logs_select_authenticated', 'audit.view'],
    ['import_batches_select_authenticated', 'import.use'],
    ['authenticated_read_event_metric_snapshots', 'analytics.view'],
    ['event_tables_select_tables', 'tables.view'],
    ['table_assignments_select_tables', 'tables.view'],
  ] as const) {
    const pattern = new RegExp(
      `create policy ${policy}[\\s\\S]{0,500}?public\\.has_app_permission\\('${permission.replace('.', '\\.')}'\\)`,
      'i',
    );
    assert.match(sql, pattern, `${policy} deve exigir ${permission}`);
  }

  // Conta desativada/banida não lê nem a própria linha.
  assert.match(sql, /create policy user_roles_select_own[\s\S]*?user_id = auth\.uid\(\) and public\.is_active_user\(\)/i);

  // RPCs de período/estado revalidam permissão dinâmica.
  assert.match(sql, /function public\.set_current_period\([\s\S]*?has_app_permission\('events\.manage'\)/i);
  assert.match(sql, /function public\.change_event_edition_status\([\s\S]*?has_app_permission\('events\.manage'\)/i);

  // Importação: trigger + wrapper que checa antes do replay idempotente.
  assert.match(sql, /create trigger import_batches_guard_permission[\s\S]*?before insert on public\.import_batches/i);
  const wrapperStart = sql.indexOf('function public.import_reservations_batch_authorized');
  const delegation = sql.indexOf('return public.import_reservations_batch(', wrapperStart);
  assert.ok(wrapperStart > 0 && delegation > wrapperStart);
  const wrapperPrefix = sql.slice(wrapperStart, delegation);
  assert.match(wrapperPrefix, /auth\.uid\(\) is null/i);
  assert.match(wrapperPrefix, /not public\.is_active_user\(\) or not public\.has_app_permission\('import\.use'\)/i);
  assert.match(sql, /revoke all on function public\.import_reservations_batch\(\s*uuid, text, jsonb, integer, integer, jsonb, uuid, text, uuid, text, boolean\s*\) from authenticated/i);
  assert.match(sql, /grant execute on function public\.import_reservations_batch_authorized\([\s\S]*?to authenticated/i);
  assert.match(sql, /grant execute on function public\.import_reservations_batch_authorized\([\s\S]*?to service_role/i);
});

test('store Supabase chama o wrapper autenticado de importação', async () => {
  const source = await fs.readFile(path.resolve('lib/supabase/store.ts'), 'utf8');
  assert.match(source, /rpc<[\s\S]*?>\(\s*'import_reservations_batch_authorized'/);
  assert.doesNotMatch(source, /rpc<[\s\S]*?>\(\s*'import_reservations_batch'\s*,/);
  assert.match(source, /canReadEmployees[\s\S]*?this\.can\('employees\.view'\)/);
});
