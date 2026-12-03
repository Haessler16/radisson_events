import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { getSupabaseEnv } from "./env.ts";

export const createClient = (cookieStore: Awaited<ReturnType<typeof cookies>>) => {
  const { supabaseUrl, supabaseKey } = getSupabaseEnv();

  return createServerClient(supabaseUrl, supabaseKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options),
          );
        } catch {
          // `setAll` fue llamado desde un Server Component, donde no se pueden
          // escribir cookies. Es seguro ignorarlo si el middleware refresca la
          // sesión en cada request.
        }
      },
    },
  });
};
