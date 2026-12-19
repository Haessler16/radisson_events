import { handleRoute, json, readJson } from '@/lib/api';
import { getStore } from '@/lib/store';
import { infoBlocksSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function PUT(request: Request) {
  return handleRoute(
    request,
    { auth: 'required', permission: 'information.manage', rateLimit: { bucket: 'info:update', limit: 30, windowSeconds: 60 } },
    async ({ actor }) => {
      const payload = await readJson(request, infoBlocksSchema);
      const store = await getStore(request);
      const blocks = await store.saveInfoBlocks(payload.blocks, actor);
      return json({ blocks });
    },
  );
}
