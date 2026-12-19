/**
 * Pipeline compartilhado das rotas de API.
 *
 * Toda rota passa por: origem confiável (CSRF camada 1) → sessão autenticada →
 * token CSRF vinculado à sessão → rate limit → validação de entrada.
 * Headers do cliente nunca autorizam nada: `x-actor-id` é apenas atribuição
 * operacional, validada no banco de dados.
 */
import { ZodError, type z } from 'zod';
import { getRequestIdentity, type RequestIdentity } from './auth.ts';
import type { Actor } from './domain/types.ts';
import { AppError, ForbiddenError, ValidationError } from './security/errors.ts';
import { assertTrustedOrigin, isMutation, verifyCsrfToken } from './security/csrf.ts';
import { securityLog } from './security/logging.ts';
import {
  assertJsonContentType,
  assertPlainObject,
  parseJsonBody,
  readBodyWithLimit,
  DEFAULT_MAX_BODY_BYTES,
} from './security/request.ts';
import type { RateLimitRule } from './security/rate-limit.ts';
import { enforceRateLimit, rateLimitIdentifier } from './security/rate-limit.ts';
import { hasPermission, permissionsFor, type Permission } from './security/permissions.ts';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type RouteContext = {
  requestId: string;
  identity: RequestIdentity | null;
  actor: Actor;
};

export type RouteOptions = {
  /** `required` exige sessão válida; `optional` permite anônimo. */
  auth?: 'required' | 'optional';
  /** Permissão central exigida além da sessão (403 quando ausente). */
  permission?: Permission;
  rateLimit?: RateLimitRule & { scope?: 'ip' | 'user' };
  /** Somente para rotas que estabelecem a sessão (antes de existir CSRF). */
  skipCsrf?: boolean;
  /**
   * Somente para endpoints de telemetria (ex.: relatórios CSP) que não
   * alteram dados e podem não enviar Origin.
   */
  skipOriginCheck?: boolean;
  /** Rotas necessárias antes da troca obrigatória de senha (sessão/senha). */
  skipPasswordChangeGate?: boolean;
};

export type AuthorizationFailure = { status: 401 | 403; message: string };

/** Permissões efetivas da identidade (lista dinâmica ou fallback estático). */
export function identityPermissions(identity: RequestIdentity | null): Permission[] {
  if (!identity) return [];
  if (Array.isArray(identity.permissions)) return [...identity.permissions];
  return permissionsFor(identity.role);
}

/** Permissão efetiva: usa a lista dinâmica quando resolvida; senão, matriz estática. */
export function identityHasPermission(
  identity: RequestIdentity | null,
  permission: Permission,
): boolean {
  if (!identity) return false;
  if (Array.isArray(identity.permissions)) return identity.permissions.includes(permission);
  return hasPermission(identity.role, permission);
}

/**
 * Separa autenticação (401) de autorização (403). É pura para poder ser
 * testada sem rede; `handleRoute` usa exatamente esta regra.
 *
 * A mensagem de 403 é genérica de propósito: não revela o papel do usuário
 * nem quais permissões existem.
 */
export function authorizationFailure(
  identity: RequestIdentity | null,
  options: Pick<RouteOptions, 'auth' | 'permission'> = {},
): AuthorizationFailure | null {
  const isOptional = (options.auth ?? 'required') === 'optional';

  if (!identity) {
    if (isOptional && !options.permission) return null;

    return {
      status: 401,
      message: 'Sessão expirada ou não autenticada.',
    };
  }

  if (options.permission && !identityHasPermission(identity, options.permission)) {
    return {
      status: 403,
      message: 'Você não tem permissão para executar esta operação.',
    };
  }

  return null;
}

/**
 * Bloqueio de primeiro acesso: enquanto `mustChangePassword` sigue activo,
 * toda ruta normal queda cerrada salvo las excepciones explícitas de sesión,
 * contraseña y finalización. MCP aplica la misma regla al resolver acceso.
 */
export function passwordChangeRequired(
  identity: RequestIdentity | null,
  options: Pick<RouteOptions, 'skipPasswordChangeGate'> = {},
): boolean {
  return Boolean(identity?.mustChangePassword && !options.skipPasswordChangeGate);
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json; charset=utf-8');
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(JSON.stringify(data), { ...init, headers });
}

export async function readJson<S extends z.ZodType>(
  request: Request,
  schema: S,
  options: { maxBytes?: number } = {},
): Promise<z.output<S>> {
  assertJsonContentType(request);
  const text = await readBodyWithLimit(request, options.maxBytes ?? DEFAULT_MAX_BODY_BYTES);
  const body = parseJsonBody(text);
  assertPlainObject(body);
  try {
    return schema.parse(body);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new ValidationError(
        error.issues.slice(0, 20).map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      );
    }
    throw error;
  }
}

/**
 * Atribuição operacional. O header `x-actor-id` é aceito apenas como
 * *sugestão* de funcionário responsável; o store verifica existência, estado
 * ativo e descarta qualquer label enviado pelo cliente. A identidade real vem
 * da sessão (`identity`).
 */
export function resolveActor(request: Request, identity: RequestIdentity | null): Actor {
  const raw = request.headers.get('x-actor-id')?.trim() ?? '';
  const employeeId = UUID_PATTERN.test(raw) ? raw : null;
  return {
    userId: identity?.userId ?? null,
    employeeId,
    label: '',
    requestId: request.headers.get('x-request-id')?.trim() || undefined,
  };
}

async function authorize(request: Request, options: RouteOptions, requestId: string) {
  const identity = await getRequestIdentity(request);
  const failure = authorizationFailure(identity, options);

  // 401 antes de CSRF: sem sessão não há token vinculado para validar.
  if (failure?.status === 401) {
    securityLog('authz.denied', { requestId, reason: 'unauthenticated', path: new URL(request.url).pathname });
    throw new AppError(failure.message, 401);
  }

  if (identity && isMutation(request.method) && !options.skipCsrf) {
    const valid = await verifyCsrfToken(request, identity.sessionId);
    if (!valid) {
      securityLog('csrf.rejected', { requestId, path: new URL(request.url).pathname });
      throw new ForbiddenError('Requisição não autorizada: token CSRF ausente ou inválido.');
    }
  }

  // 403 depois do CSRF: o operador está autenticado, mas não autorizado.
  if (failure?.status === 403) {
    securityLog('authz.denied', { requestId, reason: 'forbidden', path: new URL(request.url).pathname });
    throw new AppError(failure.message, 403);
  }

  // Primeiro acesso/troca obrigatória: bloqueia operação normal até o usuário
  // definir a própria senha. Só rotas explícitas de sessão/senha passam.
  if (passwordChangeRequired(identity, options)) {
    securityLog('authz.denied', {
      requestId,
      reason: 'password_change_required',
      path: new URL(request.url).pathname,
    });
    throw new AppError(
      'Defina uma nova senha antes de continuar.',
      403,
      { code: 'PASSWORD_CHANGE_REQUIRED' },
      true,
    );
  }

  if (options.rateLimit) {
    const { scope = 'user', ...rule } = options.rateLimit;
    const identifier =
      scope === 'ip'
        ? rateLimitIdentifier(request)
        : rateLimitIdentifier(request, identity?.userId ?? identity?.sessionId ?? null);
    await enforceRateLimit(rule, identifier);
  }

  return { identity };
}

export async function handleRoute(
  request: Request,
  options: RouteOptions,
  handler: (context: RouteContext) => Promise<Response>,
): Promise<Response> {
  const requestId = crypto.randomUUID();

  try {
    // Camada 1 de CSRF: qualquer mutação precisa de origem confiável.
    if (!options.skipOriginCheck) assertTrustedOrigin(request);
    const { identity } = await authorize(request, options, requestId);
    const actor: Actor = {
      ...resolveActor(request, identity),
      requestId,
    };
    const response = await handler({ requestId, identity, actor });
    response.headers.set('x-request-id', requestId);
    return response;
  } catch (error) {
    if (error instanceof AppError) {
      if (error.status === 401 || error.status === 403 || error.status === 429) {
        securityLog('request.rejected', {
          requestId,
          status: error.status,
          code: error.name,
        });
      }
      const body: Record<string, unknown> = { error: error.message, requestId };
      if (error.publicDetails && error.details) {
        body.details = error.details;
        if (
          typeof error.details === 'object' &&
          error.details !== null &&
          'code' in error.details &&
          typeof (error.details as { code?: unknown }).code === 'string'
        ) {
          body.code = (error.details as { code: string }).code;
        }
      }
      const headers: Record<string, string> = { 'x-request-id': requestId };
      if (error.status === 429 && error.details && typeof error.details === 'object') {
        const retryAfter = (error.details as { retryAfterSeconds?: number }).retryAfterSeconds;
        if (retryAfter) headers['Retry-After'] = String(retryAfter);
      }
      return json(body, { status: error.status, headers });
    }

    // Erros inesperados: log interno com requestId, resposta genérica.
    console.error('[api] erro inesperado', { requestId, error });
    return json(
      { error: 'Erro interno. Tente novamente ou contate a gestão.', requestId },
      { status: 500, headers: { 'x-request-id': requestId } },
    );
  }
}

export { AppError };
