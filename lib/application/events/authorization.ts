/**
 * Identidade e autorização da camada de aplicação.
 *
 * O Principal vem exclusivamente de autenticação validada (JWT Supabase +
 * `public.get_my_access()`). Headers, argumentos de ferramenta ou cursores
 * nunca criam identidade. As permissões efetivas são verificadas por seção
 * (`events.view`, `reservations.view`, `tables.view`, `analytics.view`, etc.).
 */
import { normalizePrincipal, principalHasPermission, type Principal } from '../access/principal.ts';
import type { AppRole, Permission } from '../../security/permissions.ts';
import { EventReadError } from './errors.ts';

export type { Principal } from '../access/principal.ts';
export type PrincipalRole = AppRole;

export function assertValidPrincipal(principal: Principal): Principal {
  const normalized = normalizePrincipal(principal);
  if (!normalized) {
    throw new EventReadError('FORBIDDEN', 'Identidade inválida.');
  }
  return normalized;
}

/** Exige uma permissão de seção (ex.: events.view, reservations.view). */
export function assertHasPermission(
  principal: Principal,
  permission: Permission,
): Principal {
  const valid = assertValidPrincipal(principal);
  if (!principalHasPermission(valid, permission)) {
    throw new EventReadError('FORBIDDEN', 'Operação não autorizada.');
  }
  return valid;
}

/** Leitura operacional: exige identidade válida e permissão de seção. */
export function assertCanRead(principal: Principal, permission: Permission = 'events.view'): Principal {
  return assertHasPermission(principal, permission);
}

/** Analytics é restrito a quem tem `analytics.view` na matriz dinâmica. */
export function assertCanViewAnalytics(principal: Principal): Principal {
  return assertHasPermission(principal, 'analytics.view');
}

export function canViewAnalytics(principal: Principal): boolean {
  return principalHasPermission(assertValidPrincipal(principal), 'analytics.view');
}

/** Dados sensíveis da reserva dependem de `reservations.view_sensitive`. */
export function canViewSensitiveReservation(principal: Principal): boolean {
  return principalHasPermission(
    assertValidPrincipal(principal),
    'reservations.view_sensitive',
  );
}
