import { handleRoute, json, readJson } from '@/lib/api';
import { getStore } from '@/lib/store';
import { paymentSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return handleRoute(
    request,
    { auth: 'required', permission: 'reservations.manage', rateLimit: { bucket: 'payments:create', limit: 60, windowSeconds: 60 } },
    async ({ actor }) => {
      const { id } = await context.params;
      if (!/^[0-9a-f-]{36}$/i.test(id)) {
        return json({ error: 'Identificador inválido.' }, { status: 400 });
      }
      const payload = await readJson(request, paymentSchema);
      const store = await getStore(request);
      const payment = await store.addPayment(id, payload, actor);
      return json({ payment }, { status: 201 });
    },
  );
}
