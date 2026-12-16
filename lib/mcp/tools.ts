/**
 * Ferramentas MCP — somente leitura.
 *
 * Não existe ferramenta de escrita, importação, funcionários, pagamentos
 * individuais ou auditoria. Toda resposta passa pelos DTOs da camada de
 * aplicação; em particular, a listagem de reservas nunca devolve telefone,
 * notas, provenance ou motivos internos.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { EventApplicationServices } from '../application/events/index.ts';
import { EventReadError } from '../application/events/errors.ts';
import { isTableError } from '../application/tables/errors.ts';
import {
  getReservationAssignmentInputSchema,
  getTableMapInputSchema,
  listTableAssignmentsInputSchema,
  listTablesInputSchema,
} from '../application/tables/schemas.ts';
import {
  compareEditionsInputSchema,
  getEditionMetricsInputSchema,
  getEventEditionInputSchema,
  getReservationInputSchema,
  listEventEditionsInputSchema,
  listEventTypesInputSchema,
  listReservationsInputSchema,
} from '../application/events/schemas.ts';

type ToolTextResult = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

function tableErrorCode(code: string): string {
  if (code === 'FORBIDDEN') return 'FORBIDDEN';
  if (code === 'INVALID_INPUT') return 'INVALID_INPUT';
  if (code === 'EVENT_NOT_FOUND' || code === 'TABLE_NOT_FOUND' || code === 'RESERVATION_NOT_FOUND') {
    return 'NOT_FOUND';
  }
  return 'UPSTREAM_UNAVAILABLE';
}

function errorResult(error: unknown): ToolTextResult {
  if (isTableError(error)) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            error: { code: tableErrorCode(error.code), message: error.safeMessage },
          }),
        },
      ],
    };
  }
  const code = error instanceof EventReadError ? error.code : 'UPSTREAM_UNAVAILABLE';
  const message =
    error instanceof EventReadError
      ? error.safeMessage
      : 'Falha temporária ao consultar os dados.';
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ error: { code, message } }) }],
  };
}

async function run(operation: () => Promise<unknown>): Promise<ToolTextResult> {
  try {
    const data = await operation();
    return { content: [{ type: 'text', text: JSON.stringify(data) }] };
  } catch (error) {
    return errorResult(error);
  }
}

export function registerEventTools(
  server: McpServer,
  services: EventApplicationServices,
): void {
  server.registerTool(
    'list_event_types',
    {
      title: 'Listar tipos de evento',
      description:
        'Lista os tipos de evento (ex.: Natal, Réveillon) com paginação por cursor. Somente leitura.',
      inputSchema: listEventTypesInputSchema,
    },
    async (args) => run(() => services.events.listEventTypes(args)),
  );

  server.registerTool(
    'list_event_editions',
    {
      title: 'Listar edições de evento',
      description:
        'Lista edições por tipo, situação e ano, com preços da edição e paginação por cursor. Somente leitura.',
      inputSchema: listEventEditionsInputSchema,
    },
    async (args) => run(() => services.events.listEventEditions(args)),
  );

  server.registerTool(
    'get_event_edition',
    {
      title: 'Obter edição de evento',
      description:
        'Retorna os dados de uma edição específica: preços, data, situação e tipo. Somente leitura.',
      inputSchema: getEventEditionInputSchema,
    },
    async (args) => run(() => services.events.getEventEdition(args)),
  );

  server.registerTool(
    'list_reservations',
    {
      title: 'Listar reservas',
      description:
        'Lista reservas sem dados pessoais sensíveis (telefone, notas e provenance ficam de fora), com status financeiro derivado e paginação por cursor. Canceladas e lista de espera ficam ocultas por padrão. Somente leitura.',
      inputSchema: listReservationsInputSchema,
    },
    async (args) => run(() => services.reservations.listReservations(args)),
  );

  server.registerTool(
    'get_reservation',
    {
      title: 'Obter reserva',
      description:
        'Retorna o detalhe de uma reserva. Operadores recebem apenas dados operacionais; administradores autenticados podem receber telefone, notas e provenance. Somente leitura.',
      inputSchema: getReservationInputSchema,
    },
    async (args) => run(() => services.reservations.getReservation(args)),
  );

  server.registerTool(
    'get_edition_metrics',
    {
      title: 'Métricas da edição',
      description:
        'Calcula métricas agregadas de uma edição (reservas, hóspedes, cortesias, vendido, recebido e saldo) com as regras históricas do domínio. Somente leitura.',
      inputSchema: getEditionMetricsInputSchema,
    },
    async (args) => run(() => services.metrics.getEditionMetrics(args)),
  );

  server.registerTool(
    'compare_editions',
    {
      title: 'Comparar edições',
      description:
        'Compara duas edições do mesmo tipo de evento, incluindo diferenças absolutas e percentuais. Valores históricos incompletos permanecem nulos. Somente leitura.',
      inputSchema: compareEditionsInputSchema,
    },
    async (args) => run(() => services.metrics.compareEditions(args)),
  );

  server.registerTool(
    'list_tables',
    {
      title: 'Listar mesas',
      description:
        'Lista as mesas de uma edição com capacidade, ocupação, lugares disponíveis e estado. Mesas inativas ficam ocultas por padrão. Somente leitura.',
      inputSchema: listTablesInputSchema,
    },
    async (args) => run(() => services.tables.listTables(args)),
  );

  server.registerTool(
    'get_table_map',
    {
      title: 'Obter mapa de mesas',
      description:
        'Retorna o mapa completo de uma edição com posição normalizada, rotação, mesas ativas/inativas, atribuições e resumo de ocupação. Somente leitura.',
      inputSchema: getTableMapInputSchema,
    },
    async (args) => run(() => services.tables.getTableMap(args)),
  );

  server.registerTool(
    'list_table_assignments',
    {
      title: 'Listar atribuições de mesas',
      description:
        'Lista as reservas atribuídas às mesas de uma edição, com filtros opcionais por mesa e check-in e limite de até 100 registros. Somente leitura.',
      inputSchema: listTableAssignmentsInputSchema,
    },
    async (args) => run(() => services.tables.listTableAssignments(args)),
  );

  server.registerTool(
    'get_reservation_table_assignment',
    {
      title: 'Obter mesa da reserva',
      description:
        'Retorna a mesa e a atribuição atual de uma reserva, incluindo check-in e quantidades de hóspedes. Devolve null quando a reserva existe e não tem mesa; reserva inexistente retorna NOT_FOUND. Somente leitura.',
      inputSchema: getReservationAssignmentInputSchema,
    },
    async (args) => run(() => services.tables.getReservationTableAssignment(args)),
  );
}
