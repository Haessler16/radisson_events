import { handleRoute, json } from '@/lib/api';
import { AppError } from '@/lib/security/errors';
import { timingSafeEqualStr } from '@/lib/security/csrf';
import { getSystemStore } from '@/lib/store';

export const dynamic = 'force-dynamic';

/**
 * Captura diária server-side dos snapshots de métricas.
 *
 * Autenticação por segredo compartilhado (`CRON_SECRET`) enviado no header
 * `Authorization: Bearer <segredo>`. Não usa sessão de usuário e não aceita
 * números do cliente: o servidor recalcula tudo a partir das reservas,
 * pagamentos e valores legados.
 */
async function run(request: Request) {
  return handleRoute(
    request,
    {
      auth: 'optional',
      // Não há navegador/sessão: a origem e o CSRF são substituídos pelo
      // segredo do agendador.
      skipCsrf: true,
      skipOriginCheck: true,
      rateLimit: { bucket: 'analytics:snapshot:cron', limit: 12, windowSeconds: 3600, scope: 'ip' },
    },
    async ({ requestId }) => {
      const expected = process.env.CRON_SECRET?.trim();
      if (!expected) {
        throw new AppError('CRON_SECRET não configurado para captura agendada.', 503);
      }
      const header = request.headers.get('authorization') ?? '';
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      if (!token || !timingSafeEqualStr(token, expected)) {
        throw new AppError('Credencial do agendador inválida.', 401);
      }

      const store = getSystemStore();
      const result = await store.captureSnapshots({
        userId: null,
        employeeId: null,
        label: 'Agendador de snapshots',
        requestId,
      });
      return json({ result });
    },
  );
}

// Vercel Cron chama GET; o POST fica disponível para agendadores externos.
export async function GET(request: Request) {
  return run(request);
}

export async function POST(request: Request) {
  return run(request);
}
