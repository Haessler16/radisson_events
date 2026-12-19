import { handleRoute, json, readJson } from '@/lib/api';
import { createUserAccount, listUsers } from '@/lib/api/user-admin';
import { userCreateSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handleRoute(
    request,
    {
      auth: 'required',
      permission: 'users.manage',
      rateLimit: { bucket: 'users:list', limit: 120, windowSeconds: 60 },
    },
    async ({ identity }) => {
      const users = await listUsers(identity);
      return json({ users });
    },
  );
}

export async function POST(request: Request) {
  return handleRoute(
    request,
    {
      auth: 'required',
      permission: 'users.manage',
      rateLimit: { bucket: 'users:create', limit: 30, windowSeconds: 60 },
    },
    async ({ identity, requestId }) => {
      const payload = await readJson(request, userCreateSchema);
      const result = await createUserAccount(identity, payload, requestId);
      return json(result, { status: 201 });
    },
  );
}
