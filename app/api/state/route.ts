import { handleRoute, json, requireAuth } from '@/lib/api';
import { getStore } from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handleRoute(async () => {
    await requireAuth(request);
    const store = await getStore(request);
    const snapshot = await store.snapshot();
    return json({ ...snapshot, store: store.kind });
  });
}
