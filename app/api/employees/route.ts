import { handleRoute, json, readJson } from '@/lib/api';
import { getStore } from '@/lib/store';
import { employeeCreateSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  return handleRoute(
    request,
    { auth: 'required', permission: 'employees.manage', rateLimit: { bucket: 'employees:create', limit: 30, windowSeconds: 60 } },
    async ({ actor }) => {
      const payload = await readJson(request, employeeCreateSchema);
      const store = await getStore(request);
      const employee = await store.createEmployee(payload.name, actor);
      return json({ employee }, { status: 201 });
    },
  );
}
