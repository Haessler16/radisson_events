/**
 * Identidade e autorização da camada de aplicação.
 *
 * O Principal vem exclusivamente de autenticação validada (JWT Supabase +
 * `public.user_roles`). Headers, argumentos de ferramenta ou cursores nunca
 * criam identidade. Permissões são derivadas da matriz central
 * (`lib/security/permissions.ts`) e recalculadas em `assertValidPrincipal`.
 */
import { normalizePrincipal, principalHasPermission, type Principal } from '../access/principal.ts';
import type { AppRole } from '../../security/permissions.ts';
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

/** Leitura operacional está disponível aos quatro papéis autenticados. */
export function assertCanRead(principal: Principal): Principal {
  return assertValidPrincipal(principal);
}

/** Analytics é restrito a owner/admin (permissão `analytics.view`). */
export function assertCanViewAnalytics(principal: Principal): Principal {
  const valid = assertValidPrincipal(principal);
  if (!principalHasPermission(valid, 'analytics.view')) {
    throw new EventReadError('FORBIDDEN', 'Operação não autorizada.');
  }
  return valid;
}

export function canViewAnalytics(principal: Principal): boolean {
  return principalHasPermission(assertValidPrincipal(principal), 'analytics.view');
}

/** Apenas owner/admin recebem PII/provenance no detalhe da reserva. */
export function canViewSensitiveReservation(principal: Principal): boolean {
  return principalHasPermission(
    assertValidPrincipal(principal),
    'reservations.view_sensitive',
  );
}
