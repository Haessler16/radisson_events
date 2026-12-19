/**
 * Camada server-side de administração de usuários.
 *
 * - Papéis/status no banco são alterados com o token do próprio ator
 *   (RPCs SECURITY DEFINER que revalidam `auth.uid()` e `is_admin()`).
 * - Operações que exigem Admin API (criar usuário auto-confirmado, banir,
 *   desbanir, definir senha) usam `SUPABASE_SERVICE_ROLE_KEY` apenas aqui no
 *   servidor, nunca no navegador.
 * - Erros internos do Postgres só são expostos quando são mensagens
 *   controladas pelas nossas funções (evita vazar detalhes de políticas).
 */
import type { RequestIdentity } from '../auth.ts';
import {
  ALL_PERMISSIONS,
  MANAGED_ROLES,
  applyProtectedPermissionRules,
  defaultRolePermissionMap,
  isAppRole,
  validateRolePermissionMap,
  type ManagedRole,
  type RolePermissionMap,
} from '../security/permissions.ts';
import { AppError } from '../security/errors.ts';
import {
  clearPasswordChangePendingMarker,
  createAuthUser,
  deleteAuthUser,
  getAdminAuthContext,
  getAuthUser,
  hasPasswordChangePendingMarker,
  setAuthUserBanned,
  updateAuthUserPassword,
  verifyCurrentPassword,
} from '../supabase/admin.ts';
import { securityLog } from '../security/logging.ts';
import {
  getServiceRoleConfig,
  getSupabasePublishableKey,
  getSupabaseUrl,
  SupabaseRest,
} from '../supabase/rest.ts';
import type {
  UserCreatePayload,
  UserPasswordChangePayload,
} from '../validation.ts';

export type AdminUser = {
  userId: string;
  email: string;
  role: string;
  active: boolean;
  mustChangePassword: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  disabledAt: string | null;
  lastSignInAt: string | null;
};

export type RolePermissionsMatrix = Record<ManagedRole, RolePermissionMap>;

const SAFE_DB_MESSAGES = new Set([
  'Sessão necessária.',
  'Você não tem permissão para administrar usuários.',
  'Usuário inválido.',
  'Usuário não encontrado.',
  'O owner é fixo e não pode ser alterado.',
  'Você não pode alterar o próprio acesso.',
  'Papel inválido. O owner é fixo e não pode ser atribuído.',
  'Estado inválido.',
  'Usuário já registrado.',
  'Apenas o owner pode consultar a matriz de permissões.',
  'Apenas o owner pode editar permissões de papéis.',
  'Papel inválido para edição de permissões.',
  'Matriz de permissões inválida.',
  'A matriz de permissões deve conter todas as permissões do catálogo.',
  'Permissão desconhecida na matriz.',
  'Valores da matriz devem ser booleanos.',
  'users.manage_owner é exclusiva do owner e não pode ser concedida.',
  'users.manage é fixa: true para admin e false para eventos/operator.',
  'Conta desativada ou sessão inválida.',
]);

function mapDbError(error: unknown, fallbackMessage: string): never {
  if (error instanceof AppError) {
    if (error.status === 503) throw error;
    const details = error.details as
      | { postgresCode?: string | null; postgresMessage?: string | null }
      | undefined;
    const message = details?.postgresMessage?.trim();
    if (message && SAFE_DB_MESSAGES.has(message)) {
      const code = details?.postgresCode;
      const status =
        code === '23505'
          ? 409
          : code === 'P0002'
            ? 404
            : code === '22023' || code === '23514'
              ? 422
              : code === '42501'
                ? 403
                : 400;
      throw new AppError(message, status);
    }
    if (error.status === 401 || error.status === 403) {
      throw new AppError('Você não tem permissão para executar esta operação.', 403);
    }
    throw new AppError(fallbackMessage, error.status >= 400 && error.status < 500 ? error.status : 502);
  }
  throw new AppError(fallbackMessage, 502);
}

function requireIdentity(identity: RequestIdentity | null): {
  userId: string;
  accessToken: string;
} {
  if (!identity?.userId || !identity.accessToken) {
    throw new AppError(
      'Administração de usuários requer uma sessão Supabase ativa.',
      503,
    );
  }
  return { userId: identity.userId, accessToken: identity.accessToken };
}

/** Sessão do próprio usuário (nunca aceita userId vindo do cliente). */
function requireSelfSession(identity: RequestIdentity | null): {
  userId: string;
  accessToken: string;
} {
  if (!identity?.userId || !identity.accessToken) {
    throw new AppError('Sessão expirada ou inválida. Inicie sessão novamente.', 401);
  }
  return { userId: identity.userId, accessToken: identity.accessToken };
}

function userRest(identity: RequestIdentity | null): SupabaseRest {
  const { accessToken } = requireIdentity(identity);
  const url = getSupabaseUrl();
  const publishable = getSupabasePublishableKey();
  if (!url || !publishable) {
    throw new AppError('Supabase não configurado para administração de usuários.', 503);
  }
  return new SupabaseRest({ url, apiKey: publishable, accessToken });
}

function serviceRest(): SupabaseRest {
  const config = getServiceRoleConfig();
  if (!config) {
    throw new AppError(
      'Serviço de administração de usuários indisponível. Verifique a configuração do servidor.',
      503,
    );
  }
  return new SupabaseRest(config);
}

async function userRpc<T>(
  identity: RequestIdentity | null,
  fn: string,
  args: Record<string, unknown>,
  fallback = 'Não foi possível concluir a operação de usuários.',
): Promise<T> {
  try {
    return await userRest(identity).rpc<T>(fn, args);
  } catch (error) {
    mapDbError(error, fallback);
  }
}

async function serviceRpc<T>(
  fn: string,
  args: Record<string, unknown>,
  fallback = 'Não foi possível concluir a operação de usuários.',
): Promise<T> {
  try {
    return await serviceRest().rpc<T>(fn, args);
  } catch (error) {
    mapDbError(error, fallback);
  }
}

function asIsoOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export async function listUsers(identity: RequestIdentity | null): Promise<AdminUser[]> {
  const raw = await userRpc<unknown>(identity, 'admin_list_users', {}, 'Não foi possível listar os usuários.');
  if (!Array.isArray(raw)) return [];
  const users: AdminUser[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (typeof row.userId !== 'string' || !row.userId) continue;
    if (!isAppRole(row.role)) continue;
    users.push({
      userId: row.userId,
      email: typeof row.email === 'string' ? row.email : '',
      role: row.role,
      active: row.active === true,
      mustChangePassword: row.mustChangePassword === true,
      createdAt: asIsoOrNull(row.createdAt),
      updatedAt: asIsoOrNull(row.updatedAt),
      disabledAt: asIsoOrNull(row.disabledAt),
      lastSignInAt: asIsoOrNull(row.lastSignInAt),
    });
  }
  return users;
}

export async function createUserAccount(
  identity: RequestIdentity | null,
  payload: UserCreatePayload,
  requestId: string,
): Promise<{ user: AdminUser }> {
  const actor = requireIdentity(identity);
  const created = await createAuthUser(payload.email, payload.temporaryPassword);
  try {
    await serviceRpc<Record<string, unknown>>('admin_register_user', {
      p_user_id: created.id,
      p_role: payload.role,
      p_must_change_password: true,
      p_actor_user_id: actor.userId,
      p_request_id: requestId,
    });
  } catch (error) {
    // Compensação: nunca deixar usuário órfão no Auth sem registro no banco.
    try {
      await setAuthUserBanned(created.id, true);
    } catch {
      // segue para exclusão
    }
    await deleteAuthUser(created.id);
    throw error;
  }

  return {
    user: {
      userId: created.id,
      email: payload.email,
      role: payload.role,
      active: true,
      mustChangePassword: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      disabledAt: null,
      lastSignInAt: null,
    },
  };
}

export async function updateUserRole(
  identity: RequestIdentity | null,
  userId: string,
  role: ManagedRole,
  requestId: string,
): Promise<Record<string, unknown>> {
  return userRpc<Record<string, unknown>>(
    identity,
    'admin_set_user_role',
    { p_user_id: userId, p_role: role, p_request_id: requestId },
    'Não foi possível alterar o papel do usuário.',
  );
}

export async function updateUserActive(
  identity: RequestIdentity | null,
  userId: string,
  active: boolean,
  requestId: string,
): Promise<Record<string, unknown>> {
  if (!active) {
    // Desativa primeiro no banco (fonte de verdade do app); depois bloqueia o
    // login no Auth. Se o ban falhar, o usuário continua bloqueado pelo banco.
    const result = await userRpc<Record<string, unknown>>(
      identity,
      'admin_set_user_active',
      { p_user_id: userId, p_active: false, p_request_id: requestId },
      'Não foi possível desativar o usuário.',
    );
    try {
      await setAuthUserBanned(userId, true);
    } catch (error) {
      throw new AppError(
        'Usuário desativado no sistema, mas não foi possível bloquear o login no Auth. Tente novamente.',
        error instanceof AppError && error.status === 503 ? 503 : 502,
      );
    }
    return result;
  }

  // Reativação fail-safe: valida autorização antes de tocar no Auth; desbane
  // no Auth; só então reativa no banco. Se algo falhar, o banco permanece
  // desativado e o app continua negando acesso.
  await userRpc<Record<string, unknown>>(
    identity,
    'admin_assert_user_manageable',
    { p_user_id: userId },
    'Você não tem permissão para reativar este usuário.',
  );
  await setAuthUserBanned(userId, false);
  return userRpc<Record<string, unknown>>(
    identity,
    'admin_set_user_active',
    { p_user_id: userId, p_active: true, p_request_id: requestId },
    'Não foi possível reativar o usuário.',
  );
}

function normalizeMatrix(raw: unknown): RolePermissionsMatrix {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const matrix = {} as RolePermissionsMatrix;
  for (const role of MANAGED_ROLES) {
    const roleSource =
      source[role] && typeof source[role] === 'object'
        ? (source[role] as Record<string, unknown>)
        : {};
    const map = defaultRolePermissionMap(role);
    for (const permission of ALL_PERMISSIONS) {
      map[permission] = roleSource[permission] === true;
    }
    matrix[role] = applyProtectedPermissionRules(role, map);
  }
  return matrix;
}

export async function getRolePermissionsMatrix(
  identity: RequestIdentity | null,
): Promise<RolePermissionsMatrix> {
  const raw = await userRpc<unknown>(
    identity,
    'owner_get_role_permissions',
    {},
    'Não foi possível consultar a matriz de permissões.',
  );
  return normalizeMatrix(raw);
}

export async function saveRolePermissions(
  identity: RequestIdentity | null,
  role: ManagedRole,
  permissions: Record<string, boolean>,
  requestId: string,
): Promise<RolePermissionsMatrix> {
  const validation = validateRolePermissionMap(role, permissions);
  if (!validation.ok) {
    throw new AppError(validation.error, 422);
  }
  await userRpc<Record<string, unknown>>(
    identity,
    'owner_set_role_permissions',
    { p_role: role, p_permissions: permissions, p_request_id: requestId },
    'Não foi possível salvar a matriz de permissões.',
  );
  return getRolePermissionsMatrix(identity);
}

const PASSWORD_CHANGE_PENDING_CODE = 'PASSWORD_CHANGE_PENDING';

/**
 * Auditoria append-only de falhas/recuperações do fluxo de senha. Nunca grava
 * senhas, tokens nem mensagens internas do banco. Se o insert falhar (ex.: o
 * próprio banco está fora), o evento continua no log estruturado do servidor.
 */
async function writePasswordAudit(
  identity: RequestIdentity | null,
  action: 'senha_alteracao_falha' | 'senha_alteracao_recuperada',
  requestId: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  if (!identity?.userId || !identity.accessToken) return;
  try {
    await userRest(identity).insert(
      'audit_logs',
      {
        entity_type: 'user_account',
        entity_id: identity.userId,
        action,
        actor_user_id: identity.userId,
        actor_label: 'Sessão Supabase',
        request_id: requestId,
        before_state: null,
        after_state: null,
        metadata,
      },
      'return=minimal',
    );
  } catch {
    securityLog('auth.password_audit_failed', {
      action,
      userId: identity.userId,
      requestId,
    });
  }
}

function passwordFailureStatus(error: unknown): 403 | 429 | 503 {
  if (error instanceof AppError) {
    if (error.status === 403 || error.status === 429 || error.status === 503) {
      return error.status;
    }
  }
  return 503;
}

export async function changeOwnPassword(
  identity: RequestIdentity | null,
  payload: UserPasswordChangePayload,
  requestId: string,
): Promise<void> {
  const actor = requireSelfSession(identity);
  const adminCtx = getAdminAuthContext();
  if (!adminCtx) {
    throw new AppError(
      'Serviço de alteração de senha indisponível. Verifique a configuração do servidor.',
      503,
    );
  }
  const authUser = await getAuthUser(actor.userId);
  if (!authUser) throw new AppError('Usuário não encontrado.', 404);

  const validCurrent = await verifyCurrentPassword(
    authUser.email,
    payload.currentPassword,
  );
  if (!validCurrent) throw new AppError('Senha atual incorreta.', 400);

  // Solo el cambio obligatorio necesita recuperación posterior: la marca queda
  // escrita atómicamente en Auth junto con la contraseña nueva y solo puede
  // ser limpiada por el servidor tras completar el RPC en el banco.
  const mandatoryChange = identity?.mustChangePassword === true;
  await updateAuthUserPassword(actor.userId, payload.newPassword, {
    passwordChangePending: mandatoryChange,
  });

  try {
    await userRpc<Record<string, unknown>>(
      identity,
      'complete_password_change',
      { p_request_id: requestId },
      'Senha alterada, mas não foi possível concluir o registro. Tente novamente.',
    );
  } catch (error) {
    const status = passwordFailureStatus(error);
    securityLog('auth.password_completion_failed', {
      userId: actor.userId,
      requestId,
      status,
      mandatoryChange,
    });
    await writePasswordAudit(identity, 'senha_alteracao_falha', requestId, {
      stage: 'complete_password_change',
      passwordChanged: true,
      mandatoryChange,
      recoverable: mandatoryChange,
      failureStatus: status,
    });

    if (mandatoryChange) {
      // No se revierte la contraseña: Auth ya la actualizó y la marca permite
      // finalizar sin pedir la contraseña anterior.
      throw new AppError(
        'Sua senha foi atualizada, mas não foi possível concluir o registro. Use "Finalizar troca de senha" para tentar novamente; não é necessário informar a senha anterior.',
        503,
        { code: PASSWORD_CHANGE_PENDING_CODE },
        true,
      );
    }
    throw error;
  }

  if (mandatoryChange) {
    try {
      await clearPasswordChangePendingMarker(actor.userId);
    } catch (error) {
      // El RPC ya liberó el acceso en el banco. Una marca residual no bloquea
      // al usuario y se limpia en la próxima finalización.
      securityLog('auth.password_marker_clear_failed', {
        userId: actor.userId,
        requestId,
        status: error instanceof AppError ? error.status : 502,
      });
    }
  }
}

/**
 * Finalización segura e idempotente de un cambio obligatorio ya aplicado en
 * Auth. Solo usa la identidad de la sesión (`auth.uid()` en el RPC) y exige la
 * marca server-only escrita atómicamente con la nueva contraseña; por eso un
 * usuario con contraseña temporal no puede saltarse el cambio.
 */
export async function completeOwnPasswordChange(
  identity: RequestIdentity | null,
  requestId: string,
): Promise<{ ok: true; changed: boolean }> {
  const actor = requireSelfSession(identity);
  const adminCtx = getAdminAuthContext();
  if (!adminCtx) {
    throw new AppError(
      'Serviço de alteração de senha indisponível. Verifique a configuração do servidor.',
      503,
    );
  }
  const authUser = await getAuthUser(actor.userId);
  if (!authUser) throw new AppError('Usuário não encontrado.', 404);

  const markerPending = hasPasswordChangePendingMarker(authUser);
  const mandatoryChange = identity?.mustChangePassword === true;

  if (!mandatoryChange) {
    if (markerPending) {
      try {
        await clearPasswordChangePendingMarker(actor.userId);
      } catch (error) {
        securityLog('auth.password_marker_clear_failed', {
          userId: actor.userId,
          requestId,
          status: error instanceof AppError ? error.status : 502,
        });
      }
    }
    return { ok: true, changed: false };
  }

  if (!markerPending) {
    securityLog('auth.password_completion_rejected', {
      userId: actor.userId,
      requestId,
      reason: 'pending_marker_missing',
    });
    throw new AppError(
      'Não há alteração de senha pendente para finalizar.',
      409,
      { code: 'PASSWORD_CHANGE_NOT_PENDING' },
      true,
    );
  }

  let result: Record<string, unknown>;
  try {
    result = await userRpc<Record<string, unknown>>(
      identity,
      'complete_password_change',
      { p_request_id: requestId },
      'Não foi possível concluir a troca de senha. Tente novamente.',
    );
    if (!result || result.ok !== true) {
      throw new AppError('Não foi possível concluir a troca de senha. Tente novamente.', 503);
    }
  } catch (error) {
    const status = passwordFailureStatus(error);
    securityLog('auth.password_completion_retry_failed', {
      userId: actor.userId,
      requestId,
      status,
    });
    await writePasswordAudit(identity, 'senha_alteracao_falha', requestId, {
      stage: 'complete_password_change',
      retry: true,
      passwordChanged: true,
      mandatoryChange: true,
      recoverable: true,
      failureStatus: status,
    });
    throw new AppError(
      'Não foi possível concluir a troca de senha agora. Tente novamente; sua nova senha já está salva.',
      status,
      { code: PASSWORD_CHANGE_PENDING_CODE },
      true,
    );
  }

  const changed = result.changed === true;
  try {
    await clearPasswordChangePendingMarker(actor.userId);
  } catch (error) {
    securityLog('auth.password_marker_clear_failed', {
      userId: actor.userId,
      requestId,
      status: error instanceof AppError ? error.status : 502,
    });
  }

  if (changed) {
    securityLog('auth.password_change_recovered', { userId: actor.userId, requestId });
    await writePasswordAudit(identity, 'senha_alteracao_recuperada', requestId, {
      stage: 'complete_password_change',
    });
  }

  return { ok: true, changed };
}
