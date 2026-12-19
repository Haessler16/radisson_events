/**
 * Metadados OAuth para o endpoint MCP (Resource Server).
 *
 * O resource canônico vem de `MCP_RESOURCE_URL`. Em produção exige HTTPS;
 * em desenvolvimento aceita HTTP local. Sem configuração, as rotas falham
 * fechadas e tokens OAuth (com `client_id`) são rejeitados.
 */
import { getSupabaseUrl } from '../supabase/rest.ts';

export const MCP_OAUTH_SCOPES = [
  'openid',
  'profile',
  'email',
  'offline_access',
] as const;

const ALLOWED_SCOPES: ReadonlySet<string> = new Set(MCP_OAUTH_SCOPES);

export function getMcpResourceUrl(): string | null {
  const raw = (process.env.MCP_RESOURCE_URL ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const production = process.env.NODE_ENV === 'production';
    if (url.protocol !== 'https:' && !(!production && url.protocol === 'http:')) {
      return null;
    }
    // Deve apontar para o endpoint MCP canônico, incluindo `/api/mcp`.
    const pathname = url.pathname.replace(/\/$/, '');
    if (pathname !== '/api/mcp') return null;
    if (url.username || url.password || url.search || url.hash) return null;
    return `${url.origin}${pathname}`;
  } catch {
    return null;
  }
}

export function getMcpAuthorizationServer(): string | null {
  const supabaseUrl = getSupabaseUrl();
  if (!supabaseUrl) return null;
  try {
    const parsed = new URL(supabaseUrl);
    const production = process.env.NODE_ENV === 'production';
    if (parsed.protocol !== 'https:' && !(!production && parsed.protocol === 'http:')) {
      return null;
    }
    return `${parsed.origin}/auth/v1`;
  } catch {
    return null;
  }
}

export type ProtectedResourceMetadata = {
  resource: string;
  authorization_servers: string[];
  scopes_supported: string[];
  bearer_methods_supported: string[];
};

export function buildProtectedResourceMetadata(): ProtectedResourceMetadata | null {
  const resource = getMcpResourceUrl();
  const authorizationServer = getMcpAuthorizationServer();
  if (!resource || !authorizationServer) return null;
  return {
    resource,
    authorization_servers: [authorizationServer],
    scopes_supported: [...MCP_OAUTH_SCOPES],
    bearer_methods_supported: ['header'],
  };
}

export function protectedResourceMetadataUrl(): string | null {
  const resource = getMcpResourceUrl();
  if (!resource) return null;
  return new URL('/.well-known/oauth-protected-resource', resource).toString();
}

/** `WWW-Authenticate` para 401; inclui resource_metadata quando configurado. */
export function wwwAuthenticateHeader(): string {
  const metadataUrl = protectedResourceMetadataUrl();
  if (!metadataUrl) return 'Bearer realm="mcp"';
  return `Bearer realm="mcp", resource_metadata="${metadataUrl}"`;
}

export function isAllowedOAuthScope(scope: string): boolean {
  return ALLOWED_SCOPES.has(scope);
}

export function tokenScopesValid(scopeClaim: unknown): boolean {
  if (typeof scopeClaim !== 'string') return false;
  const scopes = scopeClaim.split(/\s+/).filter(Boolean);
  if (scopes.length === 0) return false;
  return scopes.every((scope) => isAllowedOAuthScope(scope));
}
