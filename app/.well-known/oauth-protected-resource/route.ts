/**
 * RFC 9728 — Protected Resource Metadata do endpoint MCP.
 * Sem cache; falha fechada (503) se o resource não estiver configurado.
 */
import { buildProtectedResourceMetadata } from '../../../lib/mcp/oauth.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
} as const;

export async function GET(): Promise<Response> {
  const metadata = buildProtectedResourceMetadata();
  if (!metadata) {
    return new Response(
      JSON.stringify({ error: 'Metadados OAuth indisponíveis.' }),
      {
        status: 503,
        headers: { ...HEADERS, 'content-type': 'application/json; charset=utf-8' },
      },
    );
  }
  return new Response(JSON.stringify(metadata), {
    status: 200,
    headers: { ...HEADERS, 'content-type': 'application/json; charset=utf-8' },
  });
}
