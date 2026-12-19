import { handleRoute, identityPermissions, json } from '@/lib/api';
import { getStore } from '@/lib/store';
import { filterSnapshotByPermissions } from '@/lib/store/snapshot-access';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handleRoute(
    request,
    { auth: 'required', rateLimit: { bucket: 'state:read', limit: 600, windowSeconds: 60 } },
    async ({ identity }) => {
      const store = await getStore(request);
      const snapshot = await store.snapshot();
      // Defesa em profundidade: seções sem permissão nunca vão para o cliente.
      const filtered = filterSnapshotByPermissions(snapshot, identityPermissions(identity));
      return json({ ...filtered, store: store.kind });
    },
  );
}
