import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../lib/store/json-store.ts';
import { JsonTablesRepository } from '../lib/store/json-tables-repository.ts';
import { JsonTablesReadRepository } from '../lib/store/json-tables-read-repository.ts';
import { createTablesService } from '../lib/application/tables/index.ts';
import { TableReadService } from '../lib/application/tables/table-read-service.ts';
import { isTableError } from '../lib/application/tables/errors.ts';
import type {
  AssignmentListQuery,
  ReservationAssignmentQuery,
  TableAssignmentReadModel,
  TableListQuery,
  TableMapQuery,
  TableMapReadModel,
  TablesReadRepository,
} from '../lib/application/tables/ports.ts';
import { isEventReadError } from '../lib/application/events/errors.ts';
import { createPrincipal } from '../lib/application/access/principal.ts';
import {
  SupabaseTablesReadRepository,
  createSupabaseTablesReadRepository,
} from '../lib/supabase/tables-read-repository.ts';
import type { TablesRestClient } from '../lib/supabase/tables-repository.ts';
import type { EventTableRecord, TableAssignmentRecord } from '../lib/domain/tables.ts';

const NATAL_2026 = '11111111-1111-4111-8111-111111111111';
const REVEILLON_2026 = '22222222-2222-4222-8222-222222222222';
const MISSING_EVENT = '00000000-0000-4000-8000-000000000099';
const MISSING_RESERVATION = '30000000-0000-4000-8000-000000000099';
const LEANDRO = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000006';
const STORE_ACTOR = { employeeId: LEANDRO, label: 'Leandro' };

type Fixture = {
  dir: string;
  readService: TableReadService;
  service: ReturnType<typeof createTablesService>;
  store: JsonStore;
  repo: JsonTablesRepository;
  r1: { id: string };
  r2: { id: string };
  r3: { id: string };
  r4: { id: string };
  table1: { id: string };
  table2: { id: string };
  table3: { id: string };
  cleanup: () => Promise<void>;
};

async function createFixture(): Promise<Fixture> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-tables-read-'));
  process.env.DATA_FILE = path.join(dir, 'db.json');
  const store = new JsonStore();
  const admin = createPrincipal({ userId: 'user-admin', role: 'admin' });
  const repo = new JsonTablesRepository({
    actor: { userId: 'user-admin', employeeId: LEANDRO },
  });
  const service = createTablesService(repo, admin);

  async function makeReservation(guestName: string, adults: number, children = 0, courtesy = 0) {
    return store.createReservation(
      {
        eventId: NATAL_2026,
        employeeId: LEANDRO,
        guestName,
        phone: '(41) 99999-0000',
        bookingCode: '',
        stay: false,
        adults,
        children,
        courtesy,
        notes: 'nota privada que não pode vazar',
        initialPaymentCents: 0,
        paymentMethod: 'pix',
        paidAt: '2026-12-01',
        statusOverride: null,
        statusOverrideReason: null,
      },
      STORE_ACTOR,
    );
  }

  const r1 = await makeReservation('Hóspede Check-in', 2);
  const r2 = await makeReservation('Hóspede Sem Check-in', 1, 1);
  const r3 = await makeReservation('Hóspede Cortesia', 2, 0, 1);
  const r4 = await makeReservation('Hóspede Sem Mesa', 2);

  const table1 = await service.createTable({
    eventId: NATAL_2026,
    tableNumber: 1,
    tableType: 'four',
    capacity: 4,
  });
  const table2 = await service.createTable({
    eventId: NATAL_2026,
    tableNumber: 2,
    tableType: 'two',
    capacity: 2,
  });
  const table3 = await service.createTable({
    eventId: NATAL_2026,
    tableNumber: 3,
    tableType: 'large',
    capacity: 6,
  });

  await service.assignReservation({ reservationId: r1.id, tableId: table1.id });
  await service.assignReservation({ reservationId: r2.id, tableId: table1.id });
  await service.assignReservation({ reservationId: r3.id, tableId: table3.id });
  await service.checkInReservation({ reservationId: r1.id, eventId: NATAL_2026 });
  await service.setTableActive({ eventId: NATAL_2026, tableId: table2.id, active: false });
  await service.saveLayout({
    eventId: NATAL_2026,
    items: [
      { tableId: table1.id, positionX: 0.25, positionY: 0.75, rotation: 90 },
      { tableId: table3.id, positionX: 0.1, positionY: 0.2, rotation: 45 },
    ],
  });

  return {
    dir,
    readService: new TableReadService(
      new JsonTablesReadRepository(repo),
      admin,
    ),
    service,
    store,
    repo,
    r1,
    r2,
    r3,
    r4,
    table1,
    table2,
    table3,
    cleanup: async () => {
      await fs.rm(dir, { recursive: true, force: true });
      delete process.env.DATA_FILE;
    },
  };
}

async function withFixture<T>(run: (fixture: Fixture) => Promise<T>): Promise<T> {
  const fixture = await createFixture();
  try {
    return await run(fixture);
  } finally {
    await fixture.cleanup();
  }
}

async function expectReadError(operation: () => Promise<unknown>, code: string) {
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(isEventReadError(error), `erro inesperado: ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

function assertNoPrivateFields(value: unknown) {
  const serialized = JSON.stringify(value);
  for (const forbidden of [
    'phone',
    'notes',
    'totalCents',
    'paidCents',
    'balanceCents',
    'payments',
    'sourceFile',
    'assignedByUserId',
    'assignedByEmployeeId',
    'checkedInByUserId',
    'checkedInByEmployeeId',
    'assignedBy',
    'checkedInBy',
    'createdAt',
    'updatedAt',
  ]) {
    assert.equal(serialized.includes(`"${forbidden}"`), false, `campo proibido: ${forbidden}`);
  }
}

test('tables read: owner, admin e eventos consultam; operator recebe FORBIDDEN', async () => {
  await withFixture(async (fixture) => {
    for (const role of ['owner', 'admin', 'eventos'] as const) {
      const service = new TableReadService(
        new JsonTablesReadRepository(fixture.repo),
        createPrincipal({ userId: `user-${role}`, role }),
      );
      const tables = await service.listTables({ eventId: NATAL_2026 });
      assert.equal(tables.length, 2);
      const map = await service.getTableMap({ eventId: NATAL_2026 });
      assert.equal(map.tables.length, 3);
      const assignments = await service.listTableAssignments({ eventId: NATAL_2026 });
      assert.equal(assignments.length, 3);
      const assignment = await service.getReservationTableAssignment({
        reservationId: fixture.r1.id,
      });
      assert.ok(assignment);
    }

    const operator = new TableReadService(
      new JsonTablesReadRepository(fixture.repo),
      createPrincipal({ userId: 'user-operator', role: 'operator' }),
    );
    await expectReadError(() => operator.listTables({ eventId: NATAL_2026 }), 'FORBIDDEN');
    await expectReadError(() => operator.getTableMap({ eventId: NATAL_2026 }), 'FORBIDDEN');
    await expectReadError(
      () => operator.listTableAssignments({ eventId: NATAL_2026 }),
      'FORBIDDEN',
    );
    await expectReadError(
      () => operator.getReservationTableAssignment({ reservationId: fixture.r1.id }),
      'FORBIDDEN',
    );
  });
});

test('tables read: list_tables filtra inativas por padrão e ordena por número', async () => {
  await withFixture(async ({ readService, table1, table2, table3 }) => {
    const active = await readService.listTables({ eventId: NATAL_2026 });
    assert.deepEqual(
      active.map((table) => table.tableNumber),
      [1, 3],
    );
    assert.equal(active.some((table) => table.id === table2.id), false);
    const first = active.find((table) => table.id === table1.id);
    assert.equal(first?.occupancy.assignedPeople, 4);
    assert.equal(first?.occupancy.availableSeats, 0);
    assert.equal(first?.occupancy.status, 'full');
    const third = active.find((table) => table.id === table3.id);
    assert.equal(third?.occupancy.assignedPeople, 3);
    assert.equal(third?.occupancy.availableSeats, 3);
    assert.equal(third?.occupancy.status, 'partial');
    assert.equal('createdAt' in (first ?? {}), false);
    assert.equal('updatedAt' in (first ?? {}), false);

    const all = await readService.listTables({
      eventId: NATAL_2026,
      includeInactive: true,
    });
    assert.deepEqual(
      all.map((table) => table.tableNumber),
      [1, 2, 3],
    );
    assert.equal(all.find((table) => table.id === table2.id)?.active, false);
    assert.equal(all.find((table) => table.id === table2.id)?.occupancy.status, 'available');
    assertNoPrivateFields(all);
  });
});

test('tables read: mapa inclui inativas, posições, rotação, atribuições e resumo', async () => {
  await withFixture(async ({ readService, table1, table2 }) => {
    const map = await readService.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.eventId, NATAL_2026);
    assert.equal(map.tables.length, 3);
    assert.equal(map.tables.some((table) => table.id === table2.id && !table.active), true);

    const first = map.tables.find((table) => table.id === table1.id);
    assert.ok(first);
    assert.equal(first.positionX, 0.25);
    assert.equal(first.positionY, 0.75);
    assert.equal(first.rotation, 90);
    assert.equal(first.assignments.length, 2);
    assert.equal(first.assignments[0]?.reservation.guestName, 'Hóspede Check-in');
    assert.equal(first.assignments[0]?.reservation.totalGuests, 2);
    assert.ok(first.assignments[0]?.checkedInAt);
    assert.equal(first.assignments[1]?.reservation.totalGuests, 2);
    assert.equal(first.assignments[1]?.checkedInAt, null);
    assert.equal(first.occupancy.status, 'full');

    assert.deepEqual(map.summary, {
      tableCount: 3,
      activeTableCount: 2,
      totalCapacity: 10,
      assignedPeople: 7,
      availableSeats: 3,
    });
    assertNoPrivateFields(map);
  });
});

test('tables read: filtros de check-in, mesa, limite e validação 1..100', async () => {
  await withFixture(async ({ readService, table1, r1, r2 }) => {
    const all = await readService.listTableAssignments({ eventId: NATAL_2026 });
    assert.equal(all.length, 3);
    assert.deepEqual(
      all.map((item) => item.assignedAt),
      [...all.map((item) => item.assignedAt)].sort(),
    );

    const checked = await readService.listTableAssignments({
      eventId: NATAL_2026,
      checkedIn: true,
    });
    assert.equal(checked.length, 1);
    assert.equal(checked[0]?.reservationId, r1.id);
    const pending = await readService.listTableAssignments({
      eventId: NATAL_2026,
      checkedIn: false,
    });
    assert.equal(pending.length, 2);
    assert.equal(pending.some((item) => item.reservationId === r1.id), false);
    assert.equal(pending.some((item) => item.reservationId === r2.id), true);

    const byTable = await readService.listTableAssignments({
      eventId: NATAL_2026,
      tableId: table1.id,
    });
    assert.equal(byTable.length, 2);
    assert.equal(byTable.every((item) => item.tableId === table1.id), true);

    const limited = await readService.listTableAssignments({
      eventId: NATAL_2026,
      limit: 1,
    });
    assert.equal(limited.length, 1);

    await expectReadError(
      () => readService.listTableAssignments({ eventId: NATAL_2026, limit: 0 }),
      'INVALID_INPUT',
    );
    await expectReadError(
      () => readService.listTableAssignments({ eventId: NATAL_2026, limit: 101 }),
      'INVALID_INPUT',
    );
    await expectReadError(
      () => readService.listTableAssignments({ eventId: NATAL_2026, userId: 'forjado' }),
      'INVALID_INPUT',
    );
    assertNoPrivateFields(all);
  });
});

test('tables read: serviço nunca devolve mais que o limite mesmo se o repositório ignorar', async () => {
  const baseTable: EventTableRecord = {
    id: '10000000-0000-4000-8000-000000000001',
    eventId: NATAL_2026,
    tableNumber: 1,
    tableType: 'four',
    capacity: 4,
    positionX: 0.5,
    positionY: 0.5,
    rotation: 0,
    active: true,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  };
  const makeAssignment = (index: number): TableAssignmentReadModel => {
    const base: TableAssignmentRecord = {
      id: `20000000-0000-4000-8000-00000000000${index}`,
      eventId: NATAL_2026,
      eventTableId: baseTable.id,
      reservationId: `30000000-0000-4000-8000-00000000000${index}`,
      assignedAt: `2026-12-01T10:0${index}:00.000Z`,
      assignedByEmployeeId: 'secret-employee',
      assignedByUserId: 'secret-user',
      checkedInAt: null,
      checkedInByEmployeeId: null,
      checkedInByUserId: null,
      checkedOutAt: null,
      checkedOutByEmployeeId: null,
      checkedOutByUserId: null,
    };
    return {
      ...base,
      reservation: {
        id: base.reservationId,
        eventId: NATAL_2026,
        guestName: `Hóspede ${index}`,
        bookingCode: `COD${index}`,
        adults: 1,
        children: 0,
        courtesy: 0,
        waitlist: false,
        canceledAt: null,
      },
    };
  };
  const assignments = [makeAssignment(1), makeAssignment(2), makeAssignment(3)];
  const repository: TablesReadRepository = {
    async listTables(_query: TableListQuery) {
      return [baseTable];
    },
    async getTableMap(query: TableMapQuery): Promise<TableMapReadModel> {
      return { eventId: query.eventId, tables: [baseTable], assignments };
    },
    async listAssignments(_query: AssignmentListQuery) {
      return assignments;
    },
    async getReservationAssignment(
      _query: ReservationAssignmentQuery,
    ): Promise<TableAssignmentReadModel | null> {
      return assignments[0] ?? null;
    },
  };
  const service = new TableReadService(
    repository,
    createPrincipal({ userId: 'user-admin', role: 'admin' }),
  );
  const listed = await service.listTableAssignments({ eventId: NATAL_2026, limit: 2 });
  assert.equal(listed.length, 2);
  assert.equal(listed.some((item) => item.reservation.guestName === 'Hóspede 3'), false);
  assert.equal(JSON.stringify(listed).includes('secret-'), false);
});

test('tables read: reserva sem mesa devolve null e reserva atribuída devolve mesa/check-in', async () => {
  await withFixture(async ({ readService, r1, r4, table1 }) => {
    assert.equal(
      await readService.getReservationTableAssignment({ reservationId: r4.id }),
      null,
    );
    const assigned = await readService.getReservationTableAssignment({
      reservationId: r1.id,
    });
    assert.ok(assigned);
    assert.equal(assigned.table.id, table1.id);
    assert.equal(assigned.table.tableNumber, 1);
    assert.equal(assigned.assignment.reservationId, r1.id);
    assert.equal(assigned.assignment.tableId, table1.id);
    assert.equal(assigned.assignment.reservation.guestName, 'Hóspede Check-in');
    assert.equal(assigned.assignment.reservation.totalGuests, 2);
    assert.ok(assigned.assignment.checkedInAt);
    assertNoPrivateFields(assigned);

    await expectReadError(
      () => readService.getReservationTableAssignment({ reservationId: 'not-a-uuid' }),
      'INVALID_INPUT',
    );
    await expectReadError(
      () => readService.getReservationTableAssignment({ reservationId: MISSING_RESERVATION }),
      'NOT_FOUND',
    );
  });
});

test('tables read: edição inexistente devolve NOT_FOUND', async () => {
  await withFixture(async ({ readService }) => {
    await expectReadError(
      () => readService.listTables({ eventId: MISSING_EVENT }),
      'NOT_FOUND',
    );
    await expectReadError(
      () => readService.getTableMap({ eventId: MISSING_EVENT }),
      'NOT_FOUND',
    );
    await expectReadError(
      () => readService.listTableAssignments({ eventId: MISSING_EVENT }),
      'NOT_FOUND',
    );
    await expectReadError(
      () => readService.listTables({ eventId: 'invalido' }),
      'INVALID_INPUT',
    );
  });
});

test('tables read: consultas de leitura não alteram o arquivo JSON', async () => {
  await withFixture(async ({ readService, dir, r1 }) => {
    const file = path.join(dir, 'db.json');
    const before = await fs.readFile(file, 'utf8');
    await readService.listTables({ eventId: NATAL_2026, includeInactive: true });
    await readService.getTableMap({ eventId: NATAL_2026 });
    await readService.listTableAssignments({ eventId: NATAL_2026, limit: 100 });
    await readService.getReservationTableAssignment({ reservationId: r1.id });
    const after = await fs.readFile(file, 'utf8');
    assert.equal(after, before);
  });
});

class FakeTablesRestClient implements TablesRestClient {
  readonly selectCalls: Array<{ table: string; query: string }> = [];
  readonly rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  private readonly rows: Record<string, Array<Record<string, unknown>>>;

  constructor(rows: Record<string, Array<Record<string, unknown>>>) {
    this.rows = rows;
  }

  async select<T>(table: string, query = 'select=*'): Promise<T[]> {
    this.selectCalls.push({ table, query });
    return (this.rows[table] ?? []) as T[];
  }

  async rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    this.rpcCalls.push({ fn, args });
    return { ok: false } as T;
  }

  lastQuery(table: string): string {
    const call = [...this.selectCalls].reverse().find((item) => item.table === table);
    assert.ok(call, `consulta ausente para ${table}`);
    return call.query;
  }
}

const TABLE_ROW = {
  id: '10000000-0000-4000-8000-000000000001',
  event_id: NATAL_2026,
  table_number: 1,
  table_type: 'four',
  capacity: 4,
  position_x: 0.25,
  position_y: 0.75,
  rotation: 90,
  active: true,
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: '2026-12-01T10:00:00.000Z',
};

const INACTIVE_TABLE_ROW = {
  ...TABLE_ROW,
  id: '10000000-0000-4000-8000-000000000002',
  table_number: 2,
  table_type: 'two',
  capacity: 2,
  position_x: 0.5,
  position_y: 0.5,
  rotation: 0,
  active: false,
};

const RESERVATION_ID = '30000000-0000-4000-8000-000000000001';
const ASSIGNMENT_ROW = {
  id: '20000000-0000-4000-8000-000000000001',
  event_id: NATAL_2026,
  event_table_id: TABLE_ROW.id,
  reservation_id: RESERVATION_ID,
  assigned_at: '2026-12-01T11:00:00.000Z',
  assigned_by_employee_id: LEANDRO,
  assigned_by_user_id: 'secret-user',
  checked_in_at: '2026-12-01T12:00:00.000Z',
  checked_in_by_employee_id: LEANDRO,
  checked_in_by_user_id: 'secret-user',
};

const RESERVATION_ROW = {
  id: RESERVATION_ID,
  event_id: NATAL_2026,
  guest_name: 'Hóspede Supabase',
  booking_code: 'SUP1',
  adults_count: 2,
  children_count: 1,
  courtesy_count: 0,
  waitlist: false,
  canceled_at: null,
  phone: '(41) 99999-0000',
  notes: 'privado',
  total_cents: 12345,
};

function supabaseRows() {
  return {
    events: [{ id: NATAL_2026 }],
    event_tables: [TABLE_ROW, INACTIVE_TABLE_ROW],
    table_assignments: [ASSIGNMENT_ROW],
    reservations: [RESERVATION_ROW],
  };
}

test('tables read supabase: colunas mínimas, filtros e mapeamento sem service role', async () => {
  const client = new FakeTablesRestClient(supabaseRows());
  const repo = new SupabaseTablesReadRepository(client);

  const tables = await repo.listTables({ eventId: NATAL_2026, includeInactive: false });
  assert.equal(tables.length, 2);
  assert.equal(client.selectCalls[0]?.table, 'events');
  assert.match(client.selectCalls[0]?.query ?? '', /select=id&id=eq\./);
  const tablesQuery = client.lastQuery('event_tables');
  assert.match(tablesQuery, /select=id,event_id,table_number,table_type,capacity,position_x,position_y,rotation,active,created_at,updated_at/);
  assert.match(tablesQuery, new RegExp(`event_id=eq\\.${NATAL_2026}`));
  assert.match(tablesQuery, /active=eq\.true/);
  assert.match(tablesQuery, /order=table_number\.asc,id\.asc/);

  const all = await repo.listTables({ eventId: NATAL_2026, includeInactive: true });
  assert.equal(all.length, 2);
  const allQuery = client.lastQuery('event_tables');
  assert.equal(allQuery.includes('active=eq.true'), false);
  assert.equal(allQuery.includes('phone'), false);
  assert.equal(allQuery.includes('notes'), false);

  const assignments = await repo.listAssignments({
    eventId: NATAL_2026,
    tableId: TABLE_ROW.id,
    checkedIn: true,
    limit: 7,
  });
  const assignmentsQuery = client.lastQuery('table_assignments');
  assert.match(assignmentsQuery, /select=id,event_id,event_table_id,reservation_id,assigned_at,assigned_by_employee_id,assigned_by_user_id,checked_in_at,checked_in_by_employee_id,checked_in_by_user_id/);
  assert.match(assignmentsQuery, new RegExp(`event_id=eq\\.${NATAL_2026}`));
  assert.match(assignmentsQuery, new RegExp(`event_table_id=eq\\.${TABLE_ROW.id}`));
  assert.match(assignmentsQuery, /checked_in_at=not\.is\.null/);
  assert.match(assignmentsQuery, /limit=7/);
  assert.match(assignmentsQuery, /order=assigned_at\.asc,id\.asc/);
  const reservationQuery = client.lastQuery('reservations');
  assert.match(reservationQuery, /select=id,event_id,guest_name,booking_code,adults_count,children_count,courtesy_count,waitlist,canceled_at/);
  assert.equal(reservationQuery.includes('phone'), false);
  assert.equal(reservationQuery.includes('notes'), false);
  assert.equal(reservationQuery.includes('total_cents'), false);
  assert.equal(assignments.length, 1);
  assert.equal(assignments[0]?.reservation.guestName, 'Hóspede Supabase');
  assert.equal(assignments[0]?.reservation.adults + assignments[0]?.reservation.children, 3);
  assert.equal('phone' in (assignments[0]?.reservation ?? {}), false);
  assert.equal('notes' in (assignments[0]?.reservation ?? {}), false);

  await repo.listAssignments({
    eventId: NATAL_2026,
    checkedIn: false,
  });
  assert.match(client.lastQuery('table_assignments'), /checked_in_at=is\.null/);
  assert.equal(client.lastQuery('table_assignments').includes('limit='), false);

  const map = await repo.getTableMap({ eventId: NATAL_2026 });
  assert.equal(map.eventId, NATAL_2026);
  assert.equal(map.tables.length, 2);
  assert.equal(map.tables.some((table) => !table.active), true);
  assert.equal(map.assignments.length, 1);
  assert.match(
    client.selectCalls.filter((call) => call.table === 'table_assignments').at(-1)?.query ?? '',
    new RegExp(`event_id=eq\\.${NATAL_2026}`),
  );

  const callsBeforeSingle = client.selectCalls.length;
  const single = await repo.getReservationAssignment({ reservationId: RESERVATION_ID });
  assert.ok(single);
  assert.equal(single.reservationId, RESERVATION_ID);
  assert.equal(single.eventTableId, TABLE_ROW.id);
  const singleCalls = client.selectCalls.slice(callsBeforeSingle);
  assert.equal(singleCalls[0]?.table, 'reservations');
  assert.match(singleCalls[0]?.query ?? '', /^select=id&id=eq\./);
  assert.match(singleCalls[0]?.query ?? '', /limit=1/);
  const singleQuery = client.lastQuery('table_assignments');
  assert.match(singleQuery, new RegExp(`reservation_id=eq\\.${RESERVATION_ID}`));
  assert.match(singleQuery, /limit=1/);
  assert.equal(client.rpcCalls.length, 0, 'leitura não deve chamar RPC de escrita');
});

test('tables read supabase: reserva existente sem mesa devolve null', async () => {
  const client = new FakeTablesRestClient({
    reservations: [RESERVATION_ROW],
    table_assignments: [],
  });
  const repo = new SupabaseTablesReadRepository(client);
  assert.equal(await repo.getReservationAssignment({ reservationId: RESERVATION_ID }), null);
  assert.deepEqual(
    client.selectCalls.map((call) => call.table),
    ['reservations', 'table_assignments'],
  );
  assert.match(client.selectCalls[0]?.query ?? '', /^select=id&id=eq\./);
  assert.equal(client.rpcCalls.length, 0);
});

test('tables read supabase: reserva inexistente vira RESERVATION_NOT_FOUND/NOT_FOUND', async () => {
  const client = new FakeTablesRestClient({
    reservations: [],
    table_assignments: [ASSIGNMENT_ROW],
  });
  const repo = new SupabaseTablesReadRepository(client);
  await assert.rejects(
    () => repo.getReservationAssignment({ reservationId: MISSING_RESERVATION }),
    (error: unknown) => isTableError(error) && error.code === 'RESERVATION_NOT_FOUND',
  );
  assert.deepEqual(
    client.selectCalls.map((call) => call.table),
    ['reservations'],
  );
  assert.match(client.selectCalls[0]?.query ?? '', /^select=id&id=eq\./);
  assert.equal(client.selectCalls[0]?.query.includes('phone'), false);
  assert.equal(client.selectCalls[0]?.query.includes('notes'), false);
  const service = new TableReadService(
    repo,
    createPrincipal({ userId: 'user-admin', role: 'admin' }),
  );
  await expectReadError(
    () => service.getReservationTableAssignment({ reservationId: MISSING_RESERVATION }),
    'NOT_FOUND',
  );
});

test('tables read supabase: edição inexistente vira EVENT_NOT_FOUND/NOT_FOUND', async () => {
  const client = new FakeTablesRestClient({ ...supabaseRows(), events: [] });
  const repo = new SupabaseTablesReadRepository(client);
  await assert.rejects(
    () => repo.listTables({ eventId: MISSING_EVENT, includeInactive: false }),
    (error: unknown) => isTableError(error) && error.code === 'EVENT_NOT_FOUND',
  );
  assert.deepEqual(
    client.selectCalls.map((call) => call.table),
    ['events'],
  );
  const service = new TableReadService(
    repo,
    createPrincipal({ userId: 'user-admin', role: 'admin' }),
  );
  await expectReadError(
    () => service.listTables({ eventId: MISSING_EVENT }),
    'NOT_FOUND',
  );
});

test('tables read supabase: fábrica usa token do usuário e chave publishable, nunca service role', async () => {
  const previousFetch = globalThis.fetch;
  const previousUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const previousKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const previousService = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const requests: Array<{ url: string; authorization: string | null; apikey: string | null }> = [];

  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.example.test';
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'publishable-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret';

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    requests.push({
      url,
      authorization: headers.get('authorization'),
      apikey: headers.get('apikey'),
    });
    if (url.includes('/rest/v1/events?')) {
      return new Response(JSON.stringify([{ id: NATAL_2026 }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/rest/v1/event_tables?')) {
      return new Response(JSON.stringify([TABLE_ROW]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`URL inesperada: ${url}`);
  }) as typeof fetch;

  try {
    assert.throws(
      () => createSupabaseTablesReadRepository('   '),
      (error: unknown) => isEventReadError(error) && error.code === 'AUTH_EXPIRED',
    );
    const repo = createSupabaseTablesReadRepository('user-access-token');
    const tables = await repo.listTables({ eventId: NATAL_2026, includeInactive: false });
    assert.equal(tables.length, 1);
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.equal(request.authorization, 'Bearer user-access-token');
      assert.equal(request.apikey, 'publishable-key');
      assert.equal(request.authorization?.includes('service-role-secret'), false);
      assert.equal(request.apikey?.includes('service-role-secret'), false);
    }
  } finally {
    globalThis.fetch = previousFetch;
    if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = previousUrl;
    if (previousKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = previousKey;
    if (previousService === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = previousService;
  }
});
