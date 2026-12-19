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
import { getAuthUser, hasPasswordChangePendingMarker } from './admin.ts';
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

async function resolveServerAccess(): Promise<ResolvedAccess | null> {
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

/** Acesso resolvido para páginas server-side. */
export async function getServerAccess(): Promise<ResolvedAccess | null> {
  // Modo demonstração local (JSON): mesma regra de `getRequestIdentity`.
  if (!supabaseConfigured()) return demoAccess();
  return resolveServerAccess();
}

/**
 * Contexto da página `/alterar-senha`: además del acceso, detecta si Auth ya
 * actualizó la contraseña y quedó pendiente el cierre en `user_roles`. Solo
 * expone un booleano; la marca real vive en `app_metadata` server-only.
 */
export async function getServerPasswordChangeContext(): Promise<{
  access: ResolvedAccess;
  recoveryPending: boolean;
} | null> {
  if (!supabaseConfigured()) {
    return { access: demoAccess(), recoveryPending: false };
  }
  const access = await resolveServerAccess();
  if (!access) return null;
  if (!access.mustChangePassword) return { access, recoveryPending: false };

  let recoveryPending = false;
  try {
    const authUser = await getAuthUser(access.userId);
    recoveryPending = hasPasswordChangePendingMarker(authUser);
  } catch {
    // Si la Admin API no está disponible no se ofrece recuperación; el flujo
    // normal falla cerrado y no se concede ningún acceso.
    recoveryPending = false;
  }
  return { access, recoveryPending };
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
