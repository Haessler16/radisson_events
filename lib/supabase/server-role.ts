/**
 * Acesso efetivo em Server Components (páginas).
 *
 * Usa o cliente Supabase com as cookies do usuário e consulta
 * `public.get_my_access()`, exatamente como as rotas de API. Sem sessão,
 * conta desativada/banida ou falha, retorna `null` (falha fechada).
 */
import { cookies } from 'next/headers';
import {
  ALL_PERMISSIONS,
  type AppRole,
  type Permission,
} from '../security/permissions.ts';
import { fetchMyAccess, type ResolvedAccess } from './access.ts';
import { getSupabaseEnv, supabaseConfigured } from './env.ts';
import { createClient } from './server.ts';

export type { ResolvedAccess } from './access.ts';

function demoAccess(): ResolvedAccess {
  return Object.freeze({
    userId: 'demo-local',
    role: 'admin' as const,
    permissions: Object.freeze([...ALL_PERMISSIONS]),
    mustChangePassword: false,
  });
}

/** Acesso resolvido para páginas server-side. */
export async function getServerAccess(): Promise<ResolvedAccess | null> {
  // Modo demonstração local (JSON): mesma regra de `getRequestIdentity`.
  if (!supabaseConfigured()) return demoAccess();

  try {
    const cookieStore = await cookies();
    const supabase = createClient(cookieStore);
    const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
    const claims = claimsData?.claims as Record<string, unknown> | undefined;
    const userId = typeof claims?.sub === 'string' ? claims.sub : null;
    if (claimsError || !userId) return null;

    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !sessionData.session) return null;

    const { supabaseUrl, supabaseKey } = getSupabaseEnv();
    return await fetchMyAccess(
      supabaseUrl,
      supabaseKey,
      sessionData.session.access_token,
      userId,
    );
  } catch {
    return null;
  }
}

/** Papel efetivo; mantido para compatibilidade com páginas antigas. */
export async function getServerRole(): Promise<AppRole> {
  const access = await getServerAccess();
  return access?.role ?? 'operator';
}

export function accessHasPermission(
  access: ResolvedAccess | null,
  permission: Permission,
): boolean {
  return Boolean(access && access.permissions.includes(permission));
}
