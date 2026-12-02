import { ZodError, z, type ZodTypeAny } from 'zod';
import { AppError } from './store/audit';
import { isAuthenticated } from './auth';
import type { Actor } from './domain/types';

export function json(data: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...(init.headers ?? {}),
    },
  });
}

export async function requireAuth(request: Request): Promise<void> {
  if (!(await isAuthenticated(request))) {
    throw new AppError('Sessão expirada ou não autenticada.', 401);
  }
}

export function actorFromRequest(request: Request): Actor {
  const employeeId = request.headers.get('x-actor-id')?.trim() || null;
  const rawLabel = request.headers.get('x-actor-label')?.trim() || '';
  let label = rawLabel;
  try {
    label = decodeURIComponent(rawLabel);
  } catch {
    label = rawLabel;
  }
  return { employeeId, label: label || 'Operação compartilhada' };
}

export async function readJson<S extends ZodTypeAny>(
  request: Request,
  schema: S,
): Promise<z.output<S>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new AppError('Corpo da requisição inválido: envie JSON.', 400);
  }
  try {
    return schema.parse(body);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new AppError('Dados inválidos. Revise os campos destacados.', 422, {
        issues: error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }
    throw error;
  }
}

export async function handleRoute(handler: () => Promise<Response>): Promise<Response> {
  try {
    return await handler();
  } catch (error) {
    if (error instanceof AppError) {
      return json({ error: error.message, details: error.details ?? null }, { status: error.status });
    }
    console.error('[api] erro inesperado', error);
    const message =
      process.env.NODE_ENV === 'production'
        ? 'Erro interno. Tente novamente ou contate a gestão.'
        : error instanceof Error
          ? error.message
          : 'Erro interno.';
    return json({ error: message }, { status: 500 });
  }
}

export function isHttps(request: Request): boolean {
  if (request.headers.get('x-forwarded-proto') === 'https') return true;
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}
