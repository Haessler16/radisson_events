/**
 * Erro de aplicação com status HTTP e detalhes seguros.
 *
 * `details` só é devolvido ao cliente quando é explicitamente marcado como
 * público (`publicDetails`). Mensagens de banco de dados, stack traces e
 * variáveis de ambiente nunca chegam ao navegador.
 */
export class AppError extends Error {
  status: number;
  details?: unknown;
  publicDetails?: boolean;

  constructor(message: string, status = 400, details?: unknown, publicDetails = false) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.details = details;
    this.publicDetails = publicDetails;
  }
}

export class ValidationError extends AppError {
  constructor(issues: { path: string; message: string }[]) {
    super('Dados inválidos. Revise os campos destacados.', 422, { issues }, true);
    this.name = 'ValidationError';
  }
}

export class RateLimitError extends AppError {
  constructor(message = 'Muitas tentativas. Aguarde alguns instantes e tente novamente.', retryAfterSeconds = 60) {
    super(message, 429, { retryAfterSeconds }, true);
    this.name = 'RateLimitError';
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Origem da requisição não autorizada.') {
    super(message, 403);
    this.name = 'ForbiddenError';
  }
}
