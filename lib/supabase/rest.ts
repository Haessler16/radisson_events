import { AppError } from '../store/audit';

export type SupabaseConfig = {
  url: string;
  serviceRoleKey: string;
};

export function getSupabaseConfig(): SupabaseConfig | null {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) return null;
  return { url: url.replace(/\/$/, ''), serviceRoleKey };
}

export class SupabaseRest {
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;

  constructor(config: SupabaseConfig) {
    this.baseUrl = `${config.url}/rest/v1`;
    this.headers = {
      apikey: config.serviceRoleKey,
      Authorization: `Bearer ${config.serviceRoleKey}`,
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
      let detail = text;
      try {
        const parsed = JSON.parse(text) as { message?: string; details?: string; hint?: string };
        detail = [parsed.message, parsed.details, parsed.hint].filter(Boolean).join(' — ') || text;
      } catch {
        // mantém texto bruto
      }
      throw new AppError(`Supabase: ${detail || response.statusText}`, response.status, detail);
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
}

export function eq(value: string): string {
  return `eq.${encodeURIComponent(value)}`;
}
