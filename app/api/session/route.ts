import { handleRoute, isHttps, json, readJson } from '@/lib/api';
import {
  authRequired,
  clearSessionCookie,
  createSessionToken,
  isAuthenticated,
  sessionCookie,
  verifyPin,
} from '@/lib/auth';
import { storeKind } from '@/lib/store';
import { pinSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handleRoute(async () => {
    return json({
      required: authRequired(),
      authenticated: await isAuthenticated(request),
      store: storeKind(),
      demoMode: storeKind() === 'json',
    });
  });
}

export async function POST(request: Request) {
  return handleRoute(async () => {
    const { pin } = await readJson(request, pinSchema);
    if (!(await verifyPin(pin))) {
      return json({ error: 'PIN incorreto.' }, { status: 401 });
    }
    const token = await createSessionToken();
    return json(
      { ok: true },
      { headers: { 'Set-Cookie': sessionCookie(token, isHttps(request)) } },
    );
  });
}

export async function DELETE() {
  return handleRoute(async () => {
    return json(
      { ok: true },
      { headers: { 'Set-Cookie': clearSessionCookie() } },
    );
  });
}
