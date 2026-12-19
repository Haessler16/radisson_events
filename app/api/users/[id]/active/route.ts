import { handleRoute, json, readJson } from '@/lib/api';
import { updateUserActive } from '@/lib/api/user-admin';
import { userActiveUpdateSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return handleRoute(
    request,
    {
      auth: 'required',
      permission: 'users.manage',
      rateLimit: { bucket: 'users:active', limit: 60, windowSeconds: 60 },
    },
    async ({ identity, requestId }) => {
      const { id } = await context.params;
      if (!UUID_PATTERN.test(id)) {
        return json({ error: 'Identificador inválido.' }, { status: 400 });
      }
      const payload = await readJson(request, userActiveUpdateSchema);
      const result = await updateUserActive(
        identity,
        id,
        payload.active,
        requestId,
      );
      return json({ ok: true, result });
    },
  );
}
