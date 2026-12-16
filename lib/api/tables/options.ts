/**
 * Opções comuns das rotas de Mesas.
 *
 * Leitura exige `tables.view`; mutações exigem `tables.manage`. O papel é
 * sempre lido da sessão pelo pipeline de `handleRoute`; nunca do corpo/query.
 */
import type { RouteOptions } from '../../api.ts';

const WINDOW_SECONDS = 60;

export function tablesReadOptions(bucket: string, limit = 300): RouteOptions {
  return {
    auth: 'required',
    permission: 'tables.view',
    rateLimit: { bucket, limit, windowSeconds: WINDOW_SECONDS, scope: 'user' },
  };
}

export function tablesManageOptions(bucket: string, limit = 90): RouteOptions {
  return {
    auth: 'required',
    permission: 'tables.manage',
    rateLimit: { bucket, limit, windowSeconds: WINDOW_SECONDS, scope: 'user' },
  };
}
