import { supabaseConfigured } from '../supabase/env';
import { getRequestSession } from '../supabase/request';
import {
  getServiceRoleConfig,
  getSupabasePublishableKey,
  getSupabaseUrl,
} from '../supabase/rest';
import { SupabaseStore } from '../supabase/store';
import { AppError } from './audit';
import { JsonStore } from './json-store';
import type { DataStore } from './types';

let jsonStore: JsonStore | null = null;

export function storeKind(): 'json' | 'supabase' {
  return supabaseConfigured() || getServiceRoleConfig() ? 'supabase' : 'json';
}

export async function getStore(request: Request): Promise<DataStore> {
  if (supabaseConfigured()) {
    // Caminho normal: usa a sessão do usuário, então o RLS é aplicado
    // com o role `authenticated` e auth.uid().
    const session = await getRequestSession(request);
    if (session) {
      const url = getSupabaseUrl();
      const apiKey = getSupabasePublishableKey();
      if (!url || !apiKey) {
        throw new Error('Supabase configurado sem URL ou publishable key.');
      }
      return new SupabaseStore({ url, apiKey, accessToken: session.accessToken });
    }

    // Fallback apenas para o login por PIN (sem sessão Supabase).
    if (process.env.APP_ACCESS_PIN) {
      const serviceRole = getServiceRoleConfig();
      if (serviceRole) return new SupabaseStore(serviceRole);
    }

    throw new AppError('Sessão do Supabase não encontrada.', 401);
  }

  // Modo servidor legado: apenas service role, sem Supabase Auth.
  const serviceRole = getServiceRoleConfig();
  if (serviceRole) return new SupabaseStore(serviceRole);

  if (!jsonStore) jsonStore = new JsonStore();
  return jsonStore;
}
