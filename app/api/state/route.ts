import { handleRoute, json } from '@/lib/api';
import { getStore } from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handleRoute(
    request,
    { auth: 'required', rateLimit: { bucket: 'state:read', limit: 600, windowSeconds: 60 } },
    async () => {
      const store = await getStore(request);
      const snapshot = await store.snapshot();
      return json({ ...snapshot, store: store.kind });
    },
  );
}
