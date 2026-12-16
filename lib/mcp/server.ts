/**
 * Fábrica do servidor MCP.
 *
 * O `createMcpHandler` chama esta fábrica uma vez por requisição. Cada
 * requisição recebe o `AuthInfo` já validado e cria seus próprios serviços e
 * repositório — nunca há estado compartilhado entre usuários.
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AuthInfo } from '@modelcontextprotocol/server';
import {
  createEventApplicationServices,
  type EventApplicationServices,
} from '../application/events/index.ts';
import { createSupabaseEventReadRepository } from '../supabase/read-repository.ts';
import { createSupabaseTablesReadRepository } from '../supabase/tables-read-repository.ts';
import { principalFromAuthInfo, tokenFromAuthInfo } from './auth.ts';
import { registerEventTools } from './tools.ts';

export const MCP_SERVER_NAME = 'radisson-eventos';
export const MCP_SERVER_VERSION = '1.0.0';

function servicesFor(authInfo?: AuthInfo): EventApplicationServices {
  const principal = principalFromAuthInfo(authInfo);
  // Produção: sempre Supabase com o token do usuário. Sem fallback para JSON
  // e sem service role.
  const token = tokenFromAuthInfo(authInfo);
  const repository = createSupabaseEventReadRepository(token);
  const tablesRepository = createSupabaseTablesReadRepository(token);
  return createEventApplicationServices(repository, principal, { tablesRepository });
}

export type EventMcpServerOptions = {
  authInfo?: AuthInfo;
  /** Injeção usada apenas por testes; em produção os serviços são criados do AuthInfo. */
  services?: EventApplicationServices;
};

export function createEventMcpServer(options: EventMcpServerOptions = {}): McpServer {
  const services = options.services ?? servicesFor(options.authInfo);
  const server = new McpServer({
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
  });
  registerEventTools(server, services);
  return server;
}
