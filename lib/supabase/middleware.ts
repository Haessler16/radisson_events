import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getSupabaseEnv } from "./env";

export async function updateSession(request: NextRequest) {
  const { supabaseUrl, supabaseKey } = getSupabaseEnv();

  // Respuesta sin modificar; `setAll` la reemplaza cuando hay que refrescar cookies.
  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabase = createServerClient(supabaseUrl, supabaseKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        // 1. Propaga las cookies al request para los Server Components.
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));

        // 2. Recrea el response con el request actualizado.
        supabaseResponse = NextResponse.next({ request });

        // 3. Escribe las cookies en el navegador.
        cookiesToSet.forEach(({ name, value, options }) =>
          supabaseResponse.cookies.set(name, value, options),
        );

        // 4. Evita que un CDN/proxy cachee un response con Set-Cookie.
        Object.entries(headers).forEach(([key, value]) =>
          supabaseResponse.headers.set(key, value),
        );
      },
    },
  });

  // Verifica/refresca el token. No uses getSession() en el servidor.
  let user = null;
  try {
    const { data } = await supabase.auth.getClaims();
    user = data?.claims ?? null;
  } catch {
    user = null;
  }

  return { supabase, supabaseResponse, user };
}
