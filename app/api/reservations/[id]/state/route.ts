import { actorFromRequest, handleRoute, json, readJson, requireAuth } from '@/lib/api';
import { getStore } from '@/lib/store';
import { reservationStateSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return handleRoute(async () => {
    await requireAuth(request);
    const { id } = await context.params;
    const payload = await readJson(request, reservationStateSchema);
    const store = await getStore(request);
    const reservation = await store.setReservationState(
      id,
      payload,
      actorFromRequest(request),
    );
    return json({ reservation });
  });
}
