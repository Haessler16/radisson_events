import { handleRoute, json, readJson } from '@/lib/api';
import {
  authRequired,
  clearCsrfCookie,
  clearSessionCookie,
  createSessionToken,
  csrfCookie,
  csrfTokenForSession,
  isAuthenticated,
  requestIsHttps,
  sessionCookie,
  verifyPin,
} from '@/lib/auth';
import { pinAuthEnabled } from '@/lib/security/config';
import { permissionsFor } from '@/lib/security/permissions';
import { storeKind } from '@/lib/store';
import { supabaseConfigured } from '@/lib/supabase/env';
import { createClient as createSupabaseServerClient } from '@/lib/supabase/server';
import { pinSchema } from '@/lib/validation';
import { cookies } from 'next/headers';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handleRoute(
    request,
    { auth: 'optional', rateLimit: { bucket: 'session:read', limit: 300, windowSeconds: 60, scope: 'ip' } },
    async ({ identity }) => {
      const headers = new Headers();
      if (identity) {
        // Token CSRF vinculado à sessão (double submit). Não é credencial:
        // sozinho não autentica nada.
        headers.append(
          'Set-Cookie',
          csrfCookie(await csrfTokenForSession(identity.sessionId), requestIsHttps(request)),
        );
      }
      return json(
        {
          required: authRequired(),
          authenticated: identity ? true : await isAuthenticated(request),
          store: storeKind(),
          demoMode: storeKind() === 'json',
          method: supabaseConfigured() ? 'supabase' : pinAuthEnabled() ? 'pin' : 'open',
          // Papel e permissões lidos no servidor. A interface apenas oculta
          // ações; a autorização real acontece em cada rota e no RLS.
          role: identity?.role ?? null,
          permissions: identity ? permissionsFor(identity.role) : [],
        },
        { headers },
      );
    },
  );
}

export async function POST(request: Request) {
  return handleRoute(
    request,
    {
      auth: 'optional',
      // Falha fechada: se o contador distribuído cair em produção, o login para.
      rateLimit: { bucket: 'auth:pin', limit: 5, windowSeconds: 600, scope: 'ip', strict: true },
      skipCsrf: true,
    },
    async () => {
      if (!pinAuthEnabled()) {
        return json(
          { error: 'Login por PIN não está habilitado neste ambiente.' },
          { status: 404 },
        );
      }
      const { pin } = await readJson(request, pinSchema);
      if (!(await verifyPin(pin))) {
        return json({ error: 'PIN incorreto.' }, { status: 401 });
      }
      const token = await createSessionToken();
      const secure = requestIsHttps(request);
      const headers = new Headers();
      headers.append('Set-Cookie', sessionCookie(token, secure));
      headers.append('Set-Cookie', csrfCookie(await csrfTokenForSession(token), secure));
      return json({ ok: true }, { headers });
    },
  );
}

export async function DELETE(request: Request) {
  return handleRoute(
    request,
    {
      auth: 'optional',
      rateLimit: { bucket: 'session:logout', limit: 30, windowSeconds: 60, scope: 'ip' },
      // Sair não altera dados de negócio; exigir CSRF aqui só travaria o usuário
      // com cookie CSRF expirado.
      skipCsrf: true,
    },
    async () => {
      if (supabaseConfigured()) {
        const cookieStore = await cookies();
        const supabase = createSupabaseServerClient(cookieStore);
        try {
          const {
            data: { user },
          } = await supabase.auth.getUser();
          if (user) {
            await supabase.from('audit_logs').insert({
              entity_type: 'session',
              entity_id: user.id,
              action: 'logout',
              actor_user_id: user.id,
              actor_label: 'Sessão Supabase',
              before_state: null,
              after_state: null,
              metadata: {},
            });
          }
        } catch {
          // Auditoria não pode impedir o encerramento da sessão.
        }
        await supabase.auth.signOut();
      }
      const headers = new Headers();
      headers.append('Set-Cookie', clearSessionCookie());
      headers.append('Set-Cookie', clearCsrfCookie());
      return json({ ok: true }, { headers });
    },
  );
}
