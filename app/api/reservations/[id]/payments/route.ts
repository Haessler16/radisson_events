import { actorFromRequest, handleRoute, json, readJson, requireAuth } from '@/lib/api';
import { getStore } from '@/lib/store';
import { paymentSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return handleRoute(async () => {
    await requireAuth(request);
    const { id } = await context.params;
    const payload = await readJson(request, paymentSchema);
    const store = await getStore(request);
    const payment = await store.addPayment(id, payload, actorFromRequest(request));
    return json({ payment }, { status: 201 });
  });
}


