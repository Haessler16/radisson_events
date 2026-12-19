import { createServerClient, parseCookieHeader } from "@supabase/ssr";
import type { AppRole, Permission } from '../security/permissions.ts';
import { fetchMyAccess } from "./access.ts";
import { getSupabaseEnv, supabaseConfigured } from "./env.ts";

export type RequestRole = AppRole;

export type RequestSession = {
  accessToken: string;
  userId: string;
  claims: Record<string, unknown>;
  /** Papel efetivo calculado no banco (`get_my_access`). */
  role: RequestRole;
  /** Permissões dinâmicas efetivas do papel (matriz configurável). */
  permissions: readonly Permission[];
  /** Primeiro acesso com senha temporária: troca obrigatória antes de operar. */
  mustChangePassword: boolean;
};

/**
 * Cria um cliente Supabase a partir das cookies da request e valida a sessão
 * com getClaims(). Devolve o access token para que o store faça chamadas REST
 * como o usuário autenticado (RLS aplicado).
 *
 * O papel/permissões vêm de `public.get_my_access()` com o token do usuário.
 * Conta desativada, banida, sem sessão ou qualquer falha retorna `null` (falha
 * fechada).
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
    const access = await fetchMyAccess(
      supabaseUrl,
      supabaseKey,
      sessionData.session.access_token,
      userId,
    );
    if (!access) return null;

    return {
      accessToken: sessionData.session.access_token,
      userId,
      claims: claimsData.claims as Record<string, unknown>,
      role: access.role,
      permissions: access.permissions,
      mustChangePassword: access.mustChangePassword,
    };
  } catch {
    return null;
  }
}
