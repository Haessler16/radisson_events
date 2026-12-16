import { handleRoute, json, readJson } from '@/lib/api';
import { getStore } from '@/lib/store';
import { eventEditionCreateSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

/** Cria uma edição concreta para um tipo já existente. */
export async function POST(request: Request) {
  return handleRoute(
    request,
    {
      permission: 'events.manage',
      rateLimit: { bucket: 'events:editions:create', limit: 30, windowSeconds: 60 },
    },
    async ({ actor }) => {
      const payload = await readJson(request, eventEditionCreateSchema);
      const store = await getStore(request);
      const event = await store.createEventEdition(payload, actor);
      return json({ event }, { status: 201 });
    },
  );
}
