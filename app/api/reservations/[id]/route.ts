import { handleRoute, json, readJson } from '@/lib/api';
import { getStore } from '@/lib/store';
import { updateReservationSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return handleRoute(
    request,
    { auth: 'required', permission: 'reservations.manage', rateLimit: { bucket: 'reservations:update', limit: 120, windowSeconds: 60 } },
    async ({ actor }) => {
      const { id } = await context.params;
      if (!/^[0-9a-f-]{36}$/i.test(id)) {
        return json({ error: 'Identificador inválido.' }, { status: 400 });
      }
      const payload = await readJson(request, updateReservationSchema);
      const store = await getStore(request);
      const reservation = await store.updateReservation(id, payload, actor);
      return json({ reservation });
    },
  );
}
