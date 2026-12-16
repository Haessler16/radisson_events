import { handleRoute, json, readJson } from '@/lib/api';
import { getStore } from '@/lib/store';
import { eventTypeUpdateSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return handleRoute(
    request,
    { permission: 'events.manage', rateLimit: { bucket: 'events:types:update', limit: 60, windowSeconds: 60 } },
    async ({ actor }) => {
      const { id } = await context.params;
      if (!UUID_PATTERN.test(id)) {
        return json({ error: 'Identificador inválido.' }, { status: 400 });
      }
      const payload = await readJson(request, eventTypeUpdateSchema);
      const store = await getStore(request);
      const eventType = await store.updateEventType(id, payload, actor);
      return json({ eventType });
    },
  );
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return handleRoute(
    request,
    { permission: 'events.manage', rateLimit: { bucket: 'events:types:delete', limit: 20, windowSeconds: 60 } },
    async ({ actor }) => {
      const { id } = await context.params;
      if (!UUID_PATTERN.test(id)) {
        return json({ error: 'Identificador inválido.' }, { status: 400 });
      }
      const store = await getStore(request);
      await store.deleteEventType(id, actor);
      return json({ ok: true });
    },
  );
}
