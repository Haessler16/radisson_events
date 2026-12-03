/**
 * Configuração de segurança central.
 *
 * Regras:
 * - Em produção a autenticação oficial é o Supabase Auth. O acesso por PIN é
 *   um recurso de desenvolvimento/demonstração e fica desabilitado sempre que
 *   NODE_ENV === 'production'.
 * - Nenhum segredo de sessão tem valor padrão. Se não houver segredo forte, o
 *   mecanismo de sessão lança erro (falha segura) em vez de assinar com um
 *   valor previsível.
 * - Este módulo é usado também pelo middleware (edge runtime), portanto não
 *   pode importar `node:crypto` nem APIs exclusivas do Node.
 */
import { supabaseConfigured } from '../supabase/env.ts';

export const SESSION_TTL_SECONDS = 60 * 60 * 12;
export const CSRF_COOKIE_NAME = 'radisson_csrf';
export const MIN_SESSION_SECRET_LENGTH = 32;

export function isProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}

/** O PIN só existe fora de produção. Em produção retorna sempre false. */
export function pinAuthEnabled(): boolean {
  if (!process.env.APP_ACCESS_PIN) return false;
  return !isProduction();
}

/** Modo demonstração local (JSON) — nunca em produção. */
export function demoModeAllowed(): boolean {
  return !isProduction() && !supabaseConfigured() && !pinAuthEnabled();
}

const WEAK_SECRET_PATTERNS = [
  /radisson/i,
  /demo/i,
  /^changeme/i,
  /^secret$/i,
  /password/i,
  /^app[-_]?session/i,
  /^\d+$/,
];

function isWeakSecret(secret: string): boolean {
  if (WEAK_SECRET_PATTERNS.some((pattern) => pattern.test(secret))) return true;
  // Exige alguma diversidade real de caracteres (evita "aaaaaaaa..."/"1234...").
  const unique = new Set(secret.split('')).size;
  return unique < 12;
}

/**
 * Segredo usado para assinar tokens de sessão e CSRF.
 * Falha fechada: sem segredo forte não há assinatura.
 */
export function getSessionSecret(): string {
  const secret = (process.env.APP_SESSION_SECRET ?? '').trim();
  if (secret.length < MIN_SESSION_SECRET_LENGTH) {
    throw new Error(
      `APP_SESSION_SECRET ausente ou muito curto: são necessários pelo menos ${MIN_SESSION_SECRET_LENGTH} caracteres aleatórios.`,
    );
  }
  if (isWeakSecret(secret)) {
    throw new Error(
      'APP_SESSION_SECRET previsível. Gere um valor aleatório com `openssl rand -base64 48`.',
    );
  }
  return secret;
}

export function hasUsableSessionSecret(): boolean {
  try {
    getSessionSecret();
    return true;
  } catch {
    return false;
  }
}

/**
 * Segredo efetivo para assinar tokens.
 * Em produção é obrigatório APP_SESSION_SECRET (falha fechada). Em
 * desenvolvimento, sem segredo configurado, usa um valor aleatório por
 * processo — nunca previsível e nunca válido em produção.
 */
let ephemeralSigningSecret: string | null = null;

export function getSigningSecret(): string {
  try {
    return getSessionSecret();
  } catch (error) {
    if (isProduction()) throw error;
    if (!ephemeralSigningSecret) {
      const bytes = crypto.getRandomValues(new Uint8Array(48));
      ephemeralSigningSecret = Array.from(bytes)
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
    }
    return ephemeralSigningSecret;
  }
}

/** Normaliza uma origem para comparação exata (protocolo + host:porta). */
export function normalizeOrigin(value: string | undefined | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return `${url.protocol}//${url.host}`.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Origens oficiais autorizadas para operações mutáveis.
 * Não há wildcards: cada origem é comparada exatamente.
 */
export function getAllowedOrigins(): string[] {
  const origins = new Set<string>();
  const add = (raw: string | undefined) => {
    for (const part of (raw ?? '').split(',')) {
      const origin = normalizeOrigin(part);
      if (origin) origins.add(origin);
    }
  };

  add(process.env.APP_ALLOWED_ORIGINS);
  add(process.env.NEXT_PUBLIC_APP_URL);
  add(process.env.APP_URL);

  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    add(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`);
  }
  if (process.env.VERCEL_URL) {
    add(`https://${process.env.VERCEL_URL}`);
  }

  return [...origins];
}

export type SecurityFinding = {
  severity: 'critical' | 'warning';
  blocking: boolean;
  code: string;
  message: string;
};

function jwtRole(key: string): string | null {
  const parts = key.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(
      atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')),
    ) as { role?: unknown };
    return typeof payload.role === 'string' ? payload.role : null;
  } catch {
    return null;
  }
}

/** Auditoria de configuração executada no arranque e nos testes. */
export function validateSecurityConfig(): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const production = isProduction();

  for (const key of Object.keys(process.env)) {
    if (/^NEXT_PUBLIC_.*(SERVICE_ROLE|SECRET|PRIVATE_KEY|PASSWORD|ACCESS_TOKEN)/i.test(key)) {
      findings.push({
        severity: 'critical',
        blocking: true,
        code: 'public_secret_prefix',
        message: `A variável ${key} expõe um segredo ao navegador (prefixo NEXT_PUBLIC_). Renomeie e rotacione o valor.`,
      });
    }
  }

  if (process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY) {
    findings.push({
      severity: 'critical',
      blocking: true,
      code: 'service_role_public',
      message:
        'NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY existe. A chave service role nunca pode ter prefixo NEXT_PUBLIC_. Remova e rotacione imediatamente.',
    });
  }

  const publishable = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (publishable && jwtRole(publishable) === 'service_role') {
    findings.push({
      severity: 'critical',
      blocking: true,
      code: 'publishable_is_service_role',
      message:
        'A chave pública do Supabase é uma JWT com role=service_role. Substitua pela chave publishable/anon.',
    });
  }

  if (!supabaseConfigured()) {
    findings.push({
      severity: production ? 'critical' : 'warning',
      blocking: production,
      code: 'supabase_missing',
      message:
        'NEXT_PUBLIC_SUPABASE_URL e NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY são obrigatórias em produção (Supabase Auth é o único login oficial).',
    });
  }

  if (production && process.env.APP_ACCESS_PIN) {
    findings.push({
      severity: 'warning',
      blocking: false,
      code: 'pin_ignored_in_production',
      message:
        'APP_ACCESS_PIN está definido, mas o acesso por PIN é ignorado em produção. Remova a variável do ambiente de produção.',
    });
  }

  if (!hasUsableSessionSecret()) {
    findings.push({
      severity: production ? 'critical' : 'warning',
      // Em produção o segredo assina o token CSRF: sem ele, nenhuma operação
      // mutável pode ser autorizada com segurança.
      blocking: production,
      code: 'session_secret_missing',
      message:
        'APP_SESSION_SECRET (>= 32 caracteres aleatórios) é obrigatório em produção; assina o token CSRF e os tokens de sessão do modo de demonstração.',
    });
  }

  if (production && getAllowedOrigins().length === 0) {
    findings.push({
      severity: 'critical',
      blocking: true,
      code: 'origins_missing',
      message:
        'Defina APP_ALLOWED_ORIGINS (ou NEXT_PUBLIC_APP_URL) com as origens oficiais. Sem allowlist, todas as operações mutáveis são recusadas.',
    });
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (production && supabaseUrl && !supabaseUrl.startsWith('https://')) {
    findings.push({
      severity: 'critical',
      blocking: true,
      code: 'supabase_not_https',
      message: 'NEXT_PUBLIC_SUPABASE_URL deve usar https em produção.',
    });
  }

  if (production && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    findings.push({
      severity: 'warning',
      blocking: false,
      code: 'service_role_present',
      message:
        'SUPABASE_SERVICE_ROLE_KEY está definida. Confirme que nenhuma operação de usuário a utiliza e mantenha a rotação documentada.',
    });
  }

  return findings;
}

/**
 * Validação de arranque. Em produção, qualquer achado bloqueante impede o
 * servidor de iniciar (falha segura). Em desenvolvimento, apenas avisa.
 */
export function assertSecurityConfig(): void {
  const findings = validateSecurityConfig();
  const blocking = findings.filter((finding) => finding.blocking && isProduction());

  for (const finding of findings) {
    const line = `[security][${finding.severity}] ${finding.code}: ${finding.message}`;
    if (finding.severity === 'critical') console.error(line);
    else console.warn(line);
  }

  if (blocking.length > 0) {
    throw new Error(
      `Configuração de segurança inválida (${blocking.length} bloqueio(s)): ${blocking
        .map((finding) => finding.code)
        .join(', ')}.`,
    );
  }
}
