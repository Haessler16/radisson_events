/**
 * Log estruturado de eventos de segurança.
 * Nunca registra corpos de requisição, cookies, tokens, senhas, PINs ou IPs em
 * claro (apenas um hash curto quando necessário correlacionar eventos).
 */
const SENSITIVE_KEY = /(password|senha|pin|token|secret|cookie|authorization|apikey|api_key)/i;

function redact(value: unknown, depth = 0): unknown {
  if (depth > 3) return '[truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redact(item, depth + 1));
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = SENSITIVE_KEY.test(key) ? '[redacted]' : redact(item, depth + 1);
    }
    return result;
  }
  return '[unserializable]';
}

export function securityLog(event: string, data: Record<string, unknown> = {}): void {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    scope: 'security',
    event,
    ...(redact(data) as Record<string, unknown>),
  });
  if (
    event.startsWith('auth.') ||
    event.startsWith('csrf.') ||
    event.startsWith('rate_limit.') ||
    event.startsWith('authz.')
  ) {
    console.warn(line);
  } else {
    console.info(line);
  }
}

/** Hash curto e não reversível de um identificador (IP, e-mail) para logs. */
export async function anonymizeIdentifier(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .slice(0, 8)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}
