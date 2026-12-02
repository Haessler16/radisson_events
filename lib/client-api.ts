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

export type ApiActor = { employeeId: string | null; label: string };

export async function apiFetch<T>(
  url: string,
  init: RequestInit = {},
  actor?: ApiActor,
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (actor?.employeeId) headers.set('x-actor-id', actor.employeeId);
  if (actor?.label) headers.set('x-actor-label', encodeURIComponent(actor.label));

  const response = await fetch(url, { ...init, headers });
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
