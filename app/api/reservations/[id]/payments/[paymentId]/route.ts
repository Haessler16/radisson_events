import { actorFromRequest, handleRoute, json, requireAuth } from '@/lib/api';
import { getStore } from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; paymentId: string }> },
) {
  return handleRoute(async () => {
    await requireAuth(request);
    const { id, paymentId } = await context.params;
    const store = await getStore(request);
    await store.deletePayment(id, paymentId, actorFromRequest(request));
    return json({ ok: true });
  });
}
