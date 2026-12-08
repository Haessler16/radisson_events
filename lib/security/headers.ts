/** Cabeçalhos HTTP de segurança e Content Security Policy. */

export function staticSecurityHeaders(production: boolean): Record<string, string> {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...(production
      ? {
          // HSTS somente em produção. includeSubDomains exige que TODOS os
          // subdomínios usem HTTPS; `preload` fica desativado por decisão
          // operacional (ver docs/security/SECURITY_DEPLOYMENT_GUIDE.md).
          'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
        }
      : {}),
  };
}

function supabaseOrigins(): string[] {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) return [];
  try {
    const parsed = new URL(url);
    return [`https://${parsed.host}`, `wss://${parsed.host}`];
  } catch {
    return [];
  }
}

/**
 * CSP com nonce por requisição. `unsafe-eval` é adicionado apenas em
 * desenvolvimento (HMR do Next.js). `style-src` inclui `unsafe-inline` porque
 * Framer Motion/Tailwind aplicam estilos inline — scripts permanecem restritos
 * a 'self' + nonce + strict-dynamic.
 */
export function buildContentSecurityPolicy(
  nonce: string,
  options: { development: boolean; reportUri?: string },
): string {
  const scriptSrc = ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'"];
  if (options.development) scriptSrc.push("'unsafe-eval'");

  const connectSrc = new Set(["'self'", ...supabaseOrigins()]);

  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${[...connectSrc].join(' ')}`,
    "media-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];

  if (!options.development) directives.push('upgrade-insecure-requests');
  if (options.reportUri) directives.push(`report-uri ${options.reportUri}`);

  return directives.join('; ');
}

export function cspHeaderName(reportOnly: boolean): string {
  return reportOnly
    ? 'Content-Security-Policy-Report-Only'
    : 'Content-Security-Policy';
}

export function generateNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
