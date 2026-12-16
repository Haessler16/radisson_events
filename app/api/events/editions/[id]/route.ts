import { handleRoute, json, readJson } from '@/lib/api';
import { getStore } from '@/lib/store';
import { eventEditionUpdateSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return handleRoute(
    request,
    {
      permission: 'events.manage',
      rateLimit: { bucket: 'events:editions:update', limit: 60, windowSeconds: 60 },
    },
    async ({ actor }) => {
      const { id } = await context.params;
      if (!UUID_PATTERN.test(id)) {
        return json({ error: 'Identificador inválido.' }, { status: 400 });
      }
      const payload = await readJson(request, eventEditionUpdateSchema);
      const store = await getStore(request);
      const event = await store.updateEventEdition(id, payload, actor);
      return json({ event });
    },
  );
}
