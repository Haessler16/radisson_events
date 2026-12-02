import { actorFromRequest, handleRoute, json, readJson, requireAuth } from '@/lib/api';
import { getStore } from '@/lib/store';
import { infoBlocksSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function PUT(request: Request) {
  return handleRoute(async () => {
    await requireAuth(request);
    const payload = await readJson(request, infoBlocksSchema);
    const store = await getStore(request);
    const blocks = await store.saveInfoBlocks(payload.blocks, actorFromRequest(request));
    return json({ blocks });
  });
}
