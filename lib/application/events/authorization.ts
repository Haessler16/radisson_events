/**
 * Identidade e autorização da camada de aplicação.
 *
 * O Principal vem exclusivamente de autenticação validada (JWT Supabase +
 * `public.user_roles`). Headers, argumentos de ferramenta ou cursores nunca
 * criam identidade.
 */
import { EventReadError } from './errors.ts';

export type PrincipalRole = 'admin' | 'operator';

export type Principal = {
  userId: string;
  role: PrincipalRole;
};

export function assertValidPrincipal(principal: Principal): Principal {
  if (
    !principal ||
    typeof principal.userId !== 'string' ||
    principal.userId.trim().length === 0 ||
    (principal.role !== 'admin' && principal.role !== 'operator')
  ) {
    throw new EventReadError('FORBIDDEN', 'Identidade inválida.');
  }
  return { userId: principal.userId, role: principal.role };
}

/** Nesta ficha toda operação é de leitura; ambos os papéis podem ler. */
export function assertCanRead(principal: Principal): Principal {
  const valid = assertValidPrincipal(principal);
  return valid;
}

/** Apenas admin recebe PII/provenance no detalhe da reserva. */
export function canViewSensitiveReservation(principal: Principal): boolean {
  return assertValidPrincipal(principal).role === 'admin';
}
