import { handleRoute, json } from '@/lib/api';
import { completeOwnPasswordChange } from '@/lib/api/user-admin';

export const dynamic = 'force-dynamic';

/**
 * Finaliza un cambio obligatorio de contraseña que ya fue aplicado en Auth
 * pero cuyo RPC en el banco falló. No recibe userId ni contraseñas: usa
 * exclusivamente la sesión autenticada, el CSRF y la marca server-only de Auth.
 */
export async function POST(request: Request) {
  return handleRoute(
    request,
    {
      auth: 'required',
      skipPasswordChangeGate: true,
      rateLimit: {
        bucket: 'account:password-complete',
        limit: 10,
        windowSeconds: 900,
        strict: true,
      },
    },
    async ({ identity, requestId }) => {
      const result = await completeOwnPasswordChange(identity, requestId);
      return json(result);
    },
  );
}
