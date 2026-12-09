/** Utilitários de requisição: IP confiável, limites de corpo e validação. */
import { AppError } from './errors.ts';

export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
export const IMPORT_MAX_BODY_BYTES = 2 * 1024 * 1024;
export const CSP_REPORT_MAX_BODY_BYTES = 16 * 1024;

/**
 * IP do cliente segundo o proxy da plataforma (Vercel).
 * Usado apenas para rate limiting por IP — nunca como identidade.
 */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  return 'unknown';
}

export async function hashKey(prefix: string, value: string): Promise<string> {
  const salt =
    process.env.APP_RATE_LIMIT_SALT || process.env.APP_SESSION_SECRET || 'radisson-rate-limit';
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${salt}:${prefix}:${value}`),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

const JSON_TYPES = ['application/json', 'application/*+json'];

function contentTypeOf(request: Request): string {
  return (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
}

export function assertJsonContentType(request: Request): void {
  const type = contentTypeOf(request);
  const looksJson = JSON_TYPES.some((allowed) =>
    allowed.endsWith('/*+json') ? type.endsWith('+json') : type === allowed,
  );
  if (!looksJson) {
    throw new AppError('Envie a requisição como application/json.', 415);
  }
}

/** Lê o corpo com limite explícito de bytes e sem confiar no Content-Length. */
export async function readBodyWithLimit(
  request: Request,
  maxBytes = DEFAULT_MAX_BODY_BYTES,
): Promise<string> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new AppError('Corpo da requisição muito grande.', 413);
  }
  const text = await request.text();
  const size = new TextEncoder().encode(text).length;
  if (size > maxBytes) {
    throw new AppError('Corpo da requisição muito grande.', 413);
  }
  return text;
}

/**
 * Lê o corpo bruto (upload de planilha) com limite explícito de bytes.
 * Diferente de `readBodyWithLimit`, não decodifica texto: binário é preservado.
 */
export async function readBytesWithLimit(
  request: Request,
  maxBytes = DEFAULT_MAX_BODY_BYTES,
  tooLargeMessage = 'Arquivo muito grande.',
): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new AppError(tooLargeMessage, 413);
  }
  const buffer = await request.arrayBuffer();
  if (buffer.byteLength > maxBytes) {
    throw new AppError(tooLargeMessage, 413);
  }
  return new Uint8Array(buffer);
}

export function assertPlainObject(value: unknown): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError('Corpo da requisição inválido: envie um objeto JSON.', 400);
  }
}

export function parseJsonBody(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppError('Corpo da requisição inválido: envie JSON.', 400);
  }
}

/** Rejeita caracteres de controle (NUL, ESC etc.) em texto de usuário. */
export function hasControlCharacters(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}
