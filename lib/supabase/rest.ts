import { AppError } from '../store/audit.ts';

export type SupabaseConfig = {
  url: string;
  apiKey: string;
  accessToken?: string;
};

export function getSupabaseUrl(): string | null {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  return url ? url.replace(/\/$/, '') : null;
}

export function getSupabasePublishableKey(): string | null {
  return process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || null;
}

export function getServiceRoleConfig(): SupabaseConfig | null {
  const url = getSupabaseUrl();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) return null;
  return { url, apiKey: serviceRoleKey, accessToken: serviceRoleKey };
}

/** @deprecated Use getServiceRoleConfig() para chamadas de sistema. */
export function getSupabaseConfig(): SupabaseConfig | null {
  return getServiceRoleConfig();
}

export class SupabaseRest {
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;

  constructor(config: SupabaseConfig) {
    this.baseUrl = `${config.url}/rest/v1`;
    this.headers = {
      apikey: config.apiKey,
      Authorization: `Bearer ${config.accessToken ?? config.apiKey}`,
      'Content-Type': 'application/json',
    };
  }

  private async request<T>(
    path: string,
    init: RequestInit & { prefer?: string } = {},
  ): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        ...this.headers,
        ...(init.prefer ? { Prefer: init.prefer } : {}),
        ...(init.headers ?? {}),
      },
      cache: 'no-store',
    });
    const text = await response.text();
    if (!response.ok) {
      // O detalhe do PostgREST pode conter nomes de políticas/colunas. Ele fica
      // apenas no log interno; a resposta pública é genérica.
      console.error('[supabase] requisição recusada', { status: response.status });
      const forbidden = response.status === 401 || response.status === 403;
      throw new AppError(
        forbidden
          ? 'Operação não permitida pelos controles de acesso.'
          : 'Falha ao acessar o banco de dados.',
        response.status,
      );
    }
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  select<T>(table: string, query = 'select=*'): Promise<T[]> {
    return this.request<T[]>(`/${table}?${query}`);
  }

  insert<T>(table: string, rows: unknown | unknown[], prefer = 'return=representation'): Promise<T[]> {
    return this.request<T[]>(`/${table}`, {
      method: 'POST',
      body: JSON.stringify(rows),
      prefer,
    });
  }

  upsert<T>(table: string, rows: unknown | unknown[]): Promise<T[]> {
    return this.request<T[]>(`/${table}?on_conflict=id`, {
      method: 'POST',
      body: JSON.stringify(rows),
      prefer: 'return=representation,resolution=merge-duplicates',
    });
  }

  update<T>(table: string, filter: string, patch: unknown): Promise<T[]> {
    return this.request<T[]>(`/${table}?${filter}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
      prefer: 'return=representation',
    });
  }

  delete<T = void>(table: string, filter: string): Promise<T> {
    return this.request<T>(`/${table}?${filter}`, { method: 'DELETE' });
  }

  rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    return this.request<T>(`/rpc/${fn}`, {
      method: 'POST',
      body: JSON.stringify(args),
    });
  }
}

export function eq(value: string): string {
  return `eq.${encodeURIComponent(value)}`;
}
