import { createServerClient, parseCookieHeader } from "@supabase/ssr";
import { getSupabaseEnv, supabaseConfigured } from "./env.ts";

export type RequestSession = {
  accessToken: string;
  userId: string;
  claims: Record<string, unknown>;
};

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

    return {
      accessToken: sessionData.session.access_token,
      userId: sessionData.session.user.id,
      claims: claimsData.claims as Record<string, unknown>,
    };
  } catch {
    return null;
  }
}
