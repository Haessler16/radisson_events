import { handleRoute, json, readJson } from '@/lib/api';
import { changeOwnPassword } from '@/lib/api/user-admin';
import { userPasswordChangeSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

/**
 * Troca da própria senha. Acessível antes de qualquer outra operação quando
 * `mustChangePassword` está ativo (gate desligado apenas aqui).
 */
export async function POST(request: Request) {
  return handleRoute(
    request,
    {
      auth: 'required',
      skipPasswordChangeGate: true,
      rateLimit: {
        bucket: 'account:password',
        limit: 10,
        windowSeconds: 900,
        strict: true,
      },
    },
    async ({ identity, requestId }) => {
      const payload = await readJson(request, userPasswordChangeSchema);
      await changeOwnPassword(identity, payload, requestId);
      return json({ ok: true });
    },
  );
}
