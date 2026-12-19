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

/**
 * Marca server-only en `app_metadata` (no editable por el usuario, a diferencia
 * de `user_metadata`) que se escribe atómicamente junto con la nueva contraseña
 * en la Admin API. Permite recuperar la finalización si el RPC falla o la
 * petición se interrumpe, sin volver a pedir la contraseña anterior.
 */
export const PASSWORD_CHANGE_PENDING_METADATA_KEY = 'radisson_password_change_pending';

/** Actualiza la contraseña y, opcionalmente, marca la finalización pendiente. */
export async function updateAuthUserPassword(
  userId: string,
  password: string,
  options: { passwordChangePending?: boolean } = {},
): Promise<void> {
  const ctx = getAdminAuthContext();
  if (!ctx) adminUnavailable();
  const body: Record<string, unknown> = { password };
  if (options.passwordChangePending === true) {
    body.app_metadata = { [PASSWORD_CHANGE_PENDING_METADATA_KEY]: true };
  }
  await adminRequest(ctx, `/users/${encodeURIComponent(userId)}`, {
    method: 'PUT',
    body,
  });
}

/** Limpia la marca de finalización pendiente (la Admin API fusiona metadata). */
export async function clearPasswordChangePendingMarker(userId: string): Promise<void> {
  const ctx = getAdminAuthContext();
  if (!ctx) adminUnavailable();
  await adminRequest(ctx, `/users/${encodeURIComponent(userId)}`, {
    method: 'PUT',
    body: {
      app_metadata: { [PASSWORD_CHANGE_PENDING_METADATA_KEY]: null },
    },
  });
}

export type AuthUserInfo = {
  id: string;
  email: string;
  appMetadata: Record<string, unknown>;
};

export function hasPasswordChangePendingMarker(
  user: Pick<AuthUserInfo, 'appMetadata'> | null | undefined,
): boolean {
  return user?.appMetadata?.[PASSWORD_CHANGE_PENDING_METADATA_KEY] === true;
}

export async function getAuthUser(userId: string): Promise<AuthUserInfo | null> {
  const ctx = getAdminAuthContext();
  if (!ctx) adminUnavailable();
  const response = await adminRequest(ctx, `/users/${encodeURIComponent(userId)}`, {
    method: 'GET',
  });
  try {
    const data = (await response.json()) as {
      id?: unknown;
      email?: unknown;
      app_metadata?: unknown;
    };
    if (typeof data.id !== 'string' || typeof data.email !== 'string') return null;
    const rawMetadata = data.app_metadata;
    const appMetadata =
      rawMetadata && typeof rawMetadata === 'object' && !Array.isArray(rawMetadata)
        ? (rawMetadata as Record<string, unknown>)
        : {};
    return { id: data.id, email: data.email, appMetadata };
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
