import { handleRoute, json, readJson } from '@/lib/api';
import { getStore } from '@/lib/store';
import { createReservationSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return handleRoute(
    request,
    { auth: 'required', permission: 'reservations.manage', rateLimit: { bucket: 'reservations:create', limit: 60, windowSeconds: 60 } },
    async ({ actor }) => {
      const payload = await readJson(request, createReservationSchema);
      const store = await getStore(request);
      const reservation = await store.createReservation(payload, actor);
      return json({ reservation }, { status: 201 });
    },
  );
}
