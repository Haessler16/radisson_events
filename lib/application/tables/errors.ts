/**
 * Erros tipados do domínio de Mesas.
 *
 * A mensagem pública é genérica. Códigos de domínio da RPC PostgreSQL são
 * convertidos aqui para erros de aplicação, sem vazar detalhes do banco.
 */
import { AppError } from '../../security/errors.ts';

export type TableErrorCode =
  | 'TABLE_NOT_FOUND'
  | 'TABLE_INACTIVE'
  | 'RESERVATION_NOT_FOUND'
  | 'RESERVATION_NOT_ASSIGNABLE'
  | 'EVENT_MISMATCH'
  | 'TABLE_CAPACITY_EXCEEDED'
  | 'TABLE_ASSIGNMENT_CONFLICT'
  | 'FORBIDDEN'
  | 'INVALID_INPUT'
  | 'EVENT_NOT_FOUND'
  | 'TABLE_NUMBER_CONFLICT'
  | 'TABLE_CAPACITY_BELOW_OCCUPANCY'
  | 'TABLE_HAS_ASSIGNMENTS'
  | 'RESERVATION_NOT_ASSIGNED'
  | 'CHECKOUT_REQUIRES_CHECK_IN'
  | 'RESERVATION_ALREADY_CHECKED_OUT'
  | 'RESERVATION_NOT_CHECKED_OUT'
  | 'UPSTREAM_UNAVAILABLE';

const SAFE_MESSAGES: Record<TableErrorCode, string> = {
  TABLE_NOT_FOUND: 'Mesa não encontrada.',
  TABLE_INACTIVE: 'A mesa está inativa e não aceita atribuições.',
  RESERVATION_NOT_FOUND: 'Reserva não encontrada.',
  RESERVATION_NOT_ASSIGNABLE: 'A reserva não pode ser atribuída (cancelada ou em lista de espera).',
  EVENT_MISMATCH: 'A reserva e a mesa pertencem a edições diferentes.',
  TABLE_CAPACITY_EXCEEDED: 'A capacidade da mesa foi excedida.',
  TABLE_ASSIGNMENT_CONFLICT: 'Já existe uma atribuição conflitante para esta reserva.',
  FORBIDDEN: 'Você não tem permissão para acessar ou gerenciar mesas.',
  INVALID_INPUT: 'Dados inválidos.',
  EVENT_NOT_FOUND: 'Edição não encontrada.',
  TABLE_NUMBER_CONFLICT: 'Já existe uma mesa com este número nesta edição.',
  TABLE_CAPACITY_BELOW_OCCUPANCY: 'A nova capacidade é menor que a ocupação atual da mesa.',
  TABLE_HAS_ASSIGNMENTS: 'A mesa possui reservas atribuídas e não pode ser desativada ou excluída.',
  RESERVATION_NOT_ASSIGNED: 'Reserva não está atribuída a uma mesa.',
  CHECKOUT_REQUIRES_CHECK_IN: 'É necessário registrar o check-in antes do checkout.',
  RESERVATION_ALREADY_CHECKED_OUT: 'O checkout desta reserva já foi registrado.',
  RESERVATION_NOT_CHECKED_OUT: 'A reserva não possui checkout registrado.',
  UPSTREAM_UNAVAILABLE: 'Banco de dados temporariamente indisponível.',
};

const KNOWN_CODES = new Set<string>(Object.keys(SAFE_MESSAGES));

export class TableError extends Error {
  readonly code: TableErrorCode;
  readonly safeMessage: string;

  constructor(code: TableErrorCode, safeMessage?: string) {
    const message = safeMessage ?? SAFE_MESSAGES[code];
    super(message);
    this.name = 'TableError';
    this.code = code;
    this.safeMessage = message;
  }

  toJSON(): { code: TableErrorCode; message: string } {
    return { code: this.code, message: this.safeMessage };
  }
}

export function isTableError(value: unknown): value is TableError {
  return value instanceof TableError;
}

export function tableErrorFromCode(code: string): TableError {
  if (KNOWN_CODES.has(code)) {
    return new TableError(code as TableErrorCode);
  }
  return new TableError('UPSTREAM_UNAVAILABLE');
}

export function mapTableUpstreamError(error: unknown): TableError {
  if (error instanceof TableError) return error;
  if (error instanceof AppError) {
    if (error.status === 401 || error.status === 403) return new TableError('FORBIDDEN');
    if (error.status === 404) return new TableError('UPSTREAM_UNAVAILABLE');
    if (error.status === 400 || error.status === 422) return new TableError('INVALID_INPUT');
  }
  return new TableError('UPSTREAM_UNAVAILABLE');
}
