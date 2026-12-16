/**
 * Papel do usuário em Server Components (páginas).
 *
 * Usa o cliente Supabase com as cookies do usuário (RLS select-own em
 * `user_roles`), exatamente como a resolução das rotas de API. Sem sessão ou
 * com falha na consulta, falha fechado como `operator` — o menor privilégio.
 */
import { cookies } from 'next/headers';
import { isAppRole, type AppRole } from '../security/permissions.ts';
import { supabaseConfigured } from './env.ts';
import { createClient } from './server.ts';

export async function getServerRole(): Promise<AppRole> {
  // Modo demonstração local (JSON): mesma regra de `getRequestIdentity`.
  if (!supabaseConfigured()) return 'admin';

  try {
    const cookieStore = await cookies();
    const supabase = createClient(cookieStore);
    const { data, error } = await supabase.auth.getClaims();
    const claims = data?.claims as Record<string, unknown> | undefined;
    const userId = typeof claims?.sub === 'string' ? claims.sub : null;
    if (error || !userId) return 'operator';

    const { data: rows, error: roleError } = await supabase
      .from('user_roles')
      .select('role')
      .eq('user_id', userId)
      .limit(1);
    if (roleError) return 'operator';

    const role = (rows as Array<{ role?: unknown }> | null)?.[0]?.role;
    return isAppRole(role) ? role : 'operator';
  } catch {
    return 'operator';
  }
}
