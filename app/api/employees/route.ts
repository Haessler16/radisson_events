import { actorFromRequest, handleRoute, json, readJson, requireAuth } from '@/lib/api';
import { getStore } from '@/lib/store';
import { employeeCreateSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return handleRoute(async () => {
    await requireAuth(request);
    const payload = await readJson(request, employeeCreateSchema);
    const employee = await getStore().createEmployee(payload.name, actorFromRequest(request));
    return json({ employee }, { status: 201 });
  });
}
