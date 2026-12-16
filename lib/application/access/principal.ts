/**
 * Principal: identidade autenticada + autorização derivada.
 *
 * A identidade (`userId`) e o papel vêm exclusivamente de autenticação
 * validada no servidor (JWT Supabase + `public.user_roles`). Os permisos são
 * SEMPRE recalculados a partir do papel: um `permissions` enviado pelo cliente
 * é ignorado, então o Principal nunca é uma prova de autorização por si só.
 *
 * A autorização efetiva continua no servidor (rotas, serviços e RLS); este
 * objeto apenas transporta a identidade entre camadas.
 */
import {
  isAppRole,
  permissionsFor,
  type AppRole,
  type Permission,
} from '../../security/permissions.ts';

export type Principal = {
  userId: string;
  role: AppRole;
  /** Derivado do papel; nunca aceito de fora. */
  permissions: readonly Permission[];
};

type PrincipalInput = {
  userId?: unknown;
  role?: unknown;
};

/**
 * Valida e normaliza um Principal. Retorna `null` quando a identidade é
 * inválida. Permissões fornecidas na entrada são descartadas e recalculadas.
 */
export function normalizePrincipal(input: PrincipalInput | null | undefined): Principal | null {
  if (!input) return null;
  const userId = typeof input.userId === 'string' ? input.userId.trim() : '';
  if (userId.length === 0) return null;
  if (!isAppRole(input.role)) return null;

  return Object.freeze({
    userId,
    role: input.role,
    permissions: Object.freeze(permissionsFor(input.role)),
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
