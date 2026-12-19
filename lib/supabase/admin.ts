/**
 * Integração server-only com a Admin API do Supabase Auth.
 *
 * - Usa `SUPABASE_SERVICE_ROLE_KEY`, que nunca é enviada ao navegador nem
 *   retornada em respostas/logs.
 * - Não cria tabela de usuários nem segundo sistema de autenticação: o usuário
 *   nasce no Supabase Auth (auto-confirmado) e o papel vive em `user_roles`.
 * - Todas as funções aqui devem ser chamadas apenas por rotas/Server Actions
 *   do servidor Next.js.
 */
import { AppError } from '../security/errors.ts';
import {
  getServiceRoleConfig,
  getSupabasePublishableKey,
  getSupabaseUrl,
} from './rest.ts';

export type AdminAuthContext = {
  url: string;
  serviceRoleKey: string;
};

export function getAdminAuthContext(): AdminAuthContext | null {
  const config = getServiceRoleConfig();
  if (!config) return null;
  return { url: config.url, serviceRoleKey: config.apiKey };
}

function adminUnavailable(): never {
  throw new AppError(
    'Serviço de administração de usuários indisponível. Verifique a configuração do servidor.',
    503,
  );
}

async function adminRequest(
  ctx: AdminAuthContext,
  path: string,
  init: { method: string; body?: unknown },
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`${ctx.url}/auth/v1/admin${path}`, {
      method: init.method,
      headers: {
        apikey: ctx.serviceRoleKey,
        Authorization: `Bearer ${ctx.serviceRoleKey}`,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      cache: 'no-store',
    });
  } catch {
    adminUnavailable();
  }

  if (!response.ok) {
    let code = '';
    let message = '';
    try {
      const parsed = (await response.json()) as {
        code?: unknown;
        error_code?: unknown;
        msg?: unknown;
        message?: unknown;
      };
      code = typeof parsed.error_code === 'string'
        ? parsed.error_code
        : typeof parsed.code === 'string'
          ? parsed.code
          : '';
      message = typeof parsed.msg === 'string'
        ? parsed.msg
        : typeof parsed.message === 'string'
          ? parsed.message
          : '';
    } catch {
      // corpo não-JSON: mantém mensagem genérica
    }

    if (response.status === 401 || response.status === 403) {
      adminUnavailable();
    }
    if (response.status === 404) {
      throw new AppError('Usuário não encontrado.', 404);
    }
    if (
      response.status === 409 ||
      response.status === 422 ||
      /already|exists|registered|duplicate/i.test(`${code} ${message}`)
    ) {
      if (/already|exists|registered|duplicate/i.test(`${code} ${message}`)) {
        throw new AppError('Já existe um usuário com este e-mail.', 409);
      }
      throw new AppError('Não foi possível validar os dados do usuário.', 422);
    }
    throw new AppError('Não foi possível concluir a operação no serviço de autenticação.', 502);
  }

  return response;
}

/** Cria usuário já confirmado (sem e-mail de convite/confirmação). */
export async function createAuthUser(
  email: string,
  password: string,
): Promise<{ id: string; email: string }> {
  const ctx = getAdminAuthContext();
  if (!ctx) adminUnavailable();
  const response = await adminRequest(ctx, '/users', {
    method: 'POST',
    body: { email, password, email_confirm: true },
  });
  let data: { id?: unknown; email?: unknown };
  try {
    data = (await response.json()) as { id?: unknown; email?: unknown };
  } catch {
    throw new AppError('Resposta inválida do serviço de autenticação.', 502);
  }
  const id = typeof data.id === 'string' ? data.id : '';
  if (!id) throw new AppError('Resposta inválida do serviço de autenticação.', 502);
  return { id, email: typeof data.email === 'string' ? data.email : email };
}

/** Remove usuário do Auth (usado como compensação quando o registro no banco falha). */
export async function deleteAuthUser(userId: string): Promise<void> {
  const ctx = getAdminAuthContext();
  if (!ctx) return;
  try {
    await adminRequest(ctx, `/users/${encodeURIComponent(userId)}`, { method: 'DELETE' });
  } catch {
    // Compensação best-effort: o chamador já bloqueia a conta via ban.
  }
}

/** Bane (desativa login) ou desbane (reativa login) no Supabase Auth. */
export async function setAuthUserBanned(userId: string, banned: boolean): Promise<void> {
  const ctx = getAdminAuthContext();
  if (!ctx) adminUnavailable();
  await adminRequest(ctx, `/users/${encodeURIComponent(userId)}`, {
    method: 'PUT',
    body: { ban_duration: banned ? '876000h' : 'none' },
  });
}

/** Atualiza a senha de um usuário (o chamador valida quem pode fazer isso). */
export async function updateAuthUserPassword(
  userId: string,
  password: string,
): Promise<void> {
  const ctx = getAdminAuthContext();
  if (!ctx) adminUnavailable();
  await adminRequest(ctx, `/users/${encodeURIComponent(userId)}`, {
    method: 'PUT',
    body: { password },
  });
}

export type AuthUserInfo = { id: string; email: string };

export async function getAuthUser(userId: string): Promise<AuthUserInfo | null> {
  const ctx = getAdminAuthContext();
  if (!ctx) adminUnavailable();
  const response = await adminRequest(ctx, `/users/${encodeURIComponent(userId)}`, {
    method: 'GET',
  });
  try {
    const data = (await response.json()) as { id?: unknown; email?: unknown };
    if (typeof data.id !== 'string' || typeof data.email !== 'string') return null;
    return { id: data.id, email: data.email };
  } catch {
    return null;
  }
}

/**
 * Verifica e-mail + senha atuais usando o endpoint público de token, sem
 * gravar cookies/sessão. Retorna `false` para credenciais inválidas e lança
 * 503 quando o serviço está indisponível.
 */
export async function verifyCurrentPassword(
  email: string,
  password: string,
): Promise<boolean> {
  const url = getSupabaseUrl();
  const publishable = getSupabasePublishableKey();
  if (!url || !publishable) adminUnavailable();
  let response: Response;
  try {
    response = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        apikey: publishable,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, password }),
      cache: 'no-store',
    });
  } catch {
    throw new AppError('Serviço de autenticação temporariamente indisponível.', 503);
  }
  if (response.status === 429) {
    throw new AppError('Muitas tentativas. Aguarde alguns instantes e tente novamente.', 429);
  }
  if (response.status >= 500) {
    throw new AppError('Serviço de autenticação temporariamente indisponível.', 503);
  }
  if (!response.ok) return false;
  try {
    const data = (await response.json()) as { access_token?: unknown };
    return typeof data.access_token === 'string' && data.access_token.length > 0;
  } catch {
    return false;
  }
}
