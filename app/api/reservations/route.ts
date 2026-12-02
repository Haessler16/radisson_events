import { actorFromRequest, handleRoute, json, readJson, requireAuth } from '@/lib/api';
import { getStore } from '@/lib/store';
import { createReservationSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return handleRoute(async () => {
    await requireAuth(request);
    const payload = await readJson(request, createReservationSchema);
    const store = await getStore(request);
    const reservation = await store.createReservation(payload, actorFromRequest(request));
    return json({ reservation }, { status: 201 });
  });
}
