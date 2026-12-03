/**
 * Validação de configuração no arranque.
 * Em produção, uma configuração insegura impede o servidor de iniciar
 * (falha segura). Em desenvolvimento, apenas emite avisos.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { assertSecurityConfig } = await import('./lib/security/config');
  assertSecurityConfig();
}
