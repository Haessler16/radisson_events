/**
 * Resolve o serviço de Mesas para a requisição.
 *
 * - Supabase: repositório REST com o access token do usuário (RLS + RPCs
 *   SECURITY DEFINER). Nunca usa service_role.
 * - JSON local (demonstração/testes): repositório com o mesmo contrato.
 */
import { AppError } from '../../security/errors.ts';
import { createResolvedPrincipal } from '../../application/access/principal.ts';
import { createTablesService, type TableService } from '../../application/tables/index.ts';
import { JsonTablesRepository } from '../../store/json-tables-repository.ts';
import { supabaseConfigured } from '../../supabase/env.ts';
import { getRequestSession } from '../../supabase/request.ts';
import {
  getSupabasePublishableKey,
  getSupabaseUrl,
} from '../../supabase/rest.ts';
import { createSupabaseTablesRepository } from '../../supabase/tables-repository.ts';
import { permissionsFor, type AppRole, type Permission } from '../../security/permissions.ts';

export type TablesServiceContext = {
  userId: string | null;
  role: AppRole;
  /** Permissões efetivas resolvidas no servidor; ausente = matriz estática. */
  permissions?: readonly Permission[];
  employeeId: string | null;
  sessionId: string;
};

export async function resolveTablesService(
  request: Request,
  context: TablesServiceContext,
): Promise<TableService> {
  if (supabaseConfigured()) {
    const session = await getRequestSession(request);
    if (!session) {
      throw new AppError('Sessão do Supabase não encontrada ou expirada.', 401);
    }
    const url = getSupabaseUrl();
    const apiKey = getSupabasePublishableKey();
    if (!url || !apiKey) {
      throw new AppError('Supabase configurado sem URL ou chave publishable.', 503);
    }
    const repository = createSupabaseTablesRepository({
      url,
      apiKey,
      accessToken: session.accessToken,
    });
    return createTablesService(
      repository,
      createResolvedPrincipal({
        userId: session.userId,
        role: session.role,
        permissions: session.permissions,
      }),
    );
  }

  const repository = new JsonTablesRepository({
    actor: { userId: context.userId, employeeId: context.employeeId },
  });
  const principal = createResolvedPrincipal({
    userId: context.userId ?? `local:${context.sessionId}`,
    role: context.role,
    permissions: context.permissions ?? permissionsFor(context.role),
  });
  return createTablesService(repository, principal);
}
