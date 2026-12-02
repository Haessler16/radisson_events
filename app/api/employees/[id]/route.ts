import { actorFromRequest, handleRoute, json, readJson, requireAuth } from '@/lib/api';
import { getStore } from '@/lib/store';
import { employeeUpdateSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return handleRoute(async () => {
    await requireAuth(request);
    const { id } = await context.params;
    const payload = await readJson(request, employeeUpdateSchema);
    await getStore().updateEmployee(id, payload, actorFromRequest(request));
    return json({ ok: true });
  });
}
