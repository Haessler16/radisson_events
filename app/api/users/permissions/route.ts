import { handleRoute, json, readJson } from '@/lib/api';
import {
  getRolePermissionsMatrix,
  saveRolePermissions,
} from '@/lib/api/user-admin';
import { rolePermissionsSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

/** Matriz de permissões por papel — exclusiva do owner. */
export async function GET(request: Request) {
  return handleRoute(
    request,
    {
      auth: 'required',
      permission: 'users.manage_owner',
      rateLimit: { bucket: 'users:permissions:read', limit: 120, windowSeconds: 60 },
    },
    async ({ identity }) => {
      const permissions = await getRolePermissionsMatrix(identity);
      return json({ permissions });
    },
  );
}

export async function PUT(request: Request) {
  return handleRoute(
    request,
    {
      auth: 'required',
      permission: 'users.manage_owner',
      rateLimit: { bucket: 'users:permissions:update', limit: 30, windowSeconds: 60 },
    },
    async ({ identity, requestId }) => {
      const payload = await readJson(request, rolePermissionsSchema);
      const permissions = await saveRolePermissions(
        identity,
        payload.role,
        payload.permissions,
        requestId,
      );
      return json({ permissions });
    },
  );
}
