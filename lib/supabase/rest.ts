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

  private async requestWithMeta<T>(
    path: string,
    init: RequestInit & { prefer?: string; quiet?: boolean } = {},
  ): Promise<{ data: T; contentRange: string | null }> {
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
      // PostgREST devolve o erro original em JSON. Guardamos apenas código e
      // mensagem em `details` não públicos para que o store possa mapear erros
      // de domínio (ex.: capacidade) sem expor detalhes internos ao cliente.
      let postgresDetails: unknown;
      try {
        const parsed = JSON.parse(text) as { code?: unknown; message?: unknown };
        if (parsed && typeof parsed === 'object') {
          postgresDetails = {
            postgresCode: typeof parsed.code === 'string' ? parsed.code : null,
            postgresMessage: typeof parsed.message === 'string' ? parsed.message : null,
          };
        }
      } catch {
        postgresDetails = undefined;
      }
      const forbidden = response.status === 401 || response.status === 403;
      throw new AppError(
        forbidden
          ? 'Operação não permitida pelos controles de acesso.'
          : 'Falha ao acessar o banco de dados.',
        response.status,
        postgresDetails,
      );
    }
    const contentRange = response.headers.get('content-range');
    if (!text) return { data: undefined as T, contentRange };
    try {
      return { data: JSON.parse(text) as T, contentRange };
    } catch {
      throw new AppError('Resposta inválida do banco de dados.', 502);
    }
  }

  private async request<T>(
    path: string,
    init: RequestInit & { prefer?: string; quiet?: boolean } = {},
  ): Promise<T> {
    return (await this.requestWithMeta<T>(path, init)).data;
  }

  select<T>(
    table: string,
    query = 'select=*',
    options: { quiet?: boolean; range?: { from: number; to: number } } = {},
  ): Promise<T[]> {
    const headers = options.range
      ? {
          Range: `${options.range.from}-${options.range.to}`,
          'Range-Unit': 'items',
        }
      : undefined;
    return this.request<T[]>(`/${table}?${query}`, { quiet: options.quiet, headers });
  }

  /**
   * Consulta paginada com contagem exata. O `Content-Range` revela o total
   * mesmo quando `db-max-rows` do PostgREST limita as linhas devolvidas; sem
   * isso, métricas poderiam ser calculadas sobre um conjunto truncado.
   */
  async selectRange<T>(
    table: string,
    query: string,
    options: { range: { from: number; to: number }; quiet?: boolean },
  ): Promise<{ rows: T[]; total: number | null }> {
    const result = await this.requestWithMeta<T[]>(`/${table}?${query}`, {
      quiet: options.quiet,
      prefer: 'count=exact',
      headers: {
        Range: `${options.range.from}-${options.range.to}`,
        'Range-Unit': 'items',
      },
    });
    return {
      rows: result.data ?? [],
      total: parseContentRangeTotal(result.contentRange),
    };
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

export function parseContentRangeTotal(value: string | null): number | null {
  if (!value) return null;
  const slash = value.lastIndexOf('/');
  if (slash < 0) return null;
  const raw = value.slice(slash + 1).trim();
  if (raw === '' || raw === '*') return null;
  const total = Number(raw);
  return Number.isInteger(total) && total >= 0 ? total : null;
}

export function eq(value: string): string {
  return `eq.${encodeURIComponent(value)}`;
}
