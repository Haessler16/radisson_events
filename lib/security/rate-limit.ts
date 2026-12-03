/**
 * Rate limiting distribuído.
 *
 * Em produção a contagem vive no Postgres (função atômica
 * `consume_rate_limit`, migration 0003), o que funciona entre instâncias
 * serverless. O Map em memória existe apenas como conveniência local.
 *
 * Endpoints de autenticação usam `strict` e falham fechados: se o contador
 * distribuído estiver indisponível em produção, a requisição é recusada em vez
 * de permitir tentativas ilimitadas.
 */
import { getSupabasePublishableKey, getSupabaseUrl, SupabaseRest } from '../supabase/rest.ts';
import { isProduction } from './config.ts';
import { AppError, RateLimitError } from './errors.ts';
import { securityLog } from './logging.ts';
import { clientIp, hashKey } from './request.ts';

export type RateLimitRule = {
  bucket: string;
  limit: number;
  windowSeconds: number;
  /** true = falha fechada se o backend distribuído não estiver disponível. */
  strict?: boolean;
};

export type RateLimitOutcome = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

type MemoryBucket = { windowStart: number; hits: number };

const globalKey = '__radisson_rate_limit__';
type GlobalWithLimit = typeof globalThis & { [globalKey]?: Map<string, MemoryBucket> };
const memory: Map<string, MemoryBucket> = ((globalThis as GlobalWithLimit)[globalKey] ??= new Map());

function consumeInMemory(key: string, rule: RateLimitRule): RateLimitOutcome {
  const now = Date.now();
  const windowMs = rule.windowSeconds * 1000;
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const current = memory.get(key);

  if (!current || current.windowStart !== windowStart) {
    memory.set(key, { windowStart, hits: 1 });
    // Limpeza oportunista para não crescer indefinidamente.
    if (memory.size > 5000) {
      for (const [entryKey, entry] of memory) {
        if (entry.windowStart !== windowStart) memory.delete(entryKey);
      }
    }
    return {
      allowed: rule.limit >= 1,
      remaining: Math.max(rule.limit - 1, 0),
      retryAfterSeconds: Math.ceil((windowStart + windowMs - now) / 1000),
    };
  }

  current.hits += 1;
  return {
    allowed: current.hits <= rule.limit,
    remaining: Math.max(rule.limit - current.hits, 0),
    retryAfterSeconds: Math.ceil((windowStart + windowMs - now) / 1000),
  };
}

async function consumeInDatabase(
  keyHash: string,
  rule: RateLimitRule,
): Promise<RateLimitOutcome | null> {
  const url = getSupabaseUrl();
  const apiKey = getSupabasePublishableKey();
  if (!url || !apiKey) return null;

  try {
    const rest = new SupabaseRest({ url, apiKey, accessToken: apiKey });
    const result = await rest.rpc<{
      allowed?: boolean;
      remaining?: number;
      reset_at?: string;
    }>('consume_rate_limit', {
      p_bucket: rule.bucket,
      p_key_hash: keyHash,
      p_limit: rule.limit,
      p_window_seconds: rule.windowSeconds,
    });

    const resetAt = result.reset_at ? Date.parse(result.reset_at) : Number.NaN;
    const retryAfterSeconds = Number.isFinite(resetAt)
      ? Math.max(Math.ceil((resetAt - Date.now()) / 1000), 1)
      : rule.windowSeconds;

    return {
      allowed: result.allowed === true,
      remaining: typeof result.remaining === 'number' ? result.remaining : 0,
      retryAfterSeconds,
    };
  } catch {
    return null;
  }
}

export async function consumeRateLimit(
  rule: RateLimitRule,
  identifier: string,
): Promise<RateLimitOutcome> {
  const keyHash = await hashKey(rule.bucket, identifier);
  const distributed = await consumeInDatabase(keyHash, rule);

  if (distributed) return distributed;

  if (isProduction() && rule.strict) {
    securityLog('rate_limit.backend_unavailable', { bucket: rule.bucket });
    throw new AppError('Serviço temporariamente indisponível. Tente novamente em instantes.', 503);
  }

  if (isProduction()) {
    securityLog('rate_limit.degraded', { bucket: rule.bucket });
  }

  return consumeInMemory(`${rule.bucket}:${keyHash}`, rule);
}

/** Aplica a regra e lança 429 quando o limite foi excedido. */
export async function enforceRateLimit(
  rule: RateLimitRule,
  identifier: string,
): Promise<RateLimitOutcome> {
  const outcome = await consumeRateLimit(rule, identifier);
  if (!outcome.allowed) {
    securityLog('rate_limit.blocked', { bucket: rule.bucket });
    throw new RateLimitError(
      'Muitas tentativas. Aguarde alguns instantes e tente novamente.',
      outcome.retryAfterSeconds,
    );
  }
  return outcome;
}

export function rateLimitIdentifier(request: Request, userId?: string | null): string {
  if (userId) return `user:${userId}`;
  return `ip:${clientIp(request)}`;
}
