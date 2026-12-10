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
    init: RequestInit & { prefer?: string; quiet?: boolean } = {},
  ): Promise<T> {
    const { prefer, quiet, ...rest } = init;
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...rest,
        headers: {
          ...this.headers,
          ...(prefer ? { Prefer: prefer } : {}),
          ...(rest.headers ?? {}),
        },
        cache: 'no-store',
      });
    } catch (error) {
      // Falha de rede/DNS/TLS (ex.: ENOTFOUND, ECONNREFUSED) não é um erro de
      // programação: vira 503 controlado para o cliente e log conciso no server.
      const cause = (error as { cause?: { code?: string } }).cause;
      console.error('[supabase] falha de conexão', {
        path: path.split('?')[0],
        code: cause?.code ?? (error instanceof Error ? error.name : 'unknown'),
        message: error instanceof Error ? error.message : String(error),
      });
      throw new AppError(
        'Não foi possível conectar ao banco de dados. Verifique a conectividade e a URL do Supabase.',
        503,
      );
    }

    let text: string;
    try {
      text = await response.text();
    } catch {
      throw new AppError('Resposta inválida do banco de dados.', 502);
    }

    if (!response.ok) {
      // O detalhe do PostgREST pode conter nomes de políticas/colunas. Ele fica
      // apenas no log interno; a resposta pública é genérica. Consultas
      // opcionais silenciam o log e tratam a ausência da tabela no caller.
      if (!quiet) {
        console.error('[supabase] requisição recusada', {
          status: response.status,
          path: path.split('?')[0],
        });
      }
      const forbidden = response.status === 401 || response.status === 403;
      throw new AppError(
        forbidden
          ? 'Operação não permitida pelos controles de acesso.'
          : 'Falha ao acessar o banco de dados.',
        response.status,
      );
    }
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new AppError('Resposta inválida do banco de dados.', 502);
    }
  }

  select<T>(
    table: string,
    query = 'select=*',
    options: { quiet?: boolean } = {},
  ): Promise<T[]> {
    return this.request<T[]>(`/${table}?${query}`, { quiet: options.quiet });
  }

  insert<T>(table: string, rows: unknown | unknown[], prefer = 'return=representation'): Promise<T[]> {
    return this.request<T[]>(`/${table}`, {
      method: 'POST',
      body: JSON.stringify(rows),
      prefer,
    });
  }

  upsert<T>(table: string, rows: unknown | unknown[]): Promise<T[]> {
    return this.upsertOn<T>(table, rows, ['id']);
  }

  /** Upsert idempotente por uma chave de conflito explícita (ex.: evento + dia). */
  upsertOn<T>(table: string, rows: unknown | unknown[], onConflict: string[]): Promise<T[]> {
    return this.request<T[]>(`/${table}?on_conflict=${onConflict.join(',')}`, {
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
