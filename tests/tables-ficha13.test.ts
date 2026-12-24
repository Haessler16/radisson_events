import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../lib/store/json-store.ts';
import { JsonTablesRepository } from '../lib/store/json-tables-repository.ts';
import { JsonTablesReadRepository } from '../lib/store/json-tables-read-repository.ts';
import {
  TableError,
  createTablesService,
  isTableError,
  type TableService,
} from '../lib/application/tables/index.ts';
import { TableReadService } from '../lib/application/tables/table-read-service.ts';
import { tableErrorStatus } from '../lib/api/tables/http.ts';
import { createPrincipal } from '../lib/application/access/principal.ts';
import type { TablesRestClient } from '../lib/supabase/tables-repository.ts';
import { SupabaseTablesRepository, createSupabaseTablesRepository } from '../lib/supabase/tables-repository.ts';
import {
  isValidCapacityForType,
  TABLE_CAPACITIES_BY_TYPE,
  tableArrivalStatus,
  type TableArrivalStatus,
  type TableOccupancyStatus,
  type TableType,
} from '../lib/domain/tables.ts';
import type { ReservationRecord } from '../lib/domain/types.ts';
import type {
  TableAssignmentDTO,
  TableMapTableDTO,
  TableReservationDTO,
} from '../lib/application/tables/dto.ts';
import {
  TABLE_ARRIVAL_FILTER_OPTIONS,
  TABLE_ARRIVAL_LABELS,
  TABLE_OPERATIONAL_COLUMNS,
  BULK_TABLE_ROWS,
  buildTableListRows,
  countTableListRowsByArrival,
  filterTableListRows,
  filterTables,
  normalizeSearchText,
  planBulkTableCreation,
} from '../lib/ui/table-view-model.ts';
import { csrfTokenForSession } from '../lib/security/csrf.ts';
import {
  assignReservationRoute,
  checkInReservationRoute,
  checkOutReservationRoute,
  createTableRoute,
  reopenCheckoutRoute,
} from '../lib/api/tables/handlers.ts';

const NATAL_2026 = '11111111-1111-4111-8111-111111111111';
const REVEILLON_2026 = '22222222-2222-4222-8222-222222222222';
const LEANDRO = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000006';
const OTHER_EMPLOYEE = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000007';
const STORE_ACTOR = { employeeId: LEANDRO, label: 'Leandro' };
const STRONG_SECRET =
  'c0f4a9d8e2b7g1h6j3k5m8n2p4q7s9t1u3v5w7x9y2z4A6B8C0D2E4F6G8H0';

type Fixture = {
  dir: string;
  store: JsonStore;
  repo: JsonTablesRepository;
  service: TableService;
  cleanup: () => Promise<void>;
};

async function createFixture(role: 'admin' | 'eventos' | 'operator' = 'admin'): Promise<Fixture> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-ficha13-'));
  process.env.DATA_FILE = path.join(dir, 'db.json');
  const store = new JsonStore();
  const repo = new JsonTablesRepository({
    actor: { userId: `user-${role}`, employeeId: LEANDRO },
  });
  const service = createTablesService(
    repo,
    createPrincipal({ userId: `user-${role}`, role }),
  );
  return {
    dir,
    store,
    repo,
    service,
    cleanup: async () => {
      await fs.rm(dir, { recursive: true, force: true });
      delete process.env.DATA_FILE;
    },
  };
}

async function withFixture<T>(
  run: (fixture: Fixture) => Promise<T>,
  role: 'admin' | 'eventos' | 'operator' = 'admin',
): Promise<T> {
  const fixture = await createFixture(role);
  try {
    return await run(fixture);
  } finally {
    await fixture.cleanup();
  }
}

async function makeReservation(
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
      guestName: overrides.guestName ?? 'Hóspede Ficha 13',
      phone: '(41) 99999-0000',
      bookingCode: overrides.bookingCode ?? 'F13-001',
      stay: false,
      adults: overrides.adults ?? 2,
      children: overrides.children ?? 0,
      courtesy: overrides.courtesy ?? 0,
      notes: 'nota privada',
      initialPaymentCents: 0,
      paymentMethod: 'pix',
      paidAt: '2026-12-01',
      statusOverride: null,
      statusOverrideReason: null,
    },
    STORE_ACTOR,
  );
}

async function addTable(
  service: TableService,
  overrides: Partial<{
    eventId: string;
    tableNumber: number;
    tableType: TableType;
    capacity: number;
  }> = {},
) {
  return service.createTable({
    eventId: overrides.eventId ?? NATAL_2026,
    tableNumber: overrides.tableNumber ?? 1,
    tableType: overrides.tableType ?? 'large',
    capacity: overrides.capacity ?? 10,
  });
}

async function expectTableError(operation: () => Promise<unknown>, code: string) {
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(isTableError(error), `erro inesperado: ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

function assignmentDto(
  overrides: Omit<Partial<TableAssignmentDTO>, 'reservation'> & {
    reservation?: Partial<TableReservationDTO>;
  } = {},
): TableAssignmentDTO {
  const reservation: TableReservationDTO = {
    id: 'cccccccc-0000-4000-8000-000000000001',
    eventId: NATAL_2026,
    guestName: 'João da Silva',
    bookingCode: 'RES-ABC',
    adults: 2,
    children: 1,
    courtesy: 0,
    totalGuests: 3,
    waitlist: false,
    canceledAt: null,
    assignable: true,
    ...(overrides.reservation ?? {}),
  };
  const base: TableAssignmentDTO = {
    id: 'aaaaaaaa-0000-4000-8000-000000000001',
    eventId: NATAL_2026,
    tableId: 'bbbbbbbb-0000-4000-8000-000000000001',
    reservationId: reservation.id,
    assignedAt: '2026-12-01T12:00:00.000Z',
    assignedByEmployeeId: LEANDRO,
    assignedByUserId: 'user-admin',
    checkedInAt: null,
    checkedInByEmployeeId: null,
    checkedInByUserId: null,
    checkedOutAt: null,
    checkedOutByEmployeeId: null,
    checkedOutByUserId: null,
    arrivalStatus: 'not_arrived',
    reservation,
  };
  const merged = { ...base, ...overrides, reservation };
  merged.arrivalStatus =
    overrides.arrivalStatus ??
    (merged.checkedOutAt !== null
      ? 'checked_out'
      : merged.checkedInAt !== null
        ? 'in_room'
        : 'not_arrived');
  return merged;
}

function tableMapDto(
  overrides: Partial<TableMapTableDTO> & {
    occupancyStatus?: TableOccupancyStatus;
  } = {},
): TableMapTableDTO {
  const capacity = overrides.capacity ?? 10;
  const assignedPeople = overrides.assignments
    ? overrides.assignments
        .filter((item) => item.reservation.assignable)
        .reduce((total, item) => total + item.reservation.totalGuests, 0)
    : 0;
  const status: TableOccupancyStatus =
    overrides.occupancy?.status ??
    (assignedPeople === 0 ? 'available' : assignedPeople >= capacity ? 'full' : 'partial');
  const base: TableMapTableDTO = {
    id: 'bbbbbbbb-0000-4000-8000-000000000001',
    eventId: NATAL_2026,
    tableNumber: 10,
    tableType: 'large',
    capacity,
    positionX: 0.5,
    positionY: 0.5,
    rotation: 0,
    active: true,
    occupancy: {
      capacity,
      assignedPeople,
      availableSeats: Math.max(0, capacity - assignedPeople),
      status,
    },
    assignments: [],
    createdAt: '2026-12-01T12:00:00.000Z',
    updatedAt: '2026-12-01T12:00:00.000Z',
  };
  return {
    ...base,
    ...overrides,
    occupancy: overrides.occupancy ?? base.occupancy,
    assignments: overrides.assignments ?? base.assignments,
  };
}

test('Ficha 13 domínio: capacidade 10, colunas operativas e estado de chegada', () => {
  assert.deepEqual(TABLE_CAPACITIES_BY_TYPE, {
    two: [2],
    four: [4],
    large: [6, 8, 10],
  });
  for (const capacity of [6, 8, 10]) {
    assert.equal(isValidCapacityForType('large', capacity), true);
  }
  for (const capacity of [2, 4, 12, 0, -1, 7.5]) {
    assert.equal(isValidCapacityForType('large', capacity), false);
  }
  assert.equal(isValidCapacityForType('two', 2), true);
  assert.equal(isValidCapacityForType('four', 4), true);

  assert.deepEqual(TABLE_OPERATIONAL_COLUMNS, [
    'Mesa',
    'Nome',
    'Disponíveis',
    'Estado da mesa',
    'Estado de chegada',
    'Ações',
  ]);
  assert.deepEqual(TABLE_ARRIVAL_FILTER_OPTIONS, [
    { value: 'all', label: 'Todos' },
    { value: 'not_arrived', label: 'Não chegaram' },
    { value: 'in_room', label: 'No salão' },
    { value: 'checked_out', label: 'Checkout concluído' },
  ]);
  assert.deepEqual(TABLE_ARRIVAL_LABELS, {
    not_arrived: 'Não chegou',
    in_room: 'No salão',
    checked_out: 'Checkout concluído',
  });

  assert.equal(tableArrivalStatus({ checkedInAt: null, checkedOutAt: null }), 'not_arrived');
  assert.equal(
    tableArrivalStatus({
      checkedInAt: '2026-12-01T12:00:00.000Z',
      checkedOutAt: null,
    }),
    'in_room',
  );
  assert.equal(
    tableArrivalStatus({
      checkedInAt: '2026-12-01T12:00:00.000Z',
      checkedOutAt: '2026-12-01T12:30:00.000Z',
    }),
    'checked_out',
  );

  const bulkRows = BULK_TABLE_ROWS.map((row) => `${row.key}:${row.tableType}:${row.capacity}`);
  assert.deepEqual(bulkRows, [
    'two:two:2',
    'four:four:4',
    'large6:large:6',
    'large8:large:8',
    'large10:large:10',
  ]);
  const plan = planBulkTableCreation({
    counts: { two: 0, four: 0, large6: 1, large8: 1, large10: 1 },
    startNumber: 1,
    existingNumbers: [],
    activeTables: [],
  });
  assert.equal(plan.error, '');
  assert.equal(plan.totalCount, 3);
  assert.equal(plan.totalSeats, 24);
  assert.deepEqual(
    plan.tables.map((table) => [table.tableNumber, table.tableType, table.capacity]),
    [
      [1, 'large', 6],
      [2, 'large', 8],
      [3, 'large', 10],
    ],
  );
});

test('Ficha 13 UI helpers: búsqueda normalizada, filtros de chegada, contadores e multi-reservas', () => {
  assert.equal(normalizeSearchText('  JOÃO   Ávila  '), 'joao avila');
  assert.equal(normalizeSearchText('Márcia\tConceição'), 'marcia conceicao');

  const booking = assignmentDto({
    id: 'aaaaaaaa-0000-4000-8000-000000000010',
    reservationId: 'cccccccc-0000-4000-8000-000000000010',
    checkedInAt: '2026-12-01T12:00:00.000Z',
    checkedInByEmployeeId: LEANDRO,
    checkedInByUserId: 'user-admin',
    reservation: {
      id: 'cccccccc-0000-4000-8000-000000000010',
      guestName: 'João Ávila',
      bookingCode: 'RES-ABC',
      totalGuests: 4,
    },
  });
  const pending = assignmentDto({
    id: 'aaaaaaaa-0000-4000-8000-000000000011',
    reservationId: 'cccccccc-0000-4000-8000-000000000011',
    reservation: {
      id: 'cccccccc-0000-4000-8000-000000000011',
      guestName: 'Márcia Conceição',
      bookingCode: 'RES-XYZ',
      totalGuests: 2,
    },
  });
  const done = assignmentDto({
    id: 'aaaaaaaa-0000-4000-8000-000000000012',
    reservationId: 'cccccccc-0000-4000-8000-000000000012',
    checkedInAt: '2026-12-01T12:00:00.000Z',
    checkedOutAt: '2026-12-01T12:45:00.000Z',
    reservation: {
      id: 'cccccccc-0000-4000-8000-000000000012',
      guestName: 'Carlos Souza',
      bookingCode: 'RES-999',
      totalGuests: 2,
    },
  });

  const sharedTable = tableMapDto({
    id: 'bbbbbbbb-0000-4000-8000-000000000010',
    tableNumber: 10,
    capacity: 10,
    assignments: [booking, pending, done],
    occupancy: {
      capacity: 10,
      assignedPeople: 8,
      availableSeats: 2,
      status: 'partial',
    },
  });
  const emptyActive = tableMapDto({
    id: 'bbbbbbbb-0000-4000-8000-000000000002',
    tableNumber: 2,
    tableType: 'two',
    capacity: 2,
    assignments: [],
  });
  const inactive = tableMapDto({
    id: 'bbbbbbbb-0000-4000-8000-000000000003',
    tableNumber: 3,
    tableType: 'four',
    capacity: 4,
    active: false,
    assignments: [],
  });
  const tables = [sharedTable, emptyActive, inactive];

  const rows = buildTableListRows(tables);
  // 3 reservas + 2 mesas sem reserva (uma ativa e uma inativa).
  assert.equal(rows.length, 5);
  const sharedRows = rows.filter((row) => row.table.id === sharedTable.id);
  assert.equal(sharedRows.length, 3);
  for (const row of sharedRows) {
    assert.equal(row.table.tableNumber, 10);
    assert.equal(row.table.occupancy.availableSeats, 2);
    assert.equal(row.arrivalStatus !== null, true);
  }
  const emptyRows = rows.filter((row) => row.assignment === null);
  assert.equal(emptyRows.length, 2);
  assert.equal(emptyRows.every((row) => row.guestName === null), true);
  assert.equal(emptyRows.every((row) => row.arrivalStatus === null), true);

  const counts = countTableListRowsByArrival(rows);
  assert.deepEqual(counts, {
    all: 5,
    not_arrived: 1,
    in_room: 1,
    checked_out: 1,
  });

  const byName = filterTableListRows(rows, { arrival: 'all', search: '  JOAO   avila ' });
  assert.equal(byName.length, 1);
  assert.equal(byName[0]?.guestName, 'João Ávila');

  const byAccentless = filterTableListRows(rows, { arrival: 'all', search: 'marcia conceicao' });
  assert.equal(byAccentless.length, 1);
  assert.equal(byAccentless[0]?.guestName, 'Márcia Conceição');

  const byBooking = filterTableListRows(rows, { arrival: 'all', search: '  res-abc ' });
  assert.equal(byBooking.length, 1);
  assert.equal(byBooking[0]?.guestName, 'João Ávila');

  const byNumber = filterTableListRows(rows, { arrival: 'all', search: '10' });
  assert.equal(byNumber.length, 3);
  assert.equal(byNumber.every((row) => row.table.tableNumber === 10), true);

  const emptyByNumber = filterTableListRows(rows, { arrival: 'all', search: '2' });
  assert.equal(emptyByNumber.length, 1);
  assert.equal(emptyByNumber[0]?.table.tableNumber, 2);
  assert.equal(emptyByNumber[0]?.assignment, null);

  assert.deepEqual(
    filterTableListRows(rows, { arrival: 'not_arrived', search: '' }).map((row) => row.guestName),
    ['Márcia Conceição'],
  );
  assert.deepEqual(
    filterTableListRows(rows, { arrival: 'in_room', search: '' }).map((row) => row.guestName),
    ['João Ávila'],
  );
  assert.deepEqual(
    filterTableListRows(rows, { arrival: 'checked_out', search: '' }).map((row) => row.guestName),
    ['Carlos Souza'],
  );

  // Contadores de chegada respeitam a busca atual, como na lista.
  const searched = filterTableListRows(rows, { arrival: 'all', search: 'res-abc' });
  assert.deepEqual(countTableListRowsByArrival(searched), {
    all: 1,
    not_arrived: 0,
    in_room: 1,
    checked_out: 0,
  });
  assert.equal(
    filterTableListRows(searched, { arrival: 'checked_out', search: '' }).length,
    0,
  );

  // Busca do mapa continua cobrindo nome normalizado, código e número.
  assert.deepEqual(
    filterTables(tables, { status: 'all', type: 'all', search: 'joao avila' }).map(
      (table) => table.id,
    ),
    [sharedTable.id],
  );
  assert.deepEqual(
    filterTables(tables, { status: 'all', type: 'all', search: 'res-999' }).map(
      (table) => table.id,
    ),
    [sharedTable.id],
  );
  assert.deepEqual(
    filterTables(tables, { status: 'all', type: 'all', search: '2' }).map(
      (table) => table.id,
    ),
    [emptyActive.id],
  );
  assert.deepEqual(
    filterTables(tables, { status: 'available', type: 'all', search: '' }).map(
      (table) => table.id,
    ),
    [emptyActive.id],
  );
  assert.deepEqual(
    filterTables(tables, { status: 'all', type: 'large', search: '' }).map(
      (table) => table.id,
    ),
    [sharedTable.id],
  );
});

test('Ficha 13 JSON: ciclo check-in/checkout, auditoria, duplicidade, concorrência e reabertura', async () => {
  await withFixture(async ({ store, service, repo }) => {
    const table = await addTable(service, { tableNumber: 1, capacity: 10 });
    const reservation = await makeReservation(store, {
      guestName: 'Ciclo Completo',
      adults: 3,
      bookingCode: 'CIC-001',
    });
    await service.assignReservation({ reservationId: reservation.id, tableId: table.id });

    await expectTableError(
      () => service.checkOutReservation({ reservationId: reservation.id, eventId: NATAL_2026 }),
      'CHECKOUT_REQUIRES_CHECK_IN',
    );
    let snapshot = await store.snapshot();
    assert.equal(
      snapshot.auditLogs.filter((log) => log.action === 'checkout_mesa_registrado').length,
      0,
    );

    const checkedIn = await service.checkInReservation({
      reservationId: reservation.id,
      eventId: NATAL_2026,
    });
    assert.equal(checkedIn.alreadyCheckedIn, false);
    assert.ok(checkedIn.assignment.checkedInAt);
    assert.equal(checkedIn.assignment.checkedInByUserId, 'user-admin');
    assert.equal(checkedIn.assignment.arrivalStatus, 'in_room');

    const beforeCheckoutMap = await service.getTableMap({ eventId: NATAL_2026 });
    const occupancyBefore = beforeCheckoutMap.tables[0]?.occupancy;
    assert.equal(occupancyBefore?.assignedPeople, 3);
    assert.equal(occupancyBefore?.availableSeats, 7);
    const assignmentId = checkedIn.assignment.id;
    const checkInAt = checkedIn.assignment.checkedInAt;

    // Dois checkouts simultâneos: um registra, o outro é idempotente.
    const [firstOut, secondOut] = await Promise.all([
      service.checkOutReservation({ reservationId: reservation.id, eventId: NATAL_2026 }),
      service.checkOutReservation({ reservationId: reservation.id, eventId: NATAL_2026 }),
    ]);
    assert.deepEqual(
      [firstOut.alreadyCheckedOut, secondOut.alreadyCheckedOut].sort(),
      [false, true],
    );
    const firstAssignment = firstOut.alreadyCheckedOut ? secondOut.assignment : firstOut.assignment;
    assert.ok(firstAssignment.checkedOutAt);
    assert.equal(firstAssignment.checkedOutByUserId, 'user-admin');
    assert.equal(firstAssignment.checkedOutByEmployeeId, LEANDRO);
    assert.equal(firstAssignment.checkedInAt, checkInAt);
    assert.equal(firstAssignment.checkedInByUserId, 'user-admin');
    assert.equal(firstAssignment.arrivalStatus, 'checked_out');

    snapshot = await store.snapshot();
    const checkoutAudits = snapshot.auditLogs.filter(
      (log) => log.action === 'checkout_mesa_registrado',
    );
    assert.equal(checkoutAudits.length, 1);
    assert.equal(checkoutAudits[0]?.entityType, 'table_assignment');
    assert.equal(checkoutAudits[0]?.entityId, assignmentId);
    assert.equal(checkoutAudits[0]?.actorUserId, 'user-admin');
    assert.equal(checkoutAudits[0]?.actorEmployeeId, LEANDRO);
    assert.equal(checkoutAudits[0]?.metadata.reservationId, reservation.id);
    assert.equal((checkoutAudits[0]?.metadata.eventId as string), NATAL_2026);

    // Checkout não remove atribuição, preserva check-in e libera capacidade operacional.
    const map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables[0]?.assignments.length, 1);
    assert.equal(map.tables[0]?.assignments[0]?.id, assignmentId);
    assert.equal(map.tables[0]?.occupancy.assignedPeople, 0);
    assert.equal(map.tables[0]?.occupancy.availableSeats, 10);
    assert.equal(map.tables[0]?.occupancy.status, 'available');
    assert.equal(map.tables[0]?.assignments[0]?.checkedInAt, checkInAt);

    // Checkout duplicado é idempotente sem nova auditoria nem novo horário.
    const repeated = await service.checkOutReservation({
      reservationId: reservation.id,
      eventId: NATAL_2026,
    });
    assert.equal(repeated.alreadyCheckedOut, true);
    assert.equal(repeated.assignment.checkedOutAt, firstAssignment.checkedOutAt);
    assert.equal(
      (await store.snapshot()).auditLogs.filter(
        (log) => log.action === 'checkout_mesa_registrado',
      ).length,
      1,
    );

    // Check-in após checkout é recusado.
    await expectTableError(
      () => service.checkInReservation({ reservationId: reservation.id, eventId: NATAL_2026 }),
      'RESERVATION_ALREADY_CHECKED_OUT',
    );

    // Reabertura exige motivo válido e preserva o check-in.
    await expectTableError(
      () =>
        service.reopenCheckout({
          reservationId: reservation.id,
          eventId: NATAL_2026,
          reason: 'abc',
        }),
      'INVALID_INPUT',
    );
    const reopened = await service.reopenCheckout({
      reservationId: reservation.id,
      eventId: NATAL_2026,
      reason: '  Cliente retornou ao salão para conferir a conta  ',
    });
    assert.equal(reopened.reopened, true);
    assert.equal(reopened.assignment.checkedOutAt, null);
    assert.equal(reopened.assignment.checkedOutByEmployeeId, null);
    assert.equal(reopened.assignment.checkedOutByUserId, null);
    assert.equal(reopened.assignment.checkedInAt, checkInAt);
    assert.equal(reopened.assignment.arrivalStatus, 'in_room');

    snapshot = await store.snapshot();
    const reopenAudits = snapshot.auditLogs.filter(
      (log) => log.action === 'checkout_mesa_reaberto',
    );
    assert.equal(reopenAudits.length, 1);
    assert.equal(
      reopenAudits[0]?.metadata.reason,
      'Cliente retornou ao salão para conferir a conta',
    );
    assert.equal(reopenAudits[0]?.actorUserId, 'user-admin');
    assert.equal(reopenAudits[0]?.actorEmployeeId, LEANDRO);

    await expectTableError(
      () =>
        service.reopenCheckout({
          reservationId: reservation.id,
          eventId: NATAL_2026,
          reason: 'Motivo válido, mas não há checkout',
        }),
      'RESERVATION_NOT_CHECKED_OUT',
    );

    // Novo checkout após reabertura registra nova auditoria com o mesmo ator.
    const checkoutAgain = await service.checkOutReservation({
      reservationId: reservation.id,
      eventId: NATAL_2026,
    });
    assert.equal(checkoutAgain.alreadyCheckedOut, false);
    assert.ok(checkoutAgain.assignment.checkedOutAt);
    snapshot = await store.snapshot();
    assert.equal(
      snapshot.auditLogs.filter((log) => log.action === 'checkout_mesa_registrado').length,
      2,
    );

    // Outro usuário na mesma reserva já em checkout recebe idempotência.
    const otherService = createTablesService(
      new JsonTablesRepository({
        actor: { userId: 'user-other', employeeId: OTHER_EMPLOYEE },
      }),
      createPrincipal({ userId: 'user-other', role: 'admin' }),
    );
    const otherOut = await otherService.checkOutReservation({
      reservationId: reservation.id,
      eventId: NATAL_2026,
    });
    assert.equal(otherOut.alreadyCheckedOut, true);
    assert.equal(otherOut.assignment.checkedOutByUserId, 'user-admin');
    assert.equal(
      (await store.snapshot()).auditLogs.filter(
        (log) => log.action === 'checkout_mesa_registrado',
      ).length,
      2,
    );

    // Evento diferente e reserva não atribuída são recusados.
    await expectTableError(
      () =>
        service.checkOutReservation({
          reservationId: reservation.id,
          eventId: REVEILLON_2026,
        }),
      'EVENT_MISMATCH',
    );
    const orphan = await makeReservation(store, { guestName: 'Sem mesa', bookingCode: 'ORF' });
    await expectTableError(
      () => service.checkOutReservation({ reservationId: orphan.id, eventId: NATAL_2026 }),
      'RESERVATION_NOT_ASSIGNED',
    );

    // Desasignação após check-in impede checkout posterior.
    const second = await makeReservation(store, {
      guestName: 'Desasignada',
      bookingCode: 'UNS-1',
    });
    await service.assignReservation({ reservationId: second.id, tableId: table.id });
    await service.checkInReservation({ reservationId: second.id, eventId: NATAL_2026 });
    await service.unassignReservation({ reservationId: second.id, eventId: NATAL_2026 });
    await expectTableError(
      () => service.checkOutReservation({ reservationId: second.id, eventId: NATAL_2026 }),
      'RESERVATION_NOT_ASSIGNED',
    );

    // A mesma trava também protege duas requisições concorrentes com repositórios distintos.
    const third = await makeReservation(store, { guestName: 'Corrida', bookingCode: 'RACE' });
    await service.assignReservation({ reservationId: third.id, tableId: table.id });
    await service.checkInReservation({ reservationId: third.id, eventId: NATAL_2026 });
    const repoA = new JsonTablesRepository({
      actor: { userId: 'user-a', employeeId: LEANDRO },
    });
    const repoB = new JsonTablesRepository({
      actor: { userId: 'user-b', employeeId: OTHER_EMPLOYEE },
    });
    const serviceA = createTablesService(repoA, createPrincipal({ userId: 'user-a', role: 'admin' }));
    const serviceB = createTablesService(repoB, createPrincipal({ userId: 'user-b', role: 'admin' }));
    const race = await Promise.all([
      serviceA.checkOutReservation({ reservationId: third.id, eventId: NATAL_2026 }),
      serviceB.checkOutReservation({ reservationId: third.id, eventId: NATAL_2026 }),
    ]);
    assert.deepEqual(race.map((item) => item.alreadyCheckedOut).sort(), [false, true]);
    const winner = race.find((item) => !item.alreadyCheckedOut);
    assert.ok(winner);
    assert.equal(repo instanceof JsonTablesRepository, true);
    assert.equal(
      (await store.snapshot()).auditLogs.filter(
        (log) =>
          log.action === 'checkout_mesa_registrado' &&
          log.metadata.reservationId === third.id,
      ).length,
      1,
    );
  });
});

test('Ficha 13 JSON: reservas canceladas/lista de espera, permissões, evento e capacidades 6/8/10', async () => {
  await withFixture(async ({ store, service }) => {
    // Criação individual e massiva com capacidade 10.
    const large10 = await addTable(service, { tableNumber: 1, capacity: 10 });
    assert.equal(large10.tableType, 'large');
    assert.equal(large10.capacity, 10);
    const bulk = await service.createTablesBulk({
      eventId: NATAL_2026,
      tables: [
        { tableNumber: 2, tableType: 'large', capacity: 6 },
        { tableNumber: 3, tableType: 'large', capacity: 8 },
        { tableNumber: 4, tableType: 'large', capacity: 10 },
        { tableNumber: 5, tableType: 'two', capacity: 2 },
      ],
    });
    assert.deepEqual(
      bulk.map((table) => [table.tableNumber, table.tableType, table.capacity]),
      [
        [2, 'large', 6],
        [3, 'large', 8],
        [4, 'large', 10],
        [5, 'two', 2],
      ],
    );
    await expectTableError(
      () =>
        service.createTable({
          eventId: NATAL_2026,
          tableNumber: 6,
          tableType: 'four',
          capacity: 10,
        }),
      'INVALID_INPUT',
    );
    await expectTableError(
      () =>
        service.createTable({
          eventId: NATAL_2026,
          tableNumber: 6,
          tableType: 'large',
          capacity: 12,
        }),
      'INVALID_INPUT',
    );
    await expectTableError(
      () =>
        service.createTablesBulk({
          eventId: NATAL_2026,
          tables: [{ tableNumber: 6, tableType: 'large', capacity: 4 }],
        }),
      'INVALID_INPUT',
    );

    // Reduzir capacidade abaixo da ocupação atual é bloqueado.
    const group = await makeReservation(store, {
      guestName: 'Grupo 9',
      adults: 5,
      children: 2,
      courtesy: 2,
      bookingCode: 'GRP-9',
    });
    await service.assignReservation({ reservationId: group.id, tableId: large10.id });
    await expectTableError(
      () =>
        service.updateTable({
          eventId: NATAL_2026,
          tableId: large10.id,
          tableNumber: 1,
          tableType: 'large',
          capacity: 8,
          active: true,
        }),
      'TABLE_CAPACITY_BELOW_OCCUPANCY',
    );
    const unchanged = (await service.getTableMap({ eventId: NATAL_2026 })).tables.find(
      (table) => table.id === large10.id,
    );
    assert.equal(unchanged?.capacity, 10);
    assert.equal(unchanged?.occupancy.assignedPeople, 9);

    // Com 6 pessoas ocupando, reduzir de 10 para 6 é permitido.
    const sixTable = bulk.find((table) => table.tableNumber === 4)!;
    await service.updateTable({
      eventId: NATAL_2026,
      tableId: sixTable.id,
      tableNumber: 4,
      tableType: 'large',
      capacity: 10,
      active: true,
    });
    const group6 = await makeReservation(store, {
      guestName: 'Grupo 6',
      adults: 6,
      bookingCode: 'GRP-6',
    });
    await service.assignReservation({ reservationId: group6.id, tableId: sixTable.id });
    const reduced = await service.updateTable({
      eventId: NATAL_2026,
      tableId: sixTable.id,
      tableNumber: 4,
      tableType: 'large',
      capacity: 6,
      active: true,
    });
    assert.equal(reduced.capacity, 6);
    assert.equal(reduced.occupancy.status, 'full');

    // Cancelada e lista de espera não movimentam chegada.
    for (const kind of ['canceled', 'waitlist'] as const) {
      const table = await addTable(service, {
        tableNumber: kind === 'canceled' ? 20 : 21,
        capacity: 6,
      });
      const reservation = await makeReservation(store, {
        guestName: `Reserva ${kind}`,
        adults: 2,
        bookingCode: `EST-${kind}`,
      });
      await service.assignReservation({ reservationId: reservation.id, tableId: table.id });
      await store.setReservationState(
        reservation.id,
        kind === 'canceled'
          ? { canceled: true, reason: 'Cliente desistiu da reserva' }
          : { waitlist: true, reason: 'Aguardando confirmação do cliente' },
        STORE_ACTOR,
      );
      await expectTableError(
        () => service.checkInReservation({ reservationId: reservation.id, eventId: NATAL_2026 }),
        'RESERVATION_NOT_ASSIGNABLE',
      );
      await expectTableError(
        () => service.checkOutReservation({ reservationId: reservation.id, eventId: NATAL_2026 }),
        'RESERVATION_NOT_ASSIGNABLE',
      );
      await expectTableError(
        () =>
          service.reopenCheckout({
            reservationId: reservation.id,
            eventId: NATAL_2026,
            reason: 'Tentativa de reabrir reserva inválida',
          }),
        'RESERVATION_NOT_ASSIGNABLE',
      );
    }

    // Cancelamento após check-in bloqueia checkout e não grava auditoria.
    const lateTable = await addTable(service, { tableNumber: 22, capacity: 8 });
    const late = await makeReservation(store, {
      guestName: 'Cancela após check-in',
      adults: 2,
      bookingCode: 'LATE-1',
    });
    await service.assignReservation({ reservationId: late.id, tableId: lateTable.id });
    await service.checkInReservation({ reservationId: late.id, eventId: NATAL_2026 });
    await store.setReservationState(
      late.id,
      { canceled: true, reason: 'Cancelamento durante o evento' },
      STORE_ACTOR,
    );
    await expectTableError(
      () => service.checkOutReservation({ reservationId: late.id, eventId: NATAL_2026 }),
      'RESERVATION_NOT_ASSIGNABLE',
    );
    const snapshot = await store.snapshot();
    assert.equal(
      snapshot.auditLogs.some(
        (log) =>
          log.action === 'checkout_mesa_registrado' &&
          log.metadata.reservationId === late.id,
      ),
      false,
    );

    // Erro de evento e permissões.
    await expectTableError(
      () =>
        service.checkInReservation({ reservationId: group.id, eventId: REVEILLON_2026 }),
      'EVENT_MISMATCH',
    );

    const operator = createTablesService(
      new JsonTablesRepository({ actor: { userId: 'user-op', employeeId: LEANDRO } }),
      createPrincipal({ userId: 'user-op', role: 'operator' }),
    );
    await expectTableError(
      () => operator.checkInReservation({ reservationId: group.id, eventId: NATAL_2026 }),
      'FORBIDDEN',
    );
    await expectTableError(
      () => operator.checkOutReservation({ reservationId: group.id, eventId: NATAL_2026 }),
      'FORBIDDEN',
    );
    await expectTableError(
      () =>
        operator.reopenCheckout({
          reservationId: group.id,
          eventId: NATAL_2026,
          reason: 'Sem permissão para reabrir',
        }),
      'FORBIDDEN',
    );
  });

  await withFixture(async ({ service }) => {
    const table = await addTable(service, { tableNumber: 1, capacity: 6 });
    const reservation = await makeReservation(
      new JsonStore(),
      { guestName: 'Eventos', bookingCode: 'EVT-1' },
    );
    assert.ok(table.id);
    assert.ok(reservation.id);
  }, 'eventos');
});

test('Ficha 13 leitura: DTO expõe checkout/estado sem vazar responsáveis', async () => {
  await withFixture(async ({ store, service, repo }) => {
    const table = await addTable(service, { tableNumber: 1, capacity: 10 });
    const reservation = await makeReservation(store, {
      guestName: 'Leitura Checkout',
      bookingCode: 'READ-CO',
    });
    await service.assignReservation({ reservationId: reservation.id, tableId: table.id });
    await service.checkInReservation({ reservationId: reservation.id, eventId: NATAL_2026 });
    const checkedOut = await service.checkOutReservation({
      reservationId: reservation.id,
      eventId: NATAL_2026,
    });

    const readService = new TableReadService(
      new JsonTablesReadRepository(repo),
      createPrincipal({ userId: 'user-admin', role: 'admin' }),
    );
    const listed = await readService.listTableAssignments({ eventId: NATAL_2026 });
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.checkedInAt, checkedOut.assignment.checkedInAt);
    assert.equal(listed[0]?.checkedOutAt, checkedOut.assignment.checkedOutAt);
    assert.equal(listed[0]?.arrivalStatus, 'checked_out');
    const serialized = JSON.stringify(listed);
    assert.equal(serialized.includes('"checkedOutByUserId"'), false);
    assert.equal(serialized.includes('"checkedOutByEmployeeId"'), false);
    assert.equal(serialized.includes('"phone"'), false);
    assert.equal(serialized.includes('"notes"'), false);

    const map = await readService.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables[0]?.assignments[0]?.arrivalStatus, 'checked_out');
    assert.ok(map.tables[0]?.assignments[0]?.checkedOutAt);
  });
});

test('Ficha 13 Supabase repository: RPCs de checkout/reabertura, colunas e erros 409', async () => {
  const baseRow = {
    id: 'aaaaaaaa-0000-4000-8000-000000000001',
    event_id: NATAL_2026,
    event_table_id: 'bbbbbbbb-0000-4000-8000-000000000001',
    reservation_id: 'cccccccc-0000-4000-8000-000000000001',
    assigned_at: '2026-12-01T12:00:00.000Z',
    assigned_by_employee_id: null,
    assigned_by_user_id: 'user-events',
    checked_in_at: '2026-12-01T12:15:00.000Z',
    checked_in_by_employee_id: null,
    checked_in_by_user_id: 'user-events',
    checked_out_at: null,
    checked_out_by_employee_id: null,
    checked_out_by_user_id: null,
  };
  const reservationRow = {
    id: 'cccccccc-0000-4000-8000-000000000001',
    event_id: NATAL_2026,
    guest_name: 'Hóspede RPC',
    booking_code: 'ABC',
    adults_count: 2,
    children_count: 1,
    courtesy_count: 1,
    waitlist: false,
    canceled_at: null,
    phone: '(41) 99999-0000',
    notes: 'privado',
  };
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const selects: Array<{ table: string; query: string }> = [];
  let checkedOut = false;
  const client: TablesRestClient = {
    async select<T>(table: string, query = 'select=*'): Promise<T[]> {
      selects.push({ table, query });
      if (table === 'reservations') return [reservationRow] as T[];
      return [];
    },
    async rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
      calls.push({ fn, args });
      if (fn === 'check_out_table_reservation') {
        const wasCheckedOut = checkedOut;
        checkedOut = true;
        return {
          ok: true,
          alreadyCheckedOut: wasCheckedOut,
          assignment: {
            ...baseRow,
            checked_out_at: '2026-12-01T12:40:00.000Z',
            checked_out_by_user_id: 'user-events',
          },
          reservation: reservationRow,
        } as T;
      }
      if (fn === 'reopen_table_reservation_checkout') {
        checkedOut = false;
        return {
          ok: true,
          assignment: { ...baseRow },
          reservation: reservationRow,
        } as T;
      }
      return { ok: false, code: 'CHECKOUT_REQUIRES_CHECK_IN' } as T;
    },
  };
  const repo = new SupabaseTablesRepository(client);
  const checked = await repo.checkOutReservation({
    reservationId: reservationRow.id,
    eventId: NATAL_2026,
    requestId: 'req-co',
  });
  assert.equal(calls[0]?.fn, 'check_out_table_reservation');
  assert.deepEqual(calls[0]?.args, {
    p_reservation_id: reservationRow.id,
    p_event_id: NATAL_2026,
    p_request_id: 'req-co',
  });
  assert.equal(checked.alreadyCheckedOut, false);
  assert.equal(checked.assignment.checkedOutAt, '2026-12-01T12:40:00.000Z');
  assert.equal(checked.assignment.checkedOutByUserId, 'user-events');
  assert.equal(checked.assignment.checkedInAt, '2026-12-01T12:15:00.000Z');
  assert.equal('phone' in checked.assignment.reservation, false);
  assert.equal('notes' in checked.assignment.reservation, false);

  const reopened = await repo.reopenCheckout({
    reservationId: reservationRow.id,
    eventId: NATAL_2026,
    reason: 'Motivo auditável',
    requestId: 'req-reopen',
  });
  assert.equal(calls[1]?.fn, 'reopen_table_reservation_checkout');
  assert.deepEqual(calls[1]?.args, {
    p_reservation_id: reservationRow.id,
    p_event_id: NATAL_2026,
    p_reason: 'Motivo auditável',
    p_request_id: 'req-reopen',
  });
  assert.equal(reopened.assignment.checkedOutAt, null);

  await repo.listAssignments({ eventId: NATAL_2026 });
  const assignmentQuery = selects.find((call) => call.table === 'table_assignments')?.query ?? '';
  assert.match(
    assignmentQuery,
    /checked_out_at,checked_out_by_employee_id,checked_out_by_user_id/,
  );

  // Erro de domínio da RPC vira TableError com status 409 e sem detalhes do banco.
  const errorClient = createSupabaseTablesRepository({
    url: 'http://localhost:54321',
    apiKey: 'publishable-key',
    accessToken: 'user-token',
  });
  assert.ok(errorClient instanceof SupabaseTablesRepository);
  const rejectionClient: TablesRestClient = {
    async select<T>(): Promise<T[]> {
      return [];
    },
    async rpc<T>(): Promise<T> {
      return { ok: false, code: 'CHECKOUT_REQUIRES_CHECK_IN' } as T;
    },
  };
  const rejectionRepo = new SupabaseTablesRepository(rejectionClient);
  await expectTableError(
    () =>
      rejectionRepo.checkOutReservation({
        reservationId: reservationRow.id,
        eventId: NATAL_2026,
        requestId: 'req-rejected',
      }),
    'CHECKOUT_REQUIRES_CHECK_IN',
  );
  assert.equal(tableErrorStatus('CHECKOUT_REQUIRES_CHECK_IN'), 409);
  assert.equal(tableErrorStatus('RESERVATION_ALREADY_CHECKED_OUT'), 409);
  assert.equal(tableErrorStatus('RESERVATION_NOT_CHECKED_OUT'), 409);
  assert.equal(new TableError('RESERVATION_NOT_CHECKED_OUT').safeMessage, 'A reserva não possui checkout registrado.');
});

test('Ficha 13 API: rotas check-out/reopen com CSRF, idempotência e validação', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-ficha13-api-'));
  const previous: Record<string, string | undefined> = {};
  const keys = [
    'DATA_FILE',
    'APP_SESSION_SECRET',
    'NODE_ENV',
    'APP_ACCESS_PIN',
    'APP_ALLOWED_ORIGINS',
    'NEXT_PUBLIC_SUPABASE_URL',
    'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  ] as const;
  for (const key of keys) previous[key] = process.env[key];
  const env = process.env as Record<string, string | undefined>;
  env.DATA_FILE = path.join(dir, 'db.json');
  env.APP_SESSION_SECRET = STRONG_SECRET;
  env.NODE_ENV = 'test';
  delete env.APP_ACCESS_PIN;
  delete env.NEXT_PUBLIC_SUPABASE_URL;
  delete env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  try {
    async function request(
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

    const store = new JsonStore();
    const reservation = await makeReservation(store, {
      guestName: 'Rota Checkout',
      bookingCode: 'ROUTE-1',
    });
    const created = await createTableRoute(
      await request('/api/tables', {
        method: 'POST',
        body: {
          eventId: NATAL_2026,
          tableNumber: 1,
          tableType: 'large',
          capacity: 10,
        },
      }),
    );
    assert.equal(created.status, 201);
    const createdBody = (await created.json()) as { table: { id: string; capacity: number } };
    assert.equal(createdBody.table.capacity, 10);
    const tableId = createdBody.table.id;

    const assigned = await assignReservationRoute(
      await request('/api/tables/assign', {
        method: 'POST',
        body: { reservationId: reservation.id, tableId },
      }),
    );
    assert.equal(assigned.status, 200);

    // Checkout antes do check-in: 409 com código de domínio.
    const premature = await checkOutReservationRoute(
      await request('/api/tables/check-out', {
        method: 'POST',
        body: { reservationId: reservation.id, eventId: NATAL_2026 },
      }),
    );
    assert.equal(premature.status, 409);
    assert.equal(((await premature.json()) as { code: string }).code, 'CHECKOUT_REQUIRES_CHECK_IN');

    const checkedIn = await checkInReservationRoute(
      await request('/api/tables/check-in', {
        method: 'POST',
        body: { reservationId: reservation.id, eventId: NATAL_2026 },
      }),
    );
    assert.equal(checkedIn.status, 200);

    const withoutCsrf = await checkOutReservationRoute(
      await request('/api/tables/check-out', {
        method: 'POST',
        body: { reservationId: reservation.id, eventId: NATAL_2026 },
        csrf: false,
      }),
    );
    assert.equal(withoutCsrf.status, 403);

    const withMassAssignment = await checkOutReservationRoute(
      await request('/api/tables/check-out', {
        method: 'POST',
        body: {
          reservationId: reservation.id,
          eventId: NATAL_2026,
          checkedOutByUserId: 'forjado',
        },
      }),
    );
    assert.equal(withMassAssignment.status, 422);

    const checkedOut = await checkOutReservationRoute(
      await request('/api/tables/check-out', {
        method: 'POST',
        body: { reservationId: reservation.id, eventId: NATAL_2026 },
      }),
    );
    assert.equal(checkedOut.status, 200);
    const checkedOutBody = (await checkedOut.json()) as {
      alreadyCheckedOut: boolean;
      assignment: {
        checkedOutAt: string | null;
        checkedOutByUserId: string | null;
        checkedInAt: string | null;
        arrivalStatus: TableArrivalStatus;
      };
    };
    assert.equal(checkedOutBody.alreadyCheckedOut, false);
    assert.ok(checkedOutBody.assignment.checkedOutAt);
    assert.equal(checkedOutBody.assignment.checkedOutByUserId, null);
    assert.ok(checkedOutBody.assignment.checkedInAt);
    assert.equal(checkedOutBody.assignment.arrivalStatus, 'checked_out');

    const repeated = await checkOutReservationRoute(
      await request('/api/tables/check-out', {
        method: 'POST',
        body: { reservationId: reservation.id, eventId: NATAL_2026 },
      }),
    );
    assert.equal(repeated.status, 200);
    assert.equal(((await repeated.json()) as { alreadyCheckedOut: boolean }).alreadyCheckedOut, true);

    const shortReason = await reopenCheckoutRoute(
      await request('/api/tables/reopen', {
        method: 'POST',
        body: { reservationId: reservation.id, eventId: NATAL_2026, reason: 'abc' },
      }),
    );
    assert.equal(shortReason.status, 422);

    const reopened = await reopenCheckoutRoute(
      await request('/api/tables/reopen', {
        method: 'POST',
        body: {
          reservationId: reservation.id,
          eventId: NATAL_2026,
          reason: 'Correção operacional solicitada pela gerência',
        },
      }),
    );
    assert.equal(reopened.status, 200);
    const reopenedBody = (await reopened.json()) as {
      assignment: { checkedOutAt: string | null; checkedInAt: string | null; arrivalStatus: string };
    };
    assert.equal(reopenedBody.assignment.checkedOutAt, null);
    assert.ok(reopenedBody.assignment.checkedInAt);
    assert.equal(reopenedBody.assignment.arrivalStatus, 'in_room');

    const reopenAgain = await reopenCheckoutRoute(
      await request('/api/tables/reopen', {
        method: 'POST',
        body: {
          reservationId: reservation.id,
          eventId: NATAL_2026,
          reason: 'Já não há checkout registrado',
        },
      }),
    );
    assert.equal(reopenAgain.status, 409);
    assert.equal(
      ((await reopenAgain.json()) as { code: string }).code,
      'RESERVATION_NOT_CHECKED_OUT',
    );
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete env[key];
      else env[key] = previous[key];
    }
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Ficha 13 migration 0019: checkout, reabertura auditável e capacidade 10 no SQL', async () => {
  const sql = await fs.readFile(
    path.resolve('supabase/migrations/0019_table_checkout_and_large10.sql'),
    'utf8',
  );
  assert.match(sql, /add column if not exists checked_out_at timestamptz/i);
  assert.match(sql, /add column if not exists checked_out_by_employee_id uuid/i);
  assert.match(sql, /add column if not exists checked_out_by_user_id text/i);
  assert.match(sql, /table_assignments_checkout_coherence/i);
  assert.match(sql, /checked_out_at is null or checked_in_at is not null/i);

  assert.match(sql, /capacity in \(2, 4, 6, 8, 10\)/i);
  assert.match(sql, /table_type = 'large' and capacity in \(6, 8, 10\)/i);
  assert.match(sql, /large' and capacity in \(6, 8, 10\)/i);
  assert.match(sql, /large' and v_capacity in \(6, 8, 10\)/i);
  assert.match(sql, /v_capacity_raw > 10/i);

  for (const fn of [
    'check_in_table_reservation',
    'check_out_table_reservation',
    'reopen_table_reservation_checkout',
    'create_event_table',
    'update_event_table',
    'create_event_tables_bulk',
  ]) {
    assert.match(sql, new RegExp(`create or replace function public\\.${fn}\\(`, 'i'));
  }
  for (const fn of [
    'check_in_table_reservation',
    'check_out_table_reservation',
    'reopen_table_reservation_checkout',
  ]) {
    assert.match(
      sql,
      new RegExp(`revoke all on function public\\.${fn}\\([\\s\\S]*?\\) from public;`, 'i'),
    );
    assert.match(
      sql,
      new RegExp(`revoke all on function public\\.${fn}\\([\\s\\S]*?\\) from anon;`, 'i'),
    );
    assert.match(
      sql,
      new RegExp(`grant execute on function public\\.${fn}\\([\\s\\S]*?\\) to authenticated;`, 'i'),
    );
  }
  for (const fn of ['create_event_table', 'update_event_table', 'create_event_tables_bulk']) {
    assert.match(
      sql,
      new RegExp(`grant execute on function public\\.${fn}\\([\\s\\S]*?\\) to authenticated;`, 'i'),
    );
  }

  assert.match(sql, /pg_advisory_xact_lock\(hashtext\('event_tables\|' \|\| p_event_id::text\)\)/i);
  assert.match(sql, /security definer/i);
  assert.match(sql, /set search_path = public, pg_temp/i);
  assert.match(sql, /if v_actor_user_id is null or not public\.can_manage_tables\(\)/i);

  for (const code of [
    'RESERVATION_ALREADY_CHECKED_OUT',
    'CHECKOUT_REQUIRES_CHECK_IN',
    'RESERVATION_NOT_CHECKED_OUT',
    'RESERVATION_NOT_ASSIGNABLE',
    'TABLE_CAPACITY_BELOW_OCCUPANCY',
    'TABLE_HAS_ASSIGNMENTS',
    'FORBIDDEN',
    'INVALID_INPUT',
    'EVENT_MISMATCH',
    'RESERVATION_NOT_ASSIGNED',
    'RESERVATION_NOT_FOUND',
  ]) {
    assert.ok(sql.includes(code), `código ausente na 0019: ${code}`);
  }

  // Checkout: exige check-in, idempotente, preserva check-in e audita.
  assert.match(
    sql,
    /if v_assignment\.checked_out_at is not null then[\s\S]*?'alreadyCheckedOut', true/i,
  );
  assert.match(
    sql,
    /if v_assignment\.checked_in_at is null then[\s\S]*?'CHECKOUT_REQUIRES_CHECK_IN'/i,
  );
  assert.match(
    sql,
    /set checked_out_at = v_now,\s*checked_out_by_employee_id = null,\s*checked_out_by_user_id = v_actor_user_id/i,
  );
  assert.match(sql, /checkout_mesa_registrado/gi);
  assert.match(sql, /'checkout_mesa_registrado'[\s\S]*?'eventId', v_assignment\.event_id/i);
  assert.match(
    sql,
    /'checkout_mesa_registrado'[\s\S]*?'reservationId', v_assignment\.reservation_id/i,
  );
  assert.match(
    sql,
    /'checkout_mesa_registrado'[\s\S]*?'table_assignment'[\s\S]*?'Operação autenticada'/i,
  );

  // Reabertura: motivo 5..500, exige checkout, preserva check-in e audita.
  assert.match(sql, /char_length\(v_reason\) < 5/i);
  assert.match(sql, /char_length\(v_reason\) > 500/i);
  assert.match(sql, /if v_assignment\.checked_out_at is null then[\s\S]*?'RESERVATION_NOT_CHECKED_OUT'/i);
  assert.match(
    sql,
    /set checked_out_at = null,\s*checked_out_by_employee_id = null,\s*checked_out_by_user_id = null/i,
  );
  assert.doesNotMatch(sql, /set checked_out_at = null[\s\S]{0,220}checked_in_at\s*=/i);
  assert.match(sql, /'checkout_mesa_reaberto'[\s\S]*?'reason', v_reason/i);

  // Check-in: valida reserva, bloqueia após checkout e mantém idempotência.
  assert.match(sql, /if v_reservation\.waitlist\s*or v_reservation\.canceled_at is not null/i);
  assert.match(sql, /v_assignment\.checked_out_at is not null then[\s\S]*?'RESERVATION_ALREADY_CHECKED_OUT'/i);
  assert.match(sql, /'alreadyCheckedIn', true/i);
  assert.match(sql, /'checkin_mesa_registrado'/i);

  // Atualização de capacidade continua bloqueando abaixo da ocupação.
  assert.match(sql, /v_occupancy := public\.table_assigned_people\(v_before\.id, null\)/i);
  assert.match(sql, /if p_capacity < v_occupancy then[\s\S]*?'TABLE_CAPACITY_BELOW_OCCUPANCY'/i);
});
