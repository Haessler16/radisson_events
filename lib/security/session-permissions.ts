import {
  hasPermission,
  type AppRole,
  type Permission,
} from './permissions.ts';

/**
 * Checagem de permissão para a interface (apenas oculta/exibe controles).
 * Usa a lista efetiva resolvida no servidor (`session.permissions`); recorre à
 * matriz estática só quando ela não existe (compatibilidade).
 */
export function sessionHasPermission(
  session: { permissions?: readonly Permission[]; role?: AppRole | null } | null | undefined,
  permission: Permission,
): boolean {
  if (!session) return false;
  if (Array.isArray(session.permissions)) return session.permissions.includes(permission);
  return hasPermission(session.role ?? null, permission);
}
