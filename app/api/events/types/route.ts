import { handleRoute, json, readJson } from '@/lib/api';
import { getStore } from '@/lib/store';
import { eventTypeCreateSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

/** Cria um tipo reutilizável. O slug é gerado no servidor. */
export async function POST(request: Request) {
  return handleRoute(
    request,
    { permission: 'events.manage', rateLimit: { bucket: 'events:types:create', limit: 30, windowSeconds: 60 } },
    async ({ actor }) => {
      const payload = await readJson(request, eventTypeCreateSchema);
      const store = await getStore(request);
      const eventType = await store.createEventType(payload, actor);
      return json({ eventType }, { status: 201 });
    },
  );
}
