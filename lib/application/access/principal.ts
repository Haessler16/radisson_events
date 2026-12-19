/**
 * Principal: identidade autenticada + autorização derivada.
 *
 * A identidade (`userId`) e o papel vêm exclusivamente de autenticação
 * validada no servidor (JWT Supabase + `public.get_my_access()`). Um Principal
 * "resolvido" (criado por `createResolvedPrincipal` com a matriz dinâmica) é
 * marcado internamente; qualquer objeto plano com `permissions` é tratado como
 * não confiável e tem as permissões descartadas/recalculadas pela matriz
 * estática do papel. Assim o cliente nunca consegue injetar permissões.
 */
import {
  ALL_PERMISSIONS,
  applyProtectedPermissionRules,
  defaultRolePermissionMap,
  isAppRole,
  isManagedRole,
  normalizeRolePermissionDependencies,
  permissionsFor,
  type AppRole,
  type Permission,
  type RolePermissionMap,
} from '../../security/permissions.ts';

export type Principal = {
  userId: string;
  role: AppRole;
  /** Derivado no servidor (matriz estática ou dinâmica confiável). */
  permissions: readonly Permission[];
};

type PrincipalInput = {
  userId?: unknown;
  role?: unknown;
  permissions?: unknown;
};

/** Marca objetos criados pelo servidor a partir de `get_my_access`. */
const TRUSTED_PRINCIPALS = new WeakSet<Principal>();

function freezePermissions(values: readonly Permission[]): readonly Permission[] {
  return Object.freeze([...values]);
}

function normalizeDynamicPermissions(
  role: AppRole,
  raw: readonly Permission[],
): readonly Permission[] {
  if (role === 'owner') return freezePermissions(ALL_PERMISSIONS);

  const valid = new Set<Permission>(raw);
  let map: RolePermissionMap = defaultRolePermissionMap(role);
  for (const permission of ALL_PERMISSIONS) map[permission] = valid.has(permission);
  if (!isManagedRole(role)) {
    map['users.manage'] = false;
    map['users.manage_owner'] = false;
  } else {
    map = applyProtectedPermissionRules(role, map);
  }
  map = normalizeRolePermissionDependencies(map);
  if (isManagedRole(role)) {
    map = applyProtectedPermissionRules(role, map);
    map = normalizeRolePermissionDependencies(map);
  }
  return freezePermissions(ALL_PERMISSIONS.filter((permission) => map[permission]));
}

/**
 * Cria o Principal confiável a partir do acesso resolvido no servidor.
 * Aplica invariantes fail-closed de permissões protegidas e dependências.
 */
export function createResolvedPrincipal(input: {
  userId: string;
  role: AppRole;
  permissions: readonly Permission[];
}): Principal {
  const userId = typeof input.userId === 'string' ? input.userId.trim() : '';
  if (!userId) throw new Error('Principal inválido.');
  if (!isAppRole(input.role)) throw new Error('Principal inválido.');
  const permissions = normalizeDynamicPermissions(input.role, input.permissions);
  const principal: Principal = Object.freeze({
    userId,
    role: input.role,
    permissions,
  });
  TRUSTED_PRINCIPALS.add(principal);
  return principal;
}

/**
 * Valida e normaliza um Principal. Retorna `null` quando a identidade é
 * inválida. Permissões fornecidas em objetos planos são descartadas; apenas
 * Principals criados por `createResolvedPrincipal` preservam a matriz dinâmica.
 */
export function normalizePrincipal(input: PrincipalInput | null | undefined): Principal | null {
  if (!input) return null;
  if (
    typeof input === 'object' &&
    TRUSTED_PRINCIPALS.has(input as Principal) &&
    isAppRole((input as Principal).role)
  ) {
    return input as Principal;
  }

  const userId = typeof input.userId === 'string' ? input.userId.trim() : '';
  if (userId.length === 0) return null;
  if (!isAppRole(input.role)) return null;

  return Object.freeze({
    userId,
    role: input.role,
    permissions: freezePermissions(permissionsFor(input.role)),
  });
}

/** Igual a `normalizePrincipal`, mas lança quando a identidade é inválida. */
export function createPrincipal(input: { userId: string; role: AppRole }): Principal {
  const principal = normalizePrincipal(input);
  if (!principal) throw new Error('Principal inválido.');
  return principal;
}

export function principalHasPermission(principal: Principal, permission: Permission): boolean {
  return principal.permissions.includes(permission);
}
