import { handleRoute, json, readJson } from '@/lib/api';
import { getStore } from '@/lib/store';
import { currentPeriodSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

/**
 * Define o período operacional atual. A seleção é explícita e substitui a
 * anterior; o servidor valida as edições, grava a flag e registra auditoria.
 */
export async function PUT(request: Request) {
  return handleRoute(
    request,
    {
      permission: 'events.manage',
      rateLimit: { bucket: 'events:period', limit: 30, windowSeconds: 60 },
    },
    async ({ actor }) => {
      const payload = await readJson(request, currentPeriodSchema);
      const store = await getStore(request);
      const result = await store.setCurrentPeriod(payload.eventIds, actor);
      return json(result);
    },
  );
}
