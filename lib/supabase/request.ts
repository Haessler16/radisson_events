import { createServerClient, parseCookieHeader } from "@supabase/ssr";
import { isAppRole, type AppRole } from '../security/permissions.ts';
import { getSupabaseEnv, supabaseConfigured } from "./env.ts";

export type RequestRole = AppRole;

export type RequestSession = {
  accessToken: string;
  userId: string;
  claims: Record<string, unknown>;
  /** Papel lido de `public.user_roles`; sem registro = operator. */
  role: RequestRole;
};

/**
 * Consulta o próprio papel com o token do usuário. RLS permite ler apenas a
 * linha do próprio `auth.uid()`. Qualquer falha falha fechado como operator.
 */
async function fetchRequestRole(
  supabaseUrl: string,
  supabaseKey: string,
  accessToken: string,
  userId: string,
): Promise<RequestRole> {
  try {
    const base = supabaseUrl.replace(/\/$/, '');
    const response = await fetch(
      `${base}/rest/v1/user_roles?select=role&user_id=eq.${encodeURIComponent(userId)}&limit=1`,
      {
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${accessToken}`,
        },
        cache: 'no-store',
      },
    );
    if (!response.ok) return 'operator';
    const rows = (await response.json()) as Array<{ role?: unknown }>;
    const role = rows[0]?.role;
    return isAppRole(role) ? role : 'operator';
  } catch {
    return 'operator';
  }
}

/**
 * Cria um cliente Supabase a partir das cookies da request e valida a sessão
 * com getClaims(). Devolve o access token para que o store faça chamadas REST
 * como o usuário autenticado (RLS aplicado).
 */
export async function getRequestSession(request: Request): Promise<RequestSession | null> {
  if (!supabaseConfigured()) return null;

  try {
    const { supabaseUrl, supabaseKey } = getSupabaseEnv();
    const supabase = createServerClient(supabaseUrl, supabaseKey, {
      cookies: {
        getAll() {
          return parseCookieHeader(request.headers.get("cookie") ?? "");
        },
        setAll() {
          // O middleware é quem persiste as cookies renovadas.
        },
      },
    });

    const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
    if (claimsError || !claimsData?.claims) return null;

    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !sessionData.session) return null;

    const userId = sessionData.session.user.id;
    return {
      accessToken: sessionData.session.access_token,
      userId,
      claims: claimsData.claims as Record<string, unknown>,
      role: await fetchRequestRole(supabaseUrl, supabaseKey, sessionData.session.access_token, userId),
    };
  } catch {
    return null;
  }
}
