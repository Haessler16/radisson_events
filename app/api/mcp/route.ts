/**
 * Endpoint MCP (Model Context Protocol) — somente leitura.
 *
 * O handler do SDK não valida Host, Origin nem tokens. A ordem aqui é:
 *   1. Host permitido (proteção contra DNS rebinding);
 *   2. Origin permitido (quando presente; clientes não-browser não enviam);
 *   3. Bearer token Supabase verificado por JWKS;
 *   4. handler MCP com `authInfo` validado.
 *
 * Sem allowlist configurada em produção, o endpoint recusa todas as
 * requisições (fechado por padrão). Não há fallback para JSON nem uso de
 * service role.
 */
import {
  createMcpHandler,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
} from '@modelcontextprotocol/server';
import { getAllowedOrigins, isProduction } from '../../../lib/security/config';
import { enforceRateLimit, rateLimitIdentifier } from '../../../lib/security/rate-limit';
import { RateLimitError } from '../../../lib/security/errors';
import { authenticateMcpRequest } from '../../../lib/mcp/auth';
import { createEventMcpServer } from '../../../lib/mcp/server';
import { wwwAuthenticateHeader } from '../../../lib/mcp/oauth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const mcpHandler = createMcpHandler(
  (ctx) => createEventMcpServer({ authInfo: ctx.authInfo }),
  { maxRequestBodySize: 64 * 1024 },
);

const MCP_RATE_LIMIT = { bucket: 'mcp_read', limit: 120, windowSeconds: 60 } as const;

function hostnamesFromAllowedOrigins(): string[] {
  const hostnames = new Set<string>();
  for (const origin of getAllowedOrigins()) {
    try {
      hostnames.add(new URL(origin).hostname);
    } catch {
      // Origem inválida já é descartada por getAllowedOrigins.
    }
  }
  return [...hostnames];
}

function allowedHostnames(): string[] {
  const hostnames = hostnamesFromAllowedOrigins();
  // Localhost só é aceito fora de produção.
  if (!isProduction()) {
    for (const hostname of localhostAllowedHostnames()) hostnames.push(hostname);
  }
  return [...new Set(hostnames)];
}

function allowedOriginHostnames(): string[] {
  const hostnames = hostnamesFromAllowedOrigins();
  if (!isProduction()) {
    for (const hostname of localhostAllowedOrigins()) hostnames.push(hostname);
  }
  return [...new Set(hostnames)];
}

function jsonError(status: number, message: string): Response {
  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    vary: 'authorization',
  };
  if (status === 401) headers['www-authenticate'] = wwwAuthenticateHeader();
  return new Response(JSON.stringify({ error: message }), { status, headers });
}

function harden(response: Response): Response {
  response.headers.set('cache-control', 'no-store');
  response.headers.set('x-content-type-options', 'nosniff');
  response.headers.append('vary', 'authorization');
  return response;
}

async function handleMcpRequest(request: Request): Promise<Response> {
  const rejected =
    hostHeaderValidationResponse(request, allowedHostnames()) ??
    originValidationResponse(request, allowedOriginHostnames());
  if (rejected) return harden(rejected);

  if (request.method === 'POST') {
    const contentType = request.headers.get('content-type') ?? '';
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
      return jsonError(415, 'Content-Type deve ser application/json.');
    }
  }

  const authentication = await authenticateMcpRequest(request);
  if (!authentication.ok) {
    return authentication.status === 503
      ? jsonError(503, 'MCP indisponível.')
      : jsonError(401, 'Autenticação necessária.');
  }

  try {
    await enforceRateLimit(
      MCP_RATE_LIMIT,
      rateLimitIdentifier(request, authentication.authInfo.clientId),
    );
  } catch (error) {
    if (error instanceof RateLimitError) {
      return jsonError(429, 'Muitas requisições. Aguarde alguns instantes.');
    }
    return jsonError(503, 'Serviço temporariamente indisponível.');
  }

  const response = await mcpHandler.fetch(request, {
    authInfo: authentication.authInfo,
  });
  return harden(response);
}

export async function POST(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}

export async function GET(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}
