import { demoModeAllowed, isProduction } from '../security/config.ts';
import { AppError } from '../security/errors.ts';
import { supabaseConfigured } from '../supabase/env.ts';
import { getRequestSession } from '../supabase/request.ts';
import {
  getServiceRoleConfig,
  getSupabasePublishableKey,
  getSupabaseUrl,
} from '../supabase/rest.ts';
import { SupabaseStore } from '../supabase/store.ts';
import { JsonStore } from './json-store.ts';
import type { DataStore } from './types.ts';

let jsonStore: JsonStore | null = null;

export function storeKind(): 'json' | 'supabase' {
  return supabaseConfigured() ? 'supabase' : 'json';
}

/**
 * Seleciona o store.
 *
 * - Supabase: SEMPRE com o access token do usuário autenticado, para que o RLS
 *   seja aplicado com `auth.uid()`.
 * - Nunca existe fallback para service role em requisições de usuário.
 * - JSON local: apenas desenvolvimento/demonstração, nunca em produção.
 */
export async function getStore(request: Request): Promise<DataStore> {
  if (supabaseConfigured()) {
    const session = await getRequestSession(request);
    if (!session) {
      throw new AppError('Sessão do Supabase não encontrada ou expirada.', 401);
    }
    const url = getSupabaseUrl();
    const apiKey = getSupabasePublishableKey();
    if (!url || !apiKey) {
      throw new AppError('Supabase configurado sem URL ou chave publishable.', 503);
    }
    return new SupabaseStore(
      { url, apiKey, accessToken: session.accessToken },
      { permissions: session.permissions },
    );
  }

  if (isProduction()) {
    throw new AppError('Armazenamento compartilhado não configurado.', 503);
  }

  if (!demoModeAllowed()) {
    throw new AppError('Configure o Supabase para usar a aplicação.', 503);
  }

  if (!jsonStore) jsonStore = new JsonStore();
  return jsonStore;
}

/**
 * Store de sistema para tarefas agendadas confiáveis (cron de snapshots).
 *
 * Usa `SUPABASE_SERVICE_ROLE_KEY` quando o Supabase está configurado; a
 * migration 0007 permite a captura de snapshots apenas por esse papel. Nunca
 * use este store para atender requisições comuns de usuário.
 */
export function getSystemStore(): DataStore {
  const serviceRole = getServiceRoleConfig();
  if (serviceRole) return new SupabaseStore(serviceRole); // contexto de sistema: todas as seções

  if (supabaseConfigured()) {
    throw new AppError(
      'SUPABASE_SERVICE_ROLE_KEY não configurada: a captura agendada de snapshots está indisponível.',
      503,
    );
  }

  if (isProduction()) {
    throw new AppError('Armazenamento compartilhado não configurado.', 503);
  }

  if (!jsonStore) jsonStore = new JsonStore();
  return jsonStore;
}
