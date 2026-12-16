import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../lib/store/json-store.ts';
import { JsonTablesRepository } from '../lib/store/json-tables-repository.ts';
import {
  createTablesService,
  type TableService,
} from '../lib/application/tables/index.ts';
import { createPrincipal } from '../lib/application/access/principal.ts';
import { authorizationFailure } from '../lib/api.ts';
import { csrfTokenForSession } from '../lib/security/csrf.ts';
import {
  tablesManageOptions,
  tablesReadOptions,
} from '../lib/api/tables/options.ts';
import {
  assignReservationRoute,
  checkInReservationRoute,
  createTableRoute,
  getTableDetailRoute,
  getTableMapRoute,
  listTablesRoute,
  saveTableLayoutRoute,
  unassignReservationRoute,
  updateTableRoute,
} from '../lib/api/tables/handlers.ts';
import {
  buildReservationTableLookup,
  clampDragPosition,
  countTableStatuses,
  filterTables,
  listAssignableReservations,
  operationalTableEvents,
  planAutoLayout,
  pointerToNormalizedPosition,
  previewOccupancy,
  sortTables,
  type AssignableReservationOption,
} from '../lib/ui/table-view-model.ts';
import {
  applyLayoutPreview,
  initialLayoutDraftState,
  layoutDraftReducer,
} from '../lib/ui/table-layout-state.ts';
import type {
  TableAssignmentDTO,
  TableMapDTO,
  TableMapTableDTO,
} from '../lib/application/tables/dto.ts';
import type { ReservationRecord, EventRecord } from '../lib/domain/types.ts';

const NATAL_2026 = '11111111-1111-4111-8111-111111111111';
const REVEILLON_2026 = '22222222-2222-4222-8222-222222222222';
const LEANDRO = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000006';
const STORE_ACTOR = { employeeId: LEANDRO, label: 'Leandro' };
const STRONG_SECRET = 'c0f4a9d8e2b7g1h6j3k5m8n2p4q7s9t1u3v5w7x9y2z4A6B8C0D2E4F6G8H0';
const ENV_KEYS = [
  'DATA_FILE',
  'APP_SESSION_SECRET',
  'NODE_ENV',
  'APP_ACCESS_PIN',
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
] as const;

function saveEnv(): Record<string, string | undefined> {
  const previous: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) previous[key] = process.env[key];
  return previous;
}

function setEnv(key: string, value: string | undefined) {
  const env = process.env as Record<string, string | undefined>;
  if (value === undefined) delete env[key];
  else env[key] = value;
}

function restoreEnv(previous: Record<string, string | undefined>) {
  for (const key of ENV_KEYS) {
    setEnv(key, previous[key]);
  }
}

async function withApiEnv<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-tables-api-'));
  const previous = saveEnv();
  process.env.DATA_FILE = path.join(dir, 'db.json');
  process.env.APP_SESSION_SECRET = STRONG_SECRET;
  setEnv('NODE_ENV', 'test');
  delete process.env.APP_ACCESS_PIN;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  try {
    return await run(dir);
  } finally {
    restoreEnv(previous);
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function demoRequest(
  routePath: string,
  options: { method?: string; body?: unknown; csrf?: boolean } = {},
): Promise<Request> {
  const method = options.method ?? 'GET';
  const headers = new Headers();
  if (options.body !== undefined) headers.set('content-type', 'application/json');
  if (method !== 'GET') {
    headers.set('origin', 'http://localhost:3000');
    if (options.csrf !== false) {
      const token = await csrfTokenForSession('demo-local');
      headers.set('cookie', `radisson_csrf=${token}`);
      headers.set('x-csrf-token', token);
    }
  }
  return new Request(`http://localhost:3000${routePath}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

async function jsonBody(response: Response): Promise<Record<string, any>> {
  return (await response.json()) as Record<string, any>;
}

async function createReservation(
  store: JsonStore,
  overrides: {
    eventId?: string;
    guestName?: string;
    adults?: number;
    children?: number;
    courtesy?: number;
    bookingCode?: string;
  } = {},
): Promise<ReservationRecord> {
  return store.createReservation(
    {
      eventId: overrides.eventId ?? NATAL_2026,
      employeeId: LEANDRO,
      guestName: overrides.guestName ?? 'Hóspede API',
      phone: '(41) 99999-0000',
      bookingCode: overrides.bookingCode ?? 'API-001',
      stay: false,
      adults: overrides.adults ?? 2,
      children: overrides.children ?? 0,
      courtesy: overrides.courtesy ?? 0,
      notes: 'nota privada que não deve sair na API',
      initialPaymentCents: 0,
      paymentMethod: 'pix',
      paidAt: '2026-12-01',
      statusOverride: null,
      statusOverrideReason: null,
    },
    STORE_ACTOR,
  );
}

function assignmentDto(
  overrides: Partial<TableAssignmentDTO> & {
    reservation?: Partial<TableAssignmentDTO['reservation']>;
  } = {},
): TableAssignmentDTO {
  const base: TableAssignmentDTO = {
    id: 'aaaaaaaa-0000-4000-8000-000000000010',
    eventId: NATAL_2026,
    tableId: 'bbbbbbbb-0000-4000-8000-000000000010',
    reservationId: 'cccccccc-0000-4000-8000-000000000010',
    assignedAt: '2026-12-01T12:00:00.000Z',
    assignedByEmployeeId: null,
    assignedByUserId: 'user-admin',
    checkedInAt: null,
    checkedInByEmployeeId: null,
    checkedInByUserId: null,
    reservation: {
      id: 'cccccccc-0000-4000-8000-000000000010',
      eventId: NATAL_2026,
      guestName: 'Maria da Silva',
      bookingCode: 'RES-123',
      adults: 2,
      children: 1,
      courtesy: 0,
      totalGuests: 3,
      waitlist: false,
      canceledAt: null,
      assignable: true,
    },
  };
  return {
    ...base,
    ...overrides,
    reservation: { ...base.reservation, ...(overrides.reservation ?? {}) },
  };
}

function tableDto(
  overrides: Partial<TableMapTableDTO> = {},
): TableMapTableDTO {
  const base: TableMapTableDTO = {
    id: 'bbbbbbbb-0000-4000-8000-000000000001',
    eventId: NATAL_2026,
    tableNumber: 1,
    tableType: 'four',
    capacity: 4,
    positionX: 0.25,
    positionY: 0.5,
    rotation: 0,
    active: true,
    occupancy: {
      capacity: 4,
      assignedPeople: 3,
      availableSeats: 1,
      status: 'partial',
    },
    assignments: [],
    createdAt: '2026-12-01T12:00:00.000Z',
    updatedAt: '2026-12-01T12:00:00.000Z',
  };
  return { ...base, ...overrides };
}

test('API mesas: sessão, CSRF, IDs, validação de layout, capacidade e DTO sem dados privados', async () => {
  await withApiEnv(async () => {
    const store = new JsonStore();
    const reservation1 = await createReservation(store, {
      guestName: 'Reserva API 1',
      adults: 2,
      bookingCode: 'API-001',
    });
    const reservation2 = await createReservation(store, {
      guestName: 'Reserva API 2',
      adults: 3,
      bookingCode: 'API-002',
    });

    // IDs e query obrigatórios.
    const missingEvent = await listTablesRoute(
      await demoRequest('/api/tables'),
    );
    assert.equal(missingEvent.status, 400);
    assert.equal((await jsonBody(missingEvent)).code, 'INVALID_INPUT');

    const invalidEvent = await listTablesRoute(
      await demoRequest('/api/tables?eventId=nao-e-uuid'),
    );
    assert.equal(invalidEvent.status, 400);
    assert.equal((await jsonBody(invalidEvent)).code, 'INVALID_INPUT');

    // CSRF obrigatório em mutações.
    const createPayload = {
      eventId: NATAL_2026,
      tableNumber: 1,
      tableType: 'four',
      capacity: 4,
      positionX: 0.3,
      positionY: 0.4,
      rotation: 0,
    };
    const withoutCsrf = await createTableRoute(
      await demoRequest('/api/tables', {
        method: 'POST',
        body: createPayload,
        csrf: false,
      }),
    );
    assert.equal(withoutCsrf.status, 403);

    // Payload desconhecido (userId/role) é rejeitado.
    const massAssignment = await createTableRoute(
      await demoRequest('/api/tables', {
        method: 'POST',
        body: { ...createPayload, userId: 'forjado', role: 'owner' },
      }),
    );
    assert.equal(massAssignment.status, 422);

    // Criação válida devolve DTO.
    const createdResponse = await createTableRoute(
      await demoRequest('/api/tables', { method: 'POST', body: createPayload }),
    );
    assert.equal(createdResponse.status, 201);
    assert.equal(createdResponse.headers.get('cache-control'), 'no-store');
    const createdBody = await jsonBody(createdResponse);
    const tableId = createdBody.table.id as string;
    assert.ok(tableId);
    assert.equal(createdBody.table.occupancy.status, 'available');
    assert.equal(createdBody.table.occupancy.capacity, 4);
    assert.equal('phone' in createdBody.table, false);
    assert.equal('notes' in createdBody.table, false);

    // Listagem e mapa.
    const listResponse = await listTablesRoute(
      await demoRequest(`/api/tables?eventId=${NATAL_2026}`),
    );
    assert.equal(listResponse.status, 200);
    const listBody = await jsonBody(listResponse);
    assert.equal(listBody.tables.length, 1);
    assert.equal(listBody.summary.activeTableCount, 1);
    assert.equal(listBody.summary.availableTableCount, 1);

    const mapResponse = await getTableMapRoute(
      await demoRequest(`/api/tables/map?eventId=${NATAL_2026}`),
    );
    assert.equal(mapResponse.status, 200);
    const mapBody = await jsonBody(mapResponse);
    assert.equal(mapBody.tables.length, 1);
    assert.equal(mapBody.tables[0].assignments.length, 0);

    const badDetailId = await getTableDetailRoute(
      await demoRequest(`/api/tables/not-a-uuid?eventId=${NATAL_2026}`),
      'not-a-uuid',
    );
    assert.equal(badDetailId.status, 400);
    const missingDetail = await getTableDetailRoute(
      await demoRequest(`/api/tables/00000000-0000-4000-8000-000000000099?eventId=${NATAL_2026}`),
      '00000000-0000-4000-8000-000000000099',
    );
    assert.equal(missingDetail.status, 404);
    assert.equal((await jsonBody(missingDetail)).code, 'TABLE_NOT_FOUND');
    const detailResponse = await getTableDetailRoute(
      await demoRequest(`/api/tables/${tableId}?eventId=${NATAL_2026}`),
      tableId,
    );
    assert.equal(detailResponse.status, 200);
    assert.equal((await jsonBody(detailResponse)).table.id, tableId);

    // Layout inválido (fora de 0..1) e falta de item.
    const invalidLayout = await saveTableLayoutRoute(
      await demoRequest('/api/tables/layout', {
        method: 'PATCH',
        body: {
          eventId: NATAL_2026,
          items: [{ tableId, positionX: 1.5, positionY: 0.5, rotation: 0 }],
        },
      }),
    );
    assert.equal(invalidLayout.status, 422);
    const validLayout = await saveTableLayoutRoute(
      await demoRequest('/api/tables/layout', {
        method: 'PATCH',
        body: {
          eventId: NATAL_2026,
          items: [{ tableId, positionX: 0.7, positionY: 0.2, rotation: 90 }],
        },
      }),
    );
    assert.equal(validLayout.status, 200);
    assert.equal((await jsonBody(validLayout)).updatedCount, 1);

    // Atribuição e DTO mínimo da reserva.
    const assignResponse = await assignReservationRoute(
      await demoRequest('/api/tables/assign', {
        method: 'POST',
        body: { reservationId: reservation1.id, tableId },
      }),
    );
    assert.equal(assignResponse.status, 200);
    const assigned = await jsonBody(assignResponse);
    assert.equal(assigned.table.occupancy.assignedPeople, 2);
    assert.equal(assigned.table.occupancy.status, 'partial');
    assert.equal(assigned.previousTableId, null);
    assert.equal(assigned.assignment.reservation.totalGuests, 2);
    assert.equal('phone' in assigned.assignment.reservation, false);
    assert.equal('notes' in assigned.assignment.reservation, false);
    assert.equal('totalCents' in assigned.assignment.reservation, false);

    // Capacidade excedida: não altera a ocupação persistida.
    const capacityResponse = await assignReservationRoute(
      await demoRequest('/api/tables/assign', {
        method: 'POST',
        body: { reservationId: reservation2.id, tableId },
      }),
    );
    assert.equal(capacityResponse.status, 409);
    assert.equal((await jsonBody(capacityResponse)).code, 'TABLE_CAPACITY_EXCEEDED');
    const mapAfterCapacity = await jsonBody(
      await getTableMapRoute(await demoRequest(`/api/tables/map?eventId=${NATAL_2026}`)),
    );
    assert.equal(mapAfterCapacity.tables[0].occupancy.assignedPeople, 2);
    assert.equal(mapAfterCapacity.tables[0].assignments.length, 1);

    // Check-in idempotente e sem alterar ocupação.
    const checkInResponse = await checkInReservationRoute(
      await demoRequest('/api/tables/check-in', {
        method: 'POST',
        body: { reservationId: reservation1.id, eventId: NATAL_2026 },
      }),
    );
    assert.equal(checkInResponse.status, 200);
    const checkInBody = await jsonBody(checkInResponse);
    assert.equal(checkInBody.alreadyCheckedIn, false);
    assert.ok(checkInBody.assignment.checkedInAt);
    const repeatedCheckIn = await jsonBody(
      await checkInReservationRoute(
        await demoRequest('/api/tables/check-in', {
          method: 'POST',
          body: { reservationId: reservation1.id, eventId: NATAL_2026 },
        }),
      ),
    );
    assert.equal(repeatedCheckIn.alreadyCheckedIn, true);

    // Reatribuição transacional para outra mesa.
    const table2Response = await createTableRoute(
      await demoRequest('/api/tables', {
        method: 'POST',
        body: { ...createPayload, tableNumber: 2, tableType: 'two', capacity: 2 },
      }),
    );
    assert.equal(table2Response.status, 201);
    const table2Id = (await jsonBody(table2Response)).table.id as string;
    const moveResponse = await assignReservationRoute(
      await demoRequest('/api/tables/assign', {
        method: 'POST',
        body: { reservationId: reservation1.id, tableId: table2Id },
      }),
    );
    assert.equal(moveResponse.status, 200);
    assert.equal((await jsonBody(moveResponse)).previousTableId, tableId);
    const mapAfterMove = await jsonBody(
      await getTableMapRoute(await demoRequest(`/api/tables/map?eventId=${NATAL_2026}`)),
    );
    const firstTable = mapAfterMove.tables.find((item: any) => item.id === tableId);
    const secondTable = mapAfterMove.tables.find((item: any) => item.id === table2Id);
    assert.equal(firstTable.occupancy.assignedPeople, 0);
    assert.equal(secondTable.occupancy.assignedPeople, 2);

    // Desativação bloqueada com atribuição e permitida sem atribuição.
    const blockedDeactivate = await updateTableRoute(
      await demoRequest(`/api/tables/${table2Id}`, {
        method: 'PATCH',
        body: { eventId: NATAL_2026, active: false },
      }),
      table2Id,
    );
    assert.equal(blockedDeactivate.status, 409);
    assert.equal((await jsonBody(blockedDeactivate)).code, 'TABLE_HAS_ASSIGNMENTS');

    const unassignResponse = await unassignReservationRoute(
      await demoRequest('/api/tables/unassign', {
        method: 'POST',
        body: { reservationId: reservation1.id, eventId: NATAL_2026 },
      }),
    );
    assert.equal(unassignResponse.status, 200);
    assert.equal((await jsonBody(unassignResponse)).removed, true);

    const deactivateResponse = await updateTableRoute(
      await demoRequest(`/api/tables/${table2Id}`, {
        method: 'PATCH',
        body: { eventId: NATAL_2026, active: false },
      }),
      table2Id,
    );
    assert.equal(deactivateResponse.status, 200);
    assert.equal((await jsonBody(deactivateResponse)).table.active, false);
  });
});

test('API mesas: sem sessão em produção é 401 e papéis seguem a matriz central', () => {
  const readOptions = tablesReadOptions('test:read', 30);
  const manageOptions = tablesManageOptions('test:manage', 30);
  assert.equal(readOptions.permission, 'tables.view');
  assert.equal(manageOptions.permission, 'tables.manage');
  assert.equal(readOptions.auth, 'required');
  assert.equal(manageOptions.auth, 'required');

  const operator = {
    method: 'supabase' as const,
    userId: 'user-1',
    sessionId: 'user-1',
    role: 'operator' as const,
  };
  for (const role of ['owner', 'admin', 'eventos'] as const) {
    const identity = { ...operator, userId: `user-${role}`, role };
    assert.equal(authorizationFailure(identity, readOptions), null, `${role} deve ler mesas`);
    assert.equal(authorizationFailure(identity, manageOptions), null, `${role} deve gerenciar mesas`);
  }
  assert.equal(authorizationFailure(operator, readOptions)?.status, 403);
  assert.equal(authorizationFailure(operator, manageOptions)?.status, 403);
  assert.equal(authorizationFailure(null, readOptions)?.status, 401);
  assert.equal(authorizationFailure(null, manageOptions)?.status, 401);
});

test('API mesas: rota de leitura sem sessão em produção devolve 401', async () => {
  const previous = saveEnv();
  setEnv('NODE_ENV', 'production');
  delete process.env.APP_ACCESS_PIN;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  try {
    const request = new Request(`http://localhost:3000/api/tables?eventId=${NATAL_2026}`, {
      method: 'GET',
    });
    const response = await listTablesRoute(request);
    assert.equal(response.status, 401);
  } finally {
    restoreEnv(previous);
  }
});

test('UI helpers: filtros, ordenação, distribuição, posição e estados vazios', () => {
  const table1 = tableDto({
    id: 'bbbbbbbb-0000-4000-8000-000000000001',
    tableNumber: 1,
    tableType: 'four',
    capacity: 4,
    positionX: 0.2,
    positionY: 0.3,
    occupancy: { capacity: 4, assignedPeople: 3, availableSeats: 1, status: 'partial' },
    assignments: [assignmentDto()],
  });
  const table2 = tableDto({
    id: 'bbbbbbbb-0000-4000-8000-000000000002',
    tableNumber: 2,
    tableType: 'two',
    capacity: 2,
    positionX: 0.8,
    positionY: 0.7,
    occupancy: { capacity: 2, assignedPeople: 2, availableSeats: 0, status: 'full' },
    assignments: [],
  });
  const table3 = tableDto({
    id: 'bbbbbbbb-0000-4000-8000-000000000003',
    tableNumber: 3,
    tableType: 'large',
    capacity: 8,
    active: false,
    occupancy: { capacity: 8, assignedPeople: 0, availableSeats: 8, status: 'available' },
    assignments: [],
  });
  const table4 = tableDto({
    id: 'bbbbbbbb-0000-4000-8000-000000000004',
    tableNumber: 4,
    tableType: 'large',
    capacity: 6,
    occupancy: { capacity: 6, assignedPeople: 0, availableSeats: 6, status: 'available' },
    assignments: [],
  });
  const tables = [table1, table2, table3, table4];

  // Filtros por estado, tipo e busca por número/nome/código.
  assert.deepEqual(
    filterTables(tables, { status: 'all', type: 'all', search: '' }).map((t) => t.tableNumber),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    filterTables(tables, { status: 'available', type: 'all', search: '' }).map((t) => t.tableNumber),
    [4],
  );
  assert.deepEqual(
    filterTables(tables, { status: 'all', type: 'two', search: '' }).map((t) => t.tableNumber),
    [2],
  );
  assert.deepEqual(
    filterTables(tables, { status: 'all', type: 'all', search: 'maria' }).map((t) => t.tableNumber),
    [1],
  );
  assert.deepEqual(
    filterTables(tables, { status: 'all', type: 'all', search: 'res-123' }).map((t) => t.tableNumber),
    [1],
  );
  assert.deepEqual(
    filterTables(tables, { status: 'all', type: 'all', search: '4' }).map((t) => t.tableNumber),
    [4],
  );
  assert.equal(filterTables(tables, { status: 'full', type: 'two', search: 'x' }).length, 0);

  // Ordenação por número, ocupação e capacidade.
  assert.deepEqual(
    sortTables(tables, 'occupancy', 'desc').map((t) => t.occupancy.assignedPeople),
    [3, 2, 0, 0],
  );
  assert.deepEqual(
    sortTables(tables, 'capacity', 'desc').map((t) => t.capacity),
    [8, 6, 4, 2],
  );
  assert.deepEqual(
    sortTables(tables, 'number', 'desc').map((t) => t.tableNumber),
    [4, 3, 2, 1],
  );

  // Contagem e estado vazio.
  assert.deepEqual(countTableStatuses(tables), { active: 3, available: 1, partial: 1, full: 1 });
  assert.deepEqual(countTableStatuses([]), { active: 0, available: 0, partial: 0, full: 0 });

  // Distribuição automática: apenas ativas, ordenadas, dentro de 0..1 e sem sobreposição.
  const layout = planAutoLayout(tables);
  assert.deepEqual(layout.map((item) => item.tableNumber), [1, 2, 4]);
  for (const item of layout) {
    assert.ok(item.positionX >= 0 && item.positionX <= 1);
    assert.ok(item.positionY >= 0 && item.positionY <= 1);
  }
  const unique = new Set(layout.map((item) => `${item.positionX}:${item.positionY}`));
  assert.equal(unique.size, layout.length);
  for (let i = 0; i < layout.length; i += 1) {
    for (let j = i + 1; j < layout.length; j += 1) {
      const distance = Math.hypot(
        layout[i].positionX - layout[j].positionX,
        layout[i].positionY - layout[j].positionY,
      );
      assert.ok(distance > 0.15, 'mesas não devem ficar sobrepostas');
    }
  }
  assert.deepEqual(planAutoLayout([]), []);

  // Normalização de posição para arrastar e controles de teclado.
  assert.deepEqual(clampDragPosition(-1, 2), { positionX: 0.04, positionY: 0.96 });
  assert.deepEqual(
    pointerToNormalizedPosition(150, 100, { left: 100, top: 0, width: 200, height: 100 }),
    { positionX: 0.25, positionY: 0.96 },
  );
  assert.deepEqual(
    pointerToNormalizedPosition(0, 0, { left: 0, top: 0, width: 0, height: 0 }),
    { positionX: 0.5, positionY: 0.5 },
  );

  // Pré-visualização de ocupação usa a regra de domínio (cortesias somam).
  const preview = previewOccupancy(table4, 5);
  assert.equal(preview.assignedPeople, 5);
  assert.equal(preview.availableSeats, 1);
  assert.equal(preview.status, 'partial');
});

test('UI helpers: reservas atribuíveis, lookup de mesa e eventos operacionais', () => {
  const reservations = [
    {
      id: 'cccccccc-0000-4000-8000-000000000001',
      eventId: NATAL_2026,
      guestName: 'Ana Atribuível',
      bookingCode: 'RES-1',
      adults: 2,
      children: 1,
      courtesy: 1,
      waitlist: false,
      canceledAt: null,
    },
    {
      id: 'cccccccc-0000-4000-8000-000000000002',
      eventId: NATAL_2026,
      guestName: 'Cancelada',
      bookingCode: 'RES-2',
      adults: 2,
      children: 0,
      courtesy: 0,
      waitlist: false,
      canceledAt: '2026-12-01T10:00:00.000Z',
    },
    {
      id: 'cccccccc-0000-4000-8000-000000000003',
      eventId: NATAL_2026,
      guestName: 'Lista de espera',
      bookingCode: 'RES-3',
      adults: 1,
      children: 0,
      courtesy: 0,
      waitlist: true,
      canceledAt: null,
    },
    {
      id: 'cccccccc-0000-4000-8000-000000000004',
      eventId: REVEILLON_2026,
      guestName: 'Outra edição',
      bookingCode: 'RES-4',
      adults: 1,
      children: 0,
      courtesy: 0,
      waitlist: false,
      canceledAt: null,
    },
    {
      id: 'cccccccc-0000-4000-8000-000000000005',
      eventId: NATAL_2026,
      guestName: 'Sem pessoas',
      bookingCode: 'RES-5',
      adults: 0,
      children: 0,
      courtesy: 0,
      waitlist: false,
      canceledAt: null,
    },
  ];
  const options = listAssignableReservations(reservations, { eventId: NATAL_2026 });
  assert.deepEqual(options.map((item) => item.id), ['cccccccc-0000-4000-8000-000000000001']);
  assert.equal(options[0].totalGuests, 4);
  assert.equal(
    listAssignableReservations(reservations, {
      eventId: NATAL_2026,
      assignedReservationIds: new Set(['cccccccc-0000-4000-8000-000000000001']),
    }).length,
    0,
  );
  assert.equal(
    listAssignableReservations(reservations, { eventId: NATAL_2026, search: 'res-1' }).length,
    1,
  );
  assert.equal(
    listAssignableReservations(reservations, { eventId: NATAL_2026, search: 'inexistente' }).length,
    0,
  );

  const map: TableMapDTO = {
    eventId: NATAL_2026,
    tables: [
      tableDto({
        id: 'bbbbbbbb-0000-4000-8000-000000000050',
        tableNumber: 7,
        assignments: [assignmentDto({ tableId: 'bbbbbbbb-0000-4000-8000-000000000050' })],
      }),
    ],
    summary: {
      tableCount: 1,
      activeTableCount: 1,
      totalCapacity: 4,
      assignedPeople: 3,
      availableSeats: 1,
    },
  };
  const lookup = buildReservationTableLookup([map]);
  assert.deepEqual(lookup['cccccccc-0000-4000-8000-000000000010'], {
    tableId: 'bbbbbbbb-0000-4000-8000-000000000050',
    eventId: NATAL_2026,
    tableNumber: 7,
  });

  const events: EventRecord[] = [
    {
      id: NATAL_2026,
      slug: 'natal-2026',
      name: 'Natal',
      eventDate: '2026-12-24',
      adultPriceCents: 100,
      childPriceCents: 50,
      createdAt: '2026-11-01T12:00:00.000Z',
      status: 'open',
      isCurrentPeriod: true,
      editionYear: 2026,
    },
    {
      id: REVEILLON_2026,
      slug: 'reveillon-2026',
      name: 'Réveillon',
      eventDate: '2026-12-31',
      adultPriceCents: 100,
      childPriceCents: 50,
      createdAt: '2026-11-01T12:00:00.000Z',
      status: 'closed',
      isCurrentPeriod: true,
      editionYear: 2026,
    },
    {
      id: '66666666-6666-4666-8666-000000000001',
      slug: 'natal-2025',
      name: 'Natal',
      eventDate: '',
      adultPriceCents: 100,
      childPriceCents: 50,
      createdAt: '2026-11-01T12:00:00.000Z',
      status: 'archived',
      isCurrentPeriod: false,
      editionYear: 2025,
    },
  ];
  assert.deepEqual(
    operationalTableEvents(events).map((event) => event.id),
    [NATAL_2026],
  );
});

test('UI/serviço: reversão visual do layout e fluxo de atribuição, troca, desasignação e check-in', async () => {
  // Reversão visual: preview é descartado quando o salvamento falha.
  const tables = [tableDto({ id: 't1', positionX: 0.2, positionY: 0.3, rotation: 0 })];
  let state = layoutDraftReducer(initialLayoutDraftState, {
    type: 'saving',
    items: [{ tableId: 't1', positionX: 0.8, positionY: 0.7, rotation: 45 }],
  });
  assert.equal(state.status, 'saving');
  assert.equal(applyLayoutPreview(tables, state.preview)[0].positionX, 0.8);
  state = layoutDraftReducer(state, { type: 'failed', message: 'Erro de rede' });
  assert.equal(state.status, 'error');
  assert.equal(state.preview, null);
  assert.equal(applyLayoutPreview(tables, state.preview)[0].positionX, 0.2);
  state = layoutDraftReducer(state, { type: 'saved' });
  assert.equal(state.status, 'idle');
  assert.equal(state.error, null);

  // Fluxo real pelos serviços de Ficha 03 sobre o repositório JSON.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-tables-flow-'));
  const previous = saveEnv();
  process.env.DATA_FILE = path.join(dir, 'db.json');
  process.env.APP_SESSION_SECRET = STRONG_SECRET;
  setEnv('NODE_ENV', 'test');
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  try {
    const store = new JsonStore();
    const repo = new JsonTablesRepository({
      actor: { userId: 'user-eventos', employeeId: LEANDRO },
    });
    const service: TableService = createTablesService(
      repo,
      createPrincipal({ userId: 'user-eventos', role: 'eventos' }),
    );
    const tableA = await service.createTable({
      eventId: NATAL_2026,
      tableNumber: 1,
      tableType: 'four',
      capacity: 4,
    });
    const tableB = await service.createTable({
      eventId: NATAL_2026,
      tableNumber: 2,
      tableType: 'four',
      capacity: 4,
    });
    const reservation = await createReservation(store, {
      guestName: 'Fluxo UI',
      adults: 2,
      bookingCode: 'UI-001',
    });

    const assigned = await service.assignReservation({
      reservationId: reservation.id,
      tableId: tableA.id,
    });
    assert.equal(assigned.table.occupancy.status, 'partial');
    assert.equal(assigned.previousTableId, null);

    const moved = await service.assignReservation({
      reservationId: reservation.id,
      tableId: tableB.id,
    });
    assert.equal(moved.previousTableId, tableA.id);
    let map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables.find((t) => t.id === tableA.id)?.occupancy.assignedPeople, 0);
    assert.equal(map.tables.find((t) => t.id === tableB.id)?.occupancy.assignedPeople, 2);
    assert.equal(map.tables.find((t) => t.id === tableB.id)?.assignments.length, 1);

    const checked = await service.checkInReservation({
      reservationId: reservation.id,
      eventId: NATAL_2026,
    });
    assert.equal(checked.alreadyCheckedIn, false);
    assert.ok(checked.assignment.checkedInAt);
    map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables.find((t) => t.id === tableB.id)?.occupancy.assignedPeople, 2);

    const secondCheckIn = await service.checkInReservation({
      reservationId: reservation.id,
      eventId: NATAL_2026,
    });
    assert.equal(secondCheckIn.alreadyCheckedIn, true);
    assert.equal(secondCheckIn.assignment.checkedInAt, checked.assignment.checkedInAt);

    const unassigned = await service.unassignReservation({
      reservationId: reservation.id,
      eventId: NATAL_2026,
    });
    assert.equal(unassigned.previousTableId, tableB.id);
    map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables.find((t) => t.id === tableB.id)?.occupancy.assignedPeople, 0);
    assert.equal(map.tables.find((t) => t.id === tableB.id)?.assignments.length, 0);

    // Desligar mesa sem atribuições é permitido.
    const inactive = await service.setTableActive({
      eventId: NATAL_2026,
      tableId: tableB.id,
      active: false,
    });
    assert.equal(inactive.active, false);
  } finally {
    restoreEnv(previous);
    await fs.rm(dir, { recursive: true, force: true });
  }
});
