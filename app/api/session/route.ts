import { cookies } from 'next/headers';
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
import { supabaseConfigured } from '@/lib/supabase/env';
import { createClient as createSupabaseServerClient } from '@/lib/supabase/server';
import { pinSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handleRoute(async () => {
    return json({
      required: authRequired(),
      authenticated: await isAuthenticated(request),
      store: storeKind(),
      demoMode: storeKind() === 'json',
      method: supabaseConfigured()
        ? 'supabase'
        : process.env.APP_ACCESS_PIN
          ? 'pin'
          : 'open',
    });
  });
}

export async function POST(request: Request) {
  return handleRoute(async () => {
    if (!process.env.APP_ACCESS_PIN) {
      return json({ error: 'Login por PIN não está habilitado.' }, { status: 400 });
    }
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
    if (supabaseConfigured()) {
      const cookieStore = await cookies();
      const supabase = createSupabaseServerClient(cookieStore);
      await supabase.auth.signOut();
    }
    return json(
      { ok: true },
      { headers: { 'Set-Cookie': clearSessionCookie() } },
    );
  });
}
