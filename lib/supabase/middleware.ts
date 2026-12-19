import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getSupabaseEnv } from "./env.ts";

export async function updateSession(request: NextRequest, requestHeaders?: Headers) {
  const { supabaseUrl, supabaseKey } = getSupabaseEnv();

  // Preserva os headers de segurança (nonce/CSP) montados pelo middleware.
  const passThrough = () =>
    NextResponse.next({ request: { headers: requestHeaders ?? request.headers } });

  let supabaseResponse = passThrough();

  const supabase = createServerClient(supabaseUrl, supabaseKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        // 1. Propaga as cookies ao request para os Server Components.
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));

        // 2. Recria a resposta com o request atualizado.
        supabaseResponse = passThrough();

        // 3. Escreve as cookies no navegador.
        cookiesToSet.forEach(({ name, value, options }) =>
          supabaseResponse.cookies.set(name, value, options),
        );

        // 4. Evita cache de respostas com Set-Cookie.
        Object.entries(headers).forEach(([key, value]) =>
          supabaseResponse.headers.set(key, value),
        );
      },
    },
  });

  // Verifica/renova o token. O token só é lido aqui para consultar o acesso
  // efetivo (`get_my_access`) no middleware; nunca vai ao navegador.
  let user = null;
  let accessToken: string | null = null;
  try {
    const { data } = await supabase.auth.getClaims();
    user = data?.claims ?? null;
    if (user) {
      const { data: sessionData } = await supabase.auth.getSession();
      accessToken = sessionData.session?.access_token ?? null;
    }
  } catch {
    user = null;
    accessToken = null;
  }

  return { supabase, supabaseResponse, user, accessToken };
}
