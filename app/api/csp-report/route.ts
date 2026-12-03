import { handleRoute } from '@/lib/api';
import { securityLog } from '@/lib/security/logging';
import { CSP_REPORT_MAX_BODY_BYTES, readBodyWithLimit } from '@/lib/security/request';

export const dynamic = 'force-dynamic';

function shortString(value: unknown, max = 200): string | undefined {
  return typeof value === 'string' ? value.slice(0, max) : undefined;
}

/**
 * Recebe relatórios de violação de CSP. Endpoint de telemetria: não altera
 * dados, tem limite de corpo e rate limit por IP, e nunca registra o payload
 * completo (que pode conter URLs com dados).
 */
export async function POST(request: Request) {
  return handleRoute(
    request,
    {
      auth: 'optional',
      skipCsrf: true,
      skipOriginCheck: true,
      rateLimit: { bucket: 'csp:report', limit: 60, windowSeconds: 60, scope: 'ip' },
    },
    async ({ requestId }) => {
      try {
        const text = await readBodyWithLimit(request, CSP_REPORT_MAX_BODY_BYTES);
        const payload = JSON.parse(text) as Record<string, unknown>;
        const report = (payload['csp-report'] ?? payload) as Record<string, unknown>;
        securityLog('csp.violation', {
          requestId,
          documentUri: shortString(report['document-uri']),
          blockedUri: shortString(report['blocked-uri']),
          violatedDirective: shortString(report['violated-directive'] ?? report['effective-directive']),
        });
      } catch {
        // Relatório malformado é descartado silenciosamente.
      }
      return new Response(null, { status: 204 });
    },
  );
}
