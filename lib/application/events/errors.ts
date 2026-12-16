/**
 * Erros tipados da camada de leitura.
 *
 * A mensagem pública é sempre genérica: detalhes do PostgREST, nomes de
 * políticas RLS e mensagens internas nunca atravessam esta fronteira.
 */
import { AppError } from '../../security/errors.ts';

export type EventReadErrorCode =
  | 'NOT_FOUND'
  | 'INVALID_CURSOR'
  | 'INVALID_INPUT'
  | 'RESULT_TOO_LARGE'
  | 'UPSTREAM_UNAVAILABLE'
  | 'AUTH_EXPIRED'
  | 'FORBIDDEN';

const SAFE_MESSAGES: Record<EventReadErrorCode, string> = {
  NOT_FOUND: 'Recurso não encontrado.',
  INVALID_CURSOR: 'Cursor inválido. Reinicie a listagem sem cursor.',
  INVALID_INPUT: 'Parâmetros inválidos.',
  RESULT_TOO_LARGE: 'O conjunto de dados excede o limite permitido para esta consulta.',
  UPSTREAM_UNAVAILABLE: 'Banco de dados temporariamente indisponível.',
  AUTH_EXPIRED: 'Autenticação ausente, inválida ou expirada.',
  FORBIDDEN: 'Operação não autorizada.',
};

export class EventReadError extends Error {
  readonly code: EventReadErrorCode;
  readonly safeMessage: string;

  constructor(code: EventReadErrorCode, safeMessage?: string) {
    const message = safeMessage ?? SAFE_MESSAGES[code];
    super(message);
    this.name = 'EventReadError';
    this.code = code;
    this.safeMessage = message;
  }

  toJSON(): { code: EventReadErrorCode; message: string } {
    return { code: this.code, message: this.safeMessage };
  }
}

export function isEventReadError(value: unknown): value is EventReadError {
  return value instanceof EventReadError;
}

/**
 * Converte falhas do cliente Supabase em erros de aplicação sem vazar o
 * conteúdo original. 401/403 significam que o token/RLS recusou; qualquer
 * outra falha é indisponibilidade controlada.
 */
export function mapUpstreamError(error: unknown): EventReadError {
  if (error instanceof EventReadError) return error;
  if (error instanceof AppError) {
    if (error.status === 401) return new EventReadError('AUTH_EXPIRED');
    if (error.status === 403) return new EventReadError('FORBIDDEN');
    if (error.status === 404) return new EventReadError('NOT_FOUND');
  }
  return new EventReadError('UPSTREAM_UNAVAILABLE');
}
