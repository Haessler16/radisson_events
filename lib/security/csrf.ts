/**
 * Proteção CSRF em duas camadas:
 *  1. Validação de Origin/Sec-Fetch-Site contra uma allowlist exata.
 *  2. Token vinculado à sessão (HMAC), enviado por cookie e header
 *     (double submit) e recomputado no servidor.
 *
 * Origin NUNCA é inferido do header Host/forwarded (evita DNS rebinding).
 */
import {
  CSRF_COOKIE_NAME,
  getAllowedOrigins,
  getSigningSecret,
  isProduction,
  normalizeOrigin,
} from './config.ts';
import { readCookieValue } from './cookies.ts';
import { ForbiddenError } from './errors.ts';

export const CSRF_HEADER = 'x-csrf-token';
export const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const encoder = new TextEncoder();

function bytesToBase64Url(bytes: ArrayBuffer): string {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Comparação em tempo constante para strings de mesmo tamanho. */
export function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

export function isMutation(method: string): boolean {
  return MUTATION_METHODS.has(method.toUpperCase());
}

function isDevelopmentLoopback(origin: string): boolean {
  if (isProduction()) return false;
  try {
    const url = new URL(origin);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1')
    );
  } catch {
    return false;
  }
}

export function isAllowedOrigin(origin: string): boolean {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  if (getAllowedOrigins().includes(normalized)) return true;
  // Localhost somente em desenvolvimento.
  return isDevelopmentLoopback(normalized);
}

/**
 * Valida a origem de requisições mutáveis autenticadas por cookie.
 * Falha fechada em produção: sem Origin confiável, recusa.
 */
export function assertTrustedOrigin(request: Request): void {
  if (!isMutation(request.method)) return;

  const origin = request.headers.get('origin');
  const fetchSite = request.headers.get('sec-fetch-site');

  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    throw new ForbiddenError('Origem da requisição não autorizada.');
  }

  if (!origin) {
    // Ferramentas de linha de comando não enviam Origin. Em produção isso não é
    // aceitável para rotas autenticadas por cookie; em desenvolvimento é
    // permitido para não quebrar scripts locais.
    if (isProduction()) {
      throw new ForbiddenError('Origem da requisição não informada.');
    }
    return;
  }

  if (!isAllowedOrigin(origin)) {
    throw new ForbiddenError('Origem da requisição não autorizada.');
  }
}

/** Token CSRF determinístico por sessão, impossível de forjar sem o segredo. */
export async function csrfTokenForSession(sessionId: string): Promise<string> {
  if (!sessionId) throw new ForbiddenError('Sessão inválida.');
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(getSigningSecret()),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`csrf:v1:${sessionId}`));
  return bytesToBase64Url(signature);
}

export async function verifyCsrfToken(request: Request, sessionId: string): Promise<boolean> {
  const header = request.headers.get(CSRF_HEADER)?.trim();
  const cookie = readCookieValue(request, CSRF_COOKIE_NAME)?.trim();
  if (!header || !cookie) return false;
  if (!timingSafeEqualStr(header, cookie)) return false;
  const expected = await csrfTokenForSession(sessionId);
  return timingSafeEqualStr(header, expected);
}
