export class ApiError extends Error {
  status: number;
  details: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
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
    const body = payload as { error?: string; details?: unknown } | null;
    throw new ApiError(
      body?.error || `Falha na operação (${response.status}).`,
      response.status,
      body?.details,
    );
  }
  return payload as T;
}
