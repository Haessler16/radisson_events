/**
 * Autenticação.
 *
 * Fonte de verdade: Supabase Auth (cookies gerenciados por @supabase/ssr).
 * O acesso por PIN existe apenas para desenvolvimento/demonstração, é
 * desabilitado em produção (`pinAuthEnabled()`), assina com
 * APP_SESSION_SECRET obrigatório e nunca dá acesso a operações privilegiadas.
 *
 * Nenhum segredo tem fallback previsível: sem configuração válida o mecanismo
 * falha fechado.
 */
import {
  CSRF_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  demoModeAllowed,
  getSigningSecret,
  isProduction,
  pinAuthEnabled,
} from './security/config.ts';
import { readCookieValue, serializeCookie } from './security/cookies.ts';
import { securityLog } from './security/logging.ts';
import { permissionsFor, type AppRole, type Permission } from './security/permissions.ts';
import { supabaseConfigured } from './supabase/env.ts';
import { getRequestSession } from './supabase/request.ts';

const COOKIE_NAME = 'radisson_session';
const encoder = new TextEncoder();

export type RequestIdentity = {
  method: 'supabase' | 'pin' | 'demo';
  userId: string | null;
  /** Valor estável por sessão, usado para vincular o token CSRF. */
  sessionId: string;
  /**
   * Papel de autorização. Supabase lê `user_roles` (sem linha = operator).
   * PIN/demonstração existem apenas fora de produção e são tratados como admin
   * para preservar o uso local; em produção o PIN é desabilitado.
   */
  role: AppRole;
  /**
   * Permissões efetivas resolvidas no servidor (matriz dinâmica). Opcional
   * apenas para compatibilidade de testes antigos; quando ausente, a
   * autorização usa a matriz estática do papel.
   */
  permissions?: readonly Permission[];
  /** Troca obrigatória de senha pendente (primeiro acesso). */
  mustChangePassword?: boolean;
  /** Token do usuário Supabase (nunca exposto ao navegador). */
  accessToken?: string | null;
};

function bytesToHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

async function hmac(value: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  return bytesToHex(signature);
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return bytesToHex(digest);
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

export function authRequired(): boolean {
  if (isProduction()) return true; // falha fechada: produção sempre exige sessão
  return supabaseConfigured() || pinAuthEnabled() || !demoModeAllowed();
}

async function hasSupabaseSession(request: Request): Promise<boolean> {
  if (!supabaseConfigured()) return false;
  try {
    return Boolean(await getRequestSession(request));
  } catch {
    return false;
  }
}

/** Valida o PIN em tempo constante. Desabilitado fora do modo de demonstração. */
export async function verifyPin(pin: string): Promise<boolean> {
  if (!pinAuthEnabled()) return false;
  const expected = process.env.APP_ACCESS_PIN;
  if (!expected) return false;
  const [givenHash, expectedHash] = await Promise.all([sha256(pin), sha256(expected)]);
  return constantTimeEqual(givenHash, expectedHash);
}

export async function createSessionToken(): Promise<string> {
  if (!pinAuthEnabled()) {
    throw new Error('Sessão por PIN desabilitada.');
  }
  const expiresAt = Date.now() + SESSION_TTL_SECONDS * 1000;
  const payload = `${expiresAt}.${crypto.randomUUID()}`;
  const signature = await hmac(payload, getSigningSecret());
  return `${payload}.${signature}`;
}

export async function verifySessionToken(token: string | undefined | null): Promise<boolean> {
  // Em produção o PIN não existe, portanto nenhum token de PIN é aceito.
  if (!pinAuthEnabled()) return false;
  if (!token) return false;

  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [expiresAtRaw, nonce, signature] = parts;
  if (!/^\d{10,16}$/.test(expiresAtRaw) || nonce.length < 8) return false;

  const expiresAt = Number(expiresAtRaw);
  const now = Date.now();
  if (!Number.isFinite(expiresAt) || expiresAt < now) return false;
  // Um token não pode ter vida útil maior que a configurada.
  if (expiresAt > now + SESSION_TTL_SECONDS * 1000 + 60_000) return false;

  let expected: string;
  try {
    expected = await hmac(`${expiresAtRaw}.${nonce}`, getSigningSecret());
  } catch {
    return false;
  }
  return constantTimeEqual(signature, expected);
}

export const readCookie = readCookieValue;

/**
 * Identidade da requisição. Retorna null quando não há sessão válida.
 * Nunca usa headers controlados pelo cliente (x-actor-*) como identidade.
 */
export async function getRequestIdentity(request: Request): Promise<RequestIdentity | null> {
  if (supabaseConfigured()) {
    try {
      const session = await getRequestSession(request);
      if (session?.userId) {
        return {
          method: 'supabase',
          userId: session.userId,
          sessionId: session.userId,
          role: session.role,
          permissions: session.permissions,
          mustChangePassword: session.mustChangePassword,
          accessToken: session.accessToken,
        };
      }
    } catch {
      // segue para o modo de demonstração (fora de produção)
    }
  }

  if (pinAuthEnabled()) {
    const token = readCookieValue(request, COOKIE_NAME);
    if (token && (await verifySessionToken(token))) {
      return {
        method: 'pin',
        userId: null,
        sessionId: token,
        role: 'admin',
        permissions: permissionsFor('admin'),
        mustChangePassword: false,
        accessToken: null,
      };
    }
  }

  // Demonstração local (nunca em produção): sessão fixa por processo, somente
  // para que o pipeline de CSRF/rate limiting continue ativo nos testes manuais.
  if (demoModeAllowed()) {
    return {
      method: 'demo',
      userId: null,
      sessionId: 'demo-local',
      role: 'admin',
      permissions: permissionsFor('admin'),
      mustChangePassword: false,
      accessToken: null,
    };
  }

  return null;
}

export async function isAuthenticated(request: Request): Promise<boolean> {
  const identity = await getRequestIdentity(request);
  if (identity) return true;
  // Modo demonstração local: sem autenticação apenas fora de produção.
  if (demoModeAllowed()) return !authRequired();
  return false;
}

export function requestIsHttps(request: Request): boolean {
  if (isProduction()) return true;
  if (request.headers.get('x-forwarded-proto') === 'https') return true;
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function sessionCookie(token: string, secure = true): string {
  return serializeCookie({
    name: COOKIE_NAME,
    value: token,
    maxAgeSeconds: SESSION_TTL_SECONDS,
    httpOnly: true,
    secure,
    sameSite: 'Strict',
    path: '/',
  });
}

export function clearSessionCookie(): string {
  return serializeCookie({
    name: COOKIE_NAME,
    value: '',
    maxAgeSeconds: 0,
    httpOnly: true,
    secure: isProduction(),
    sameSite: 'Strict',
    path: '/',
  });
}

/** Opções do cookie CSRF legível pelo cliente (double submit). */
export function csrfCookieOptions(secure = isProduction()) {
  return {
    httpOnly: false,
    secure,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  };
}

/** Cookie CSRF legível pelo cliente (double submit) — não é credencial. */
export function csrfCookie(token: string, secure = true): string {
  return serializeCookie({
    name: CSRF_COOKIE_NAME,
    value: token,
    maxAgeSeconds: SESSION_TTL_SECONDS,
    httpOnly: false,
    secure,
    sameSite: 'Lax',
    path: '/',
  });
}

export function clearCsrfCookie(): string {
  return serializeCookie({
    name: CSRF_COOKIE_NAME,
    value: '',
    maxAgeSeconds: 0,
    httpOnly: false,
    secure: isProduction(),
    sameSite: 'Lax',
    path: '/',
  });
}

export function logAuthFailure(reason: string, requestId?: string): void {
  securityLog('auth.failure', { reason, requestId });
}

export { csrfTokenForSession } from './security/csrf.ts';
export { COOKIE_NAME, CSRF_COOKIE_NAME, SESSION_TTL_SECONDS };
