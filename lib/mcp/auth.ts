/**
 * Autenticação do endpoint MCP.
 *
 * Regras:
 * - O token vem exclusivamente do header `Authorization: Bearer`, nunca de
 *   `x-user-id`, `x-role` ou qualquer header arbitrário.
 * - O JWT do Supabase é verificado contra o JWKS do projeto (`jose`), com
 *   issuer e audience explícitos.
 * - O papel é lido de `public.user_roles` usando o token do próprio usuário.
 *   Sem linha (ou falha na consulta) = operator, o menor privilégio.
 * - Sem configuração de Supabase Auth, o endpoint falha fechado (503).
 */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { AuthInfo } from '@modelcontextprotocol/server';
import { normalizePrincipal, type Principal } from '../application/access/principal.ts';
import type { PrincipalRole } from '../application/events/authorization.ts';
import { EventReadError } from '../application/events/errors.ts';
import { isAppRole } from '../security/permissions.ts';
import {
  getSupabasePublishableKey,
  getSupabaseUrl,
} from '../supabase/rest.ts';
import {
  getMcpResourceUrl,
  tokenScopesValid,
} from './oauth.ts';

export type McpAuthConfig = {
  issuer: string;
  audience: string;
  /** Resource canônico que tokens OAuth devem ter em `aud`. */
  resource?: string | null;
  jwks: JWTVerifyGetKey;
  resolveRole: (userId: string, token: string) => Promise<PrincipalRole>;
};

export type McpAuthentication =
  | { ok: true; authInfo: AuthInfo }
  | { ok: false; status: 401 | 503 };

const remoteJwks = new Map<string, JWTVerifyGetKey>();

function jwksFor(url: string): JWTVerifyGetKey {
  const cached = remoteJwks.get(url);
  if (cached) return cached;
  const created = createRemoteJWKSet(new URL(url));
  remoteJwks.set(url, created);
  return created;
}

/**
 * Consulta o próprio papel com o token do usuário. Qualquer falha ou ausência
 * de linha rebaixa para operator — nunca eleva privilégio.
 */
async function resolveRoleFromUserRoles(
  supabaseUrl: string,
  publishableKey: string,
  userId: string,
  token: string,
): Promise<PrincipalRole> {
  try {
    const response = await fetch(
      `${supabaseUrl}/rest/v1/user_roles?select=role&user_id=eq.${encodeURIComponent(userId)}&limit=1`,
      {
        headers: {
          apikey: publishableKey,
          Authorization: `Bearer ${token}`,
        },
        cache: 'no-store',
      },
    );
    if (!response.ok) return 'operator';
    const rows = (await response.json()) as Array<{ role?: unknown }>;
    const role = rows[0]?.role;
    return isAppRole(role) ? role : 'operator';
  } catch {
    return 'operator';
  }
}

/** Configuração de produção; `null` quando o Supabase Auth não está configurado. */
export function getMcpAuthConfig(): McpAuthConfig | null {
  const url = getSupabaseUrl();
  const publishableKey = getSupabasePublishableKey();
  if (!url || !publishableKey) return null;
  return {
    issuer: `${url}/auth/v1`,
    audience: 'authenticated',
    resource: getMcpResourceUrl(),
    jwks: jwksFor(`${url}/auth/v1/.well-known/jwks.json`),
    resolveRole: (userId, token) =>
      resolveRoleFromUserRoles(url, publishableKey, userId, token),
  };
}

function bearerTokenFrom(request: Request): string | null {
  const header = request.headers.get('authorization');
  if (!header) return null;
  const match = /^Bearer[ \t]+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/**
 * Valida o bearer token e devolve `AuthInfo` para o handler MCP. O handler do
 * SDK não valida tokens sozinho: esta é a única porta de entrada.
 */
export async function authenticateMcpRequest(
  request: Request,
  config: McpAuthConfig | null = getMcpAuthConfig(),
): Promise<McpAuthentication> {
  if (!config) return { ok: false, status: 503 };

  const token = bearerTokenFrom(request);
  if (!token) return { ok: false, status: 401 };

  try {
    const { payload } = await jwtVerify(token, config.jwks, {
      issuer: config.issuer,
      audience: config.audience,
      clockTolerance: 5,
    });

    const userId = typeof payload.sub === 'string' ? payload.sub : '';
    if (!userId || typeof payload.exp !== 'number') {
      return { ok: false, status: 401 };
    }

    // Tokens OAuth (emitidos pelo OAuth Server) têm `client_id`. Eles só são
    // aceitos com audience ligada ao resource canônico do MCP; tokens de
    // sessão comuns (sem client_id) seguem o fluxo legado.
    const oauthClientId =
      typeof payload.client_id === 'string' && payload.client_id.length > 0
        ? payload.client_id
        : null;
    if (oauthClientId) {
      if (!config.resource) return { ok: false, status: 401 };
      const audiences = Array.isArray(payload.aud)
        ? payload.aud.filter((value): value is string => typeof value === 'string')
        : typeof payload.aud === 'string'
          ? [payload.aud]
          : [];
      if (!audiences.includes(config.resource)) {
        return { ok: false, status: 401 };
      }
      if (!tokenScopesValid(payload.scope)) {
        return { ok: false, status: 401 };
      }
    }

    const role = await config.resolveRole(userId, token);
    return {
      ok: true,
      authInfo: {
        token,
        clientId: userId,
        scopes: [role],
        expiresAt: payload.exp,
        extra: {
          userId,
          role,
          ...(oauthClientId ? { oauthClientId } : {}),
        },
      },
    };
  } catch {
    // Token inválido/expirado, JWKS indisponível ou claims inesperadas:
    // a resposta é sempre a mesma para não revelar a causa.
    return { ok: false, status: 401 };
  }
}

/** Converte o `AuthInfo` validado em `Principal` da camada de aplicação. */
export function principalFromAuthInfo(authInfo?: AuthInfo): Principal {
  const principal = normalizePrincipal({
    userId: authInfo?.extra?.userId,
    role: authInfo?.extra?.role,
  });
  if (!principal) {
    throw new EventReadError('AUTH_EXPIRED');
  }
  return principal;
}

/** Token já validado que o repositório usa para consultar como o usuário. */
export function tokenFromAuthInfo(authInfo?: AuthInfo): string {
  if (!authInfo || typeof authInfo.token !== 'string' || authInfo.token.length === 0) {
    throw new EventReadError('AUTH_EXPIRED');
  }
  return authInfo.token;
}
