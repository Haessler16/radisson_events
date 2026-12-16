import { handleRoute, json } from '@/lib/api';
import { getSystemStore } from '@/lib/store';

export const dynamic = 'force-dynamic';

/**
 * Captura idempotente dos indicadores do dia para cada edição operacional.
 * O cálculo roda no servidor a partir das reservas/pagamentos reais; nenhum
 * número é enviado pelo navegador. Pode ser chamado por um agendador
 * autenticado (cron) ou manualmente pela operação.
 */
export async function POST(request: Request) {
  return handleRoute(
    request,
    {
      auth: 'required',
      permission: 'analytics.view',
      rateLimit: { bucket: 'analytics:snapshot', limit: 6, windowSeconds: 3600 },
    },
    async ({ actor }) => {
      // A escrita usa o papel de sistema: a tabela é somente-leitura para o
      // cliente autenticado, e o cálculo continua sendo feito no servidor.
      const store = getSystemStore();
      const result = await store.captureSnapshots(actor);
      return json({ result });
    },
  );
}
