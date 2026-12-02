import { getSupabaseConfig } from '../supabase/rest';
import { JsonStore } from './json-store';
import { SupabaseStore } from '../supabase/store';
import type { DataStore } from './types';

let jsonStore: JsonStore | null = null;
let supabaseStore: SupabaseStore | null = null;

export function getStore(): DataStore {
  if (getSupabaseConfig()) {
    if (!supabaseStore) supabaseStore = new SupabaseStore();
    return supabaseStore;
  }
  if (!jsonStore) jsonStore = new JsonStore();
  return jsonStore;
}

export function storeKind(): 'json' | 'supabase' {
  return getSupabaseConfig() ? 'supabase' : 'json';
}
