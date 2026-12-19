/**
 * Acesso efetivo resolvido no banco (`public.get_my_access()`).
 *
 * O servidor nunca confia no cliente para papel/permissões: o token do usuário
 * é enviado ao PostgREST e o banco recalcula sessão ativa, papel, matriz
 * dinâmica e troca obrigatória de senha. Qualquer resposta inválida, inativa,
 * de outro usuário ou com erro falha fechado (`null`).
 */
import {
  ALL_PERMISSIONS,
  applyProtectedPermissionRules,
  defaultRolePermissionMap,
  isAppRole,
  isManagedRole,
  normalizeRolePermissionDependencies,
  type AppRole,
  type Permission,
  type RolePermissionMap,
} from '../security/permissions.ts';

export type ResolvedAccess = {
  userId: string;
  role: AppRole;
  permissions: readonly Permission[];
  mustChangePassword: boolean;
};

function normalizeResolvedPermissions(
  role: AppRole,
  raw: readonly unknown[],
): readonly Permission[] {
  if (role === 'owner') {
    return Object.freeze([...ALL_PERMISSIONS]);
  }

  const map = defaultRolePermissionMap(role);
  for (const permission of ALL_PERMISSIONS) map[permission] = false;
  const valid = new Set<Permission>();
  for (const value of raw) {
    if (typeof value === 'string' && (ALL_PERMISSIONS as readonly string[]).includes(value)) {
      valid.add(value as Permission);
    }
  }
  for (const permission of ALL_PERMISSIONS) map[permission] = valid.has(permission);

  // Invariantes fail-closed: permissões protegidas e dependências não podem ser
  // concedidas apenas por um payload adulterado/legado do banco.
  let normalized: RolePermissionMap = map;
  if (isManagedRole(role)) {
    normalized = applyProtectedPermissionRules(role, normalized);
  } else {
    normalized['users.manage_owner'] = false;
    normalized['users.manage'] = false;
  }
  normalized = normalizeRolePermissionDependencies(normalized);
  if (isManagedRole(role)) {
    normalized = applyProtectedPermissionRules(role, normalized);
    normalized = normalizeRolePermissionDependencies(normalized);
  }

  return Object.freeze(ALL_PERMISSIONS.filter((permission) => normalized[permission]));
}

/**
 * Consulta o acesso efetivo usando o access token do próprio usuário.
 * `expectedUserId`, quando informado, impede aceitar resposta de outra sessão.
 */
export async function fetchMyAccess(
  supabaseUrl: string,
  publishableKey: string,
  accessToken: string,
  expectedUserId?: string,
): Promise<ResolvedAccess | null> {
  try {
    const base = supabaseUrl.replace(/\/$/, '');
    const response = await fetch(`${base}/rest/v1/rpc/get_my_access`, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
      cache: 'no-store',
    });
    if (!response.ok) return null;

    const data = (await response.json()) as Record<string, unknown> | null;
    if (!data || typeof data !== 'object' || data.active !== true) return null;

    const userId = typeof data.userId === 'string' ? data.userId.trim() : '';
    if (!userId) return null;
    if (expectedUserId && userId !== expectedUserId) return null;
    if (!isAppRole(data.role)) return null;
    if (!Array.isArray(data.permissions)) return null;

    const mustChangePassword = data.mustChangePassword === true;
    const permissions = normalizeResolvedPermissions(data.role, data.permissions);

    return Object.freeze({
      userId,
      role: data.role,
      permissions,
      mustChangePassword,
    });
  } catch {
    return null;
  }
}
