import test from 'node:test';
import assert from 'node:assert/strict';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createEventMcpServer } from '../lib/mcp/server.ts';
import { createEventApplicationServices } from '../lib/application/events/index.ts';
import { createPrincipal } from '../lib/application/access/principal.ts';
import type { AppRole } from '../lib/security/permissions.ts';
import { JsonEventReadRepository } from '../lib/store/json-read-repository.ts';
import { buildSnapshot, createSeedData } from '../lib/store/seed.ts';
import { FORBIDDEN_RESERVATION_LIST_KEYS } from '../lib/application/events/redaction.ts';
import type { EventApplicationServices } from '../lib/application/events/index.ts';
import { TableError } from '../lib/application/tables/errors.ts';
import type {
  TablesReadRepository,
} from '../lib/application/tables/ports.ts';
import type {
  EventTableRecord,
  TableAssignmentRecord,
} from '../lib/domain/tables.ts';

const NATAL_2026 = '11111111-1111-4111-8111-111111111111';
const MISSING_EVENT = '00000000-0000-4000-8000-000000000000';
const TABLE_1_ID = '10000000-0000-4000-8000-000000000001';
const TABLE_2_ID = '10000000-0000-4000-8000-000000000002';
const RESERVATION_1_ID = '30000000-0000-4000-8000-000000000001';
const RESERVATION_2_ID = '30000000-0000-4000-8000-000000000002';
const RESERVATION_UNASSIGNED_ID = '30000000-0000-4000-8000-000000000003';
const RESERVATION_MISSING_ID = '30000000-0000-4000-8000-000000000099';

function servicesFor(role: AppRole): EventApplicationServices {
  const repository = new JsonEventReadRepository({
    snapshot: async () => buildSnapshot(createSeedData()),
  });
  return createEventApplicationServices(repository, createPrincipal({ userId: `user-${role}`, role }));
}

function handlerFor(services: EventApplicationServices) {
  return createMcpHandler(() => createEventMcpServer({ services }));
}

function fakeTables() {
  const tables: EventTableRecord[] = [
    {
      id: TABLE_1_ID,
      eventId: NATAL_2026,
      tableNumber: 1,
      tableType: 'four',
      capacity: 4,
      positionX: 0.25,
      positionY: 0.75,
      rotation: 90,
      active: true,
      createdAt: '2026-12-01T09:00:00.000Z',
      updatedAt: '2026-12-01T09:30:00.000Z',
    },
    {
      id: TABLE_2_ID,
      eventId: NATAL_2026,
      tableNumber: 2,
      tableType: 'two',
      capacity: 2,
      positionX: 0.5,
      positionY: 0.5,
      rotation: 0,
      active: false,
      createdAt: '2026-12-01T09:00:00.000Z',
      updatedAt: '2026-12-01T09:30:00.000Z',
    },
  ];
  const makeAssignment = (
    index: 1 | 2,
    overrides: Partial<TableAssignmentRecord>,
  ): TableAssignmentRecord & {
    reservation: {
      id: string;
      eventId: string;
      guestName: string;
      bookingCode: string;
      adults: number;
      children: number;
      courtesy: number;
      waitlist: boolean;
      canceledAt: string | null;
    };
  } => ({
    id: `20000000-0000-4000-8000-00000000000${index}`,
    eventId: NATAL_2026,
    eventTableId: TABLE_1_ID,
    reservationId: index === 1 ? RESERVATION_1_ID : RESERVATION_2_ID,
    assignedAt: `2026-12-01T1${index}:00:00.000Z`,
    assignedByEmployeeId: 'emp-secret',
    assignedByUserId: 'user-secret',
    checkedInAt: index === 1 ? '2026-12-01T12:00:00.000Z' : null,
    checkedInByEmployeeId: index === 1 ? 'emp-secret' : null,
    checkedInByUserId: index === 1 ? 'user-secret' : null,
    checkedOutAt: null,
    checkedOutByEmployeeId: null,
    checkedOutByUserId: null,
    reservation: {
      id: index === 1 ? RESERVATION_1_ID : RESERVATION_2_ID,
      eventId: NATAL_2026,
      guestName: `Hóspede MCP ${index}`,
      bookingCode: `MCP-${index}`,
      adults: index === 1 ? 2 : 1,
      children: index === 1 ? 1 : 0,
      courtesy: 0,
      waitlist: false,
      canceledAt: null,
    },
    ...overrides,
  });
  const assignments = [
    makeAssignment(1, {}),
    makeAssignment(2, {}),
  ];
  const state = { tables, assignments };
  const repository: TablesReadRepository = {
    async listTables(query) {
      if (query.eventId !== NATAL_2026) throw new TableError('EVENT_NOT_FOUND');
      return tables.filter(
        (table) => table.eventId === query.eventId && (query.includeInactive || table.active),
      );
    },
    async getTableMap(query) {
      if (query.eventId !== NATAL_2026) throw new TableError('EVENT_NOT_FOUND');
      return {
        eventId: query.eventId,
        tables: tables.filter((table) => table.eventId === query.eventId),
        assignments: assignments.filter((assignment) => assignment.eventId === query.eventId),
      };
    },
    async listAssignments(query) {
      if (query.eventId !== NATAL_2026) throw new TableError('EVENT_NOT_FOUND');
      let list = assignments
        .filter((assignment) => assignment.eventId === query.eventId)
        .filter((assignment) => !query.tableId || assignment.eventTableId === query.tableId)
        .filter((assignment) =>
          query.checkedIn === undefined
            ? true
            : query.checkedIn
              ? assignment.checkedInAt !== null
              : assignment.checkedInAt === null,
        )
        .sort(
          (a, b) => a.assignedAt.localeCompare(b.assignedAt) || a.id.localeCompare(b.id),
        );
      if (query.limit !== undefined) list = list.slice(0, query.limit);
      return list;
    },
    async getReservationAssignment(query) {
      const knownReservations = [
        RESERVATION_1_ID,
        RESERVATION_2_ID,
        RESERVATION_UNASSIGNED_ID,
      ];
      if (!knownReservations.includes(query.reservationId)) {
        throw new TableError('RESERVATION_NOT_FOUND');
      }
      return assignments.find((assignment) => assignment.reservationId === query.reservationId) ?? null;
    },
  };
  return { repository, state };
}

function servicesForTables(role: AppRole, repository?: TablesReadRepository) {
  const fake = fakeTables();
  const eventRepository = new JsonEventReadRepository({
    snapshot: async () => buildSnapshot(createSeedData()),
  });
  const services = createEventApplicationServices(
    eventRepository,
    createPrincipal({ userId: `user-${role}`, role }),
    { tablesRepository: repository ?? fake.repository },
  );
  return { services, fake };
}

function collectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
  } else if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      keys.add(key);
      collectKeys(entry, keys);
    }
  }
  return keys;
}

type RpcBody = {
  result?: {
    tools?: Array<{ name: string; description?: string }>;
    content?: Array<{ type: string; text: string }>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
};

async function rpc(
  handler: ReturnType<typeof createMcpHandler>,
  method: string,
  params: Record<string, unknown> = {},
): Promise<RpcBody> {
  const response = await handler.fetch(
    new Request('http://localhost/api/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  );
  const text = await response.text();
  const dataLine = text.split('\n').find((line) => line.startsWith('data: '));
  assert.ok(dataLine, `resposta sem evento SSE: ${text.slice(0, 200)}`);
  return JSON.parse(dataLine.slice(6)) as RpcBody;
}

function toolPayload(body: RpcBody): Record<string, unknown> {
  assert.ok(body.result?.content?.[0], 'resultado sem conteúdo');
  assert.equal(body.result.content[0].type, 'text');
  return JSON.parse(body.result.content[0].text) as Record<string, unknown>;
}

test('mcp: expõe exatamente as onze ferramentas de leitura', async () => {
  const handler = handlerFor(servicesFor('operator'));
  const body = await rpc(handler, 'tools/list');
  assert.ok(body.result?.tools);
  const names = body.result.tools.map((tool) => tool.name).sort();

  assert.deepEqual(names, [
    'compare_editions',
    'get_edition_metrics',
    'get_event_edition',
    'get_reservation',
    'get_reservation_table_assignment',
    'get_table_map',
    'list_event_editions',
    'list_event_types',
    'list_reservations',
    'list_table_assignments',
    'list_tables',
  ]);

  for (const forbidden of [
    'create',
    'update',
    'delete',
    'import',
    'payment',
    'employee',
    'audit',
    'write',
  ]) {
    assert.equal(
      names.some((name) => name.includes(forbidden)),
      false,
      `ferramenta de escrita proibida: ${forbidden}`,
    );
  }
});

test('mcp: chamada desconhecida (escrita) não existe', async () => {
  const handler = handlerFor(servicesFor('admin'));
  const body = await rpc(handler, 'tools/call', {
    name: 'delete_reservation',
    arguments: { reservationId: 'N-001' },
  });
  assert.ok(body.error || body.result?.isError, 'ferramenta inexistente deveria falhar');
});

test('mcp: list_reservations não devolve campos sensíveis', async () => {
  const handler = handlerFor(servicesFor('operator'));
  const body = await rpc(handler, 'tools/call', {
    name: 'list_reservations',
    arguments: { limit: 3 },
  });
  assert.equal(body.result?.isError, undefined);
  const payload = toolPayload(body) as {
    items: Array<Record<string, unknown>>;
    nextCursor: string | null;
  };
  assert.ok(Array.isArray(payload.items));
  assert.ok(payload.items.length > 0);
  for (const item of payload.items) {
    for (const key of FORBIDDEN_RESERVATION_LIST_KEYS) {
      assert.equal(key in item, false, `campo proibido no MCP: ${key}`);
    }
  }
});

test('mcp: get_reservation esconde PII do operador e libera para admin', async () => {
  const operator = handlerFor(servicesFor('operator'));
  const safeBody = await rpc(operator, 'tools/call', {
    name: 'get_reservation',
    arguments: { reservationId: 'N-001' },
  });
  const safe = toolPayload(safeBody);
  assert.equal('phone' in safe, false);
  assert.equal('notes' in safe, false);
  assert.equal('sourceFile' in safe, false);

  const admin = handlerFor(servicesFor('admin'));
  const adminBody = await rpc(admin, 'tools/call', {
    name: 'get_reservation',
    arguments: { reservationId: 'N-001' },
  });
  const authorized = toolPayload(adminBody);
  assert.equal(authorized.phone, '(43) 8416-6734');
  assert.equal(typeof authorized.notes, 'string');
  assert.equal(authorized.source, 'import');
});

test('mcp: entradas inválidas e recursos ausentes viram erro seguro', async () => {
  const handler = handlerFor(servicesFor('operator'));

  const invalid = await rpc(handler, 'tools/call', {
    name: 'list_event_types',
    arguments: { limit: 0 },
  });
  assert.equal(invalid.result?.isError, true);
  const invalidText = invalid.result?.content?.[0]?.text ?? '';
  assert.equal(invalidText.includes('supabase'), false);
  assert.equal(invalidText.toLowerCase().includes('stack'), false);

  const missing = await rpc(handler, 'tools/call', {
    name: 'get_event_edition',
    arguments: { eventId: MISSING_EVENT },
  });
  assert.equal(missing.result?.isError, true);
  const errorPayload = toolPayload(missing) as { error?: { code?: string; message?: string } };
  assert.equal(errorPayload.error?.code, 'NOT_FOUND');
  assert.equal(errorPayload.error?.message, 'Recurso não encontrado.');

  const missingMetrics = await rpc(handler, 'tools/call', {
    name: 'get_edition_metrics',
    arguments: { eventId: MISSING_EVENT },
  });
  assert.equal(missingMetrics.result?.isError, true);
});

test('mcp: métricas e comparação respeitam as regras do domínio', async () => {
  const handler = handlerFor(servicesFor('admin'));

  const metricsBody = await rpc(handler, 'tools/call', {
    name: 'get_edition_metrics',
    arguments: { eventId: NATAL_2026 },
  });
  const metrics = toolPayload(metricsBody);
  assert.equal(metrics.reservations, 3);
  assert.equal(metrics.guests, 9);
  assert.equal(metrics.courtesy, 1);
  assert.equal(metrics.soldCents, 647924);
  assert.equal(metrics.receivedCents, 413612);
  assert.equal(metrics.isHistorical, false);

  const comparisonBody = await rpc(handler, 'tools/call', {
    name: 'compare_editions',
    arguments: {
      referenceEventId: NATAL_2026,
      comparisonEventId: '66666666-6666-4666-8666-000000000001',
    },
  });
  const comparison = toolPayload(comparisonBody) as {
    differences: { receivedCents: unknown; reservations: { absolute: number } };
  };
  assert.equal(comparison.differences.reservations.absolute, 3);
  assert.equal(comparison.differences.receivedCents, null);
});

test('mcp: requisições concorrentes de operador e admin não misturam dados', async () => {
  const operator = handlerFor(servicesFor('operator'));
  const admin = handlerFor(servicesFor('admin'));

  const [operatorResult, adminResult] = await Promise.all([
    rpc(operator, 'tools/call', {
      name: 'get_reservation',
      arguments: { reservationId: 'N-001' },
    }),
    rpc(admin, 'tools/call', {
      name: 'get_reservation',
      arguments: { reservationId: 'N-001' },
    }),
  ]);

  const safe = toolPayload(operatorResult);
  const authorized = toolPayload(adminResult);
  assert.equal('phone' in safe, false);
  assert.equal(authorized.phone, '(43) 8416-6734');
  assert.notDeepEqual(safe, authorized);
});

test('mcp: analytics é negado a eventos e operator e liberado para owner/admin', async () => {
  for (const role of ['eventos', 'operator'] as const) {
    const handler = handlerFor(servicesFor(role));
    const metrics = await rpc(handler, 'tools/call', {
      name: 'get_edition_metrics',
      arguments: { eventId: NATAL_2026 },
    });
    assert.equal(metrics.result?.isError, true, `${role} não deve consultar métricas`);
    const payload = toolPayload(metrics) as { error?: { code?: string } };
    assert.equal(payload.error?.code, 'FORBIDDEN');

    const comparison = await rpc(handler, 'tools/call', {
      name: 'compare_editions',
      arguments: {
        referenceEventId: NATAL_2026,
        comparisonEventId: '66666666-6666-4666-8666-000000000001',
      },
    });
    assert.equal(comparison.result?.isError, true, `${role} não deve comparar edições`);
  }

  for (const role of ['owner', 'admin'] as const) {
    const handler = handlerFor(servicesFor(role));
    const metrics = await rpc(handler, 'tools/call', {
      name: 'get_edition_metrics',
      arguments: { eventId: NATAL_2026 },
    });
    assert.equal(metrics.result?.isError, undefined, `${role} deve consultar métricas`);
    const payload = toolPayload(metrics);
    assert.equal(payload.reservations, 3);
  }
});

test('mcp: ferramentas de Mesas respeitam owner/admin/eventos e bloqueiam operator', async () => {
  const calls = [
    { name: 'list_tables', args: { eventId: NATAL_2026 } },
    { name: 'get_table_map', args: { eventId: NATAL_2026 } },
    { name: 'list_table_assignments', args: { eventId: NATAL_2026 } },
    {
      name: 'get_reservation_table_assignment',
      args: { reservationId: RESERVATION_1_ID },
    },
  ];

  for (const role of ['owner', 'admin', 'eventos'] as const) {
    const { services } = servicesForTables(role);
    const handler = handlerFor(services);
    for (const call of calls) {
      const body = await rpc(handler, 'tools/call', { name: call.name, arguments: call.args });
      assert.equal(body.result?.isError, undefined, `${role} deve acessar ${call.name}`);
    }
  }

  for (const role of ['operator'] as const) {
    const { services } = servicesForTables(role);
    const handler = handlerFor(services);
    for (const call of calls) {
      const body = await rpc(handler, 'tools/call', { name: call.name, arguments: call.args });
      assert.equal(body.result?.isError, true, `${role} não deve acessar ${call.name}`);
      const payload = toolPayload(body) as { error?: { code?: string } };
      assert.equal(payload.error?.code, 'FORBIDDEN');
    }

    // Papel forjado no argumento não vira autoridade.
    const forged = await rpc(handler, 'tools/call', {
      name: 'list_tables',
      arguments: { eventId: NATAL_2026, userId: 'forged', role: 'owner' },
    });
    assert.equal(forged.result?.isError, true);
  }
});

test('mcp: Mesas devolve mapa, filtros, resumo e DTOs sem dados privados', async () => {
  const { services } = servicesForTables('admin');
  const handler = handlerFor(services);

  const listBody = await rpc(handler, 'tools/call', {
    name: 'list_tables',
    arguments: { eventId: NATAL_2026 },
  });
  const list = toolPayload(listBody) as unknown as Array<Record<string, unknown>>;
  assert.equal(Array.isArray(list), true);
  assert.equal(list.length, 1);
  assert.equal(list[0]?.tableNumber, 1);
  const listAllBody = await rpc(handler, 'tools/call', {
    name: 'list_tables',
    arguments: { eventId: NATAL_2026, includeInactive: true },
  });
  const listAll = toolPayload(listAllBody) as unknown as Array<Record<string, unknown>>;
  assert.equal(listAll.length, 2);
  assert.equal(listAll.some((table) => table.active === false), true);

  const mapBody = await rpc(handler, 'tools/call', {
    name: 'get_table_map',
    arguments: { eventId: NATAL_2026 },
  });
  const map = toolPayload(mapBody) as {
    tables: Array<Record<string, unknown>>;
    summary: Record<string, number>;
  };
  assert.equal(map.tables.length, 2);
  assert.equal(map.tables.some((table) => table.active === false), true);
  assert.equal(map.tables[0]?.positionX, 0.25);
  assert.equal(map.tables[0]?.positionY, 0.75);
  assert.equal(map.tables[0]?.rotation, 90);
  assert.deepEqual(map.summary, {
    tableCount: 2,
    activeTableCount: 1,
    totalCapacity: 4,
    assignedPeople: 4,
    availableSeats: 0,
  });

  const checkedBody = await rpc(handler, 'tools/call', {
    name: 'list_table_assignments',
    arguments: { eventId: NATAL_2026, checkedIn: true },
  });
  const checked = toolPayload(checkedBody) as unknown as Array<Record<string, unknown>>;
  assert.equal(checked.length, 1);
  assert.equal(checked[0]?.reservationId, RESERVATION_1_ID);
  assert.ok(checked[0]?.checkedInAt);

  const limitBody = await rpc(handler, 'tools/call', {
    name: 'list_table_assignments',
    arguments: { eventId: NATAL_2026, limit: 1 },
  });
  const limited = toolPayload(limitBody) as unknown as Array<Record<string, unknown>>;
  assert.equal(limited.length, 1);

  const invalidLimit = await rpc(handler, 'tools/call', {
    name: 'list_table_assignments',
    arguments: { eventId: NATAL_2026, limit: 101 },
  });
  assert.equal(invalidLimit.result?.isError, true);

  const assignmentBody = await rpc(handler, 'tools/call', {
    name: 'get_reservation_table_assignment',
    arguments: { reservationId: RESERVATION_1_ID },
  });
  const assignment = toolPayload(assignmentBody) as {
    assignment: Record<string, unknown>;
    table: Record<string, unknown>;
  };
  assert.equal(assignment.assignment.reservationId, RESERVATION_1_ID);
  assert.equal('checkedInAt' in assignment.assignment, true);
  assert.equal(assignment.table.id, TABLE_1_ID);
  assert.equal(assignment.table.tableNumber, 1);

  const nullBody = await rpc(handler, 'tools/call', {
    name: 'get_reservation_table_assignment',
    arguments: { reservationId: RESERVATION_UNASSIGNED_ID },
  });
  assert.equal(nullBody.result?.isError, undefined);
  assert.equal(nullBody.result?.content?.[0]?.text, 'null');

  const missingReservationBody = await rpc(handler, 'tools/call', {
    name: 'get_reservation_table_assignment',
    arguments: { reservationId: RESERVATION_MISSING_ID },
  });
  assert.equal(missingReservationBody.result?.isError, true);
  const missingReservation = toolPayload(missingReservationBody) as {
    error?: { code?: string; message?: string };
  };
  assert.equal(missingReservation.error?.code, 'NOT_FOUND');
  assert.equal(String(missingReservation.error?.message).toLowerCase().includes('stack'), false);

  const missingBody = await rpc(handler, 'tools/call', {
    name: 'list_tables',
    arguments: { eventId: MISSING_EVENT },
  });
  assert.equal(missingBody.result?.isError, true);
  const missing = toolPayload(missingBody) as { error?: { code?: string; message?: string } };
  assert.equal(missing.error?.code, 'NOT_FOUND');
  assert.equal('supabase' in missing.error!, false);
  assert.equal(String(missing.error?.message).toLowerCase().includes('stack'), false);

  const serialized = JSON.stringify({ listAll, map, checked, assignment });
  for (const forbidden of [
    'phone',
    'notes',
    'payments',
    'totalCents',
    'paidCents',
    'balanceCents',
    'sourceFile',
    'assignedByUserId',
    'assignedByEmployeeId',
    'checkedInByUserId',
    'checkedInByEmployeeId',
    'createdAt',
    'updatedAt',
    'emp-secret',
    'user-secret',
  ]) {
    assert.equal(serialized.includes(forbidden), false, `dado proibido no MCP: ${forbidden}`);
  }
  const keys = collectKeys({ listAll, map, checked, assignment });
  for (const forbiddenKey of [
    'phone',
    'notes',
    'payments',
    'totalCents',
    'assignedByEmployeeId',
    'assignedByUserId',
    'checkedInByEmployeeId',
    'checkedInByUserId',
  ]) {
    assert.equal(keys.has(forbiddenKey), false, `chave proibida no DTO MCP: ${forbiddenKey}`);
  }
});

test('mcp: ferramentas de Mesas são somente leitura e não alteram dados', async () => {
  const { services, fake } = servicesForTables('admin');
  const handler = handlerFor(services);
  const before = JSON.stringify({
    tables: fake.state.tables,
    assignments: fake.state.assignments,
  });

  const calls = [
    { name: 'list_tables', arguments: { eventId: NATAL_2026 } },
    { name: 'get_table_map', arguments: { eventId: NATAL_2026 } },
    { name: 'list_table_assignments', arguments: { eventId: NATAL_2026 } },
    {
      name: 'get_reservation_table_assignment',
      arguments: { reservationId: RESERVATION_2_ID },
    },
  ];
  for (const call of calls) {
    const body = await rpc(handler, 'tools/call', call);
    assert.equal(body.result?.isError, undefined);
  }

  const after = JSON.stringify({
    tables: fake.state.tables,
    assignments: fake.state.assignments,
  });
  assert.equal(after, before);
  assert.deepEqual(Object.keys(fake.repository).sort(), [
    'getReservationAssignment',
    'getTableMap',
    'listAssignments',
    'listTables',
  ]);
});

test('mcp: fábrica sem AuthInfo falha fechado', () => {
  assert.throws(() => createEventMcpServer());
});
