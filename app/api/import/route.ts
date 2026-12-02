import { actorFromRequest, handleRoute, json, readJson, requireAuth } from '@/lib/api';
import { getStore } from '@/lib/store';
import { importCommitSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return handleRoute(async () => {
    await requireAuth(request);
    const payload = await readJson(request, importCommitSchema);
    const store = await getStore(request);
    const result = await store.commitImport(payload, actorFromRequest(request));
    return json({ result }, { status: 201 });
  });
}
