export class ApiError extends Error {
  status: number;
  details: unknown;
  /** Código de domínio retornado pela API (ex.: TABLE_HAS_ASSIGNMENTS). */
  code: string | null;

  constructor(message: string, status: number, details?: unknown, code?: string | null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
    this.code = code ?? null;
  }
}

export type ApiActor = {
  employeeId: string | null;
  /** Apenas exibição: o servidor ignora este valor e resolve o nome no banco. */
  label?: string;
};

const CSRF_COOKIE = 'radisson_csrf';

function readClientCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  for (const part of document.cookie.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) {
      try {
        return decodeURIComponent(rest.join('='));
      } catch {
        return rest.join('=');
      }
    }
  }
  return null;
}

export function hasClientCsrfCookie(): boolean {
  return readClientCookie(CSRF_COOKIE) !== null;
}

/**
 * Reemite o cookie CSRF da sessão atual via GET /api/session. Usado por telas
 * fora do AppProvider (ex.: /alterar-senha) antes de mutações.
 */
export async function refreshCsrfCookie(): Promise<void> {
  if (typeof document === 'undefined') return;
  await apiFetch('/api/session', { method: 'GET' });
}

export async function apiFetch<T>(
  url: string,
  init: RequestInit = {},
  actor?: ApiActor,
): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  // Atribuição operacional (validada no servidor). O label NUNCA é enviado:
  // ele é resolvido a partir do cadastro de funcionários no backend.
  if (actor?.employeeId) headers.set('x-actor-id', actor.employeeId);

  if (method !== 'GET' && method !== 'HEAD') {
    const token = readClientCookie(CSRF_COOKIE);
    if (token) headers.set('x-csrf-token', token);
  }

  const response = await fetch(url, {
    ...init,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { error: text };
    }
  }
  if (!response.ok) {
    const body = payload as { error?: string; details?: unknown; code?: unknown } | null;
    throw new ApiError(
      body?.error || `Falha na operação (${response.status}).`,
      response.status,
      body?.details,
      typeof body?.code === 'string' ? body.code : null,
    );
  }
  return payload as T;
}
