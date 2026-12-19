import { handleRoute, json } from '@/lib/api';
import { getStore } from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; paymentId: string }> },
) {
  return handleRoute(
    request,
    { auth: 'required', permission: 'reservations.manage', rateLimit: { bucket: 'payments:delete', limit: 30, windowSeconds: 60 } },
    async ({ actor }) => {
      const { id, paymentId } = await context.params;
      if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f-]{36}$/i.test(paymentId)) {
        return json({ error: 'Identificador inválido.' }, { status: 400 });
      }
      const store = await getStore(request);
      await store.deletePayment(id, paymentId, actor);
      return json({ ok: true });
    },
  );
}
