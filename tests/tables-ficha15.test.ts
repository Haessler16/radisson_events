import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore, readData } from '../lib/store/json-store.ts';
import { JsonTablesRepository } from '../lib/store/json-tables-repository.ts';
import { JsonTablesReadRepository } from '../lib/store/json-tables-read-repository.ts';
import {
  createTablesService,
  isTableError,
  TableError,
  type TableService,
} from '../lib/application/tables/index.ts';
import { TableReadService } from '../lib/application/tables/table-read-service.ts';
import { createPrincipal } from '../lib/application/access/principal.ts';
import {
  tableOccupancy,
  type TableAssignmentRecord,
  type TableReservationOccupancy,
  type TableType,
} from '../lib/domain/tables.ts';
import type { ReservationRecord } from '../lib/domain/types.ts';

const NATAL_2026 = '11111111-1111-4111-8111-111111111111';
const REVEILLON_2026 = '22222222-2222-4222-8222-222222222222';
const LEANDRO = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000006';
const OTHER_EMPLOYEE = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000007';
const STORE_ACTOR = { employeeId: LEANDRO, label: 'Leandro' };

type Role = 'admin' | 'eventos' | 'operator';

type Fixture = {
  store: JsonStore;
  repo: JsonTablesRepository;
  service: TableService;
  cleanup: () => Promise<void>;
};

async function createFixture(role: Role = 'admin'): Promise<Fixture> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-ficha15-'));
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
  role: Role = 'admin',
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
      guestName: overrides.guestName ?? 'Hóspede Ficha 15',
      phone: '(41) 99999-0000',
      bookingCode: overrides.bookingCode ?? 'F15-001',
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
  overrides: {
    eventId?: string;
    tableNumber: number;
    tableType?: TableType;
    capacity: number;
  },
) {
  return service.createTable({
    eventId: overrides.eventId ?? NATAL_2026,
    tableNumber: overrides.tableNumber,
    tableType: overrides.tableType ?? 'large',
    capacity: overrides.capacity,
  });
}

async function expectTableError(operation: () => Promise<unknown>, code: string) {
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(isTableError(error), `erro inesperado: ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

async function assignmentSnapshot(reservationId: string): Promise<TableAssignmentRecord> {
  const data = await readData();
  const assignment = data.tableAssignments?.find(
    (item) => item.reservationId === reservationId,
  );
  assert.ok(assignment, `atribuição histórica ausente para ${reservationId}`);
  return assignment;
}

test('Ficha 15 A: checkout libera capacidade operacional e preserva a atribuição histórica', async () => {
  await withFixture(async ({ store, service, repo }) => {
    const table = await addTable(service, {
      tableNumber: 1,
      tableType: 'four',
      capacity: 4,
    });
    const first = await makeReservation(store, {
      guestName: 'Reserva A',
      adults: 3,
      children: 1,
      bookingCode: 'A-4P',
    });
    const second = await makeReservation(store, {
      guestName: 'Reserva B',
      adults: 4,
      bookingCode: 'B-4P',
    });

    const assigned = await service.assignReservation({
      reservationId: first.id,
      tableId: table.id,
    });
    assert.equal(assigned.table.occupancy.assignedPeople, 4);
    assert.equal(assigned.table.occupancy.availableSeats, 0);
    assert.equal(assigned.table.occupancy.status, 'full');

    await service.checkInReservation({ reservationId: first.id, eventId: NATAL_2026 });
    let map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables[0]?.occupancy.assignedPeople, 4);
    assert.equal(map.tables[0]?.occupancy.availableSeats, 0);

    const beforeAssignment = await assignmentSnapshot(first.id);

    const checkedOut = await service.checkOutReservation({
      reservationId: first.id,
      eventId: NATAL_2026,
    });
    assert.equal(checkedOut.alreadyCheckedOut, false);
    assert.equal(checkedOut.assignment.id, beforeAssignment.id);

    map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables[0]?.occupancy.assignedPeople, 0);
    assert.equal(map.tables[0]?.occupancy.availableSeats, 4);
    assert.equal(map.tables[0]?.occupancy.status, 'available');
    assert.equal(map.tables[0]?.assignments.length, 1);
    assert.equal(map.tables[0]?.assignments[0]?.id, beforeAssignment.id);
    assert.equal(map.tables[0]?.assignments[0]?.arrivalStatus, 'checked_out');

    const readService = new TableReadService(
      new JsonTablesReadRepository(repo),
      createPrincipal({ userId: 'user-read', role: 'admin' }),
    );
    const readMap = await readService.getTableMap({ eventId: NATAL_2026 });
    assert.equal(readMap.tables[0]?.occupancy.assignedPeople, 0);
    assert.equal(readMap.tables[0]?.occupancy.availableSeats, 4);
    assert.equal(readMap.tables[0]?.assignments[0]?.checkedOutAt !== null, true);

    const historical = await assignmentSnapshot(first.id);
    assert.equal(historical.id, beforeAssignment.id);
    assert.equal(historical.assignedAt, beforeAssignment.assignedAt);
    assert.equal(historical.assignedByEmployeeId, beforeAssignment.assignedByEmployeeId);
    assert.equal(historical.assignedByUserId, beforeAssignment.assignedByUserId);
    assert.equal(historical.checkedInAt, beforeAssignment.checkedInAt);
    assert.equal(historical.checkedInByEmployeeId, beforeAssignment.checkedInByEmployeeId);
    assert.equal(historical.checkedInByUserId, beforeAssignment.checkedInByUserId);
    assert.ok(historical.checkedOutAt);
    assert.equal(historical.checkedOutByEmployeeId, LEANDRO);
    assert.equal(historical.checkedOutByUserId, 'user-admin');

    const reassigned = await service.assignReservation({
      reservationId: second.id,
      tableId: table.id,
    });
    assert.equal(reassigned.table.occupancy.assignedPeople, 4);
    assert.equal(reassigned.table.occupancy.availableSeats, 0);
    assert.equal(reassigned.table.occupancy.status, 'full');

    map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables[0]?.assignments.length, 2);
    assert.equal(
      map.tables[0]?.assignments.some(
        (item) => item.id === historical.id && item.checkedOutAt !== null,
      ),
      true,
    );
  });
});

test('Ficha 15 B: reabertura recupera ocupação e não excede a capacidade', async () => {
  await withFixture(async ({ store, service }) => {
    const table = await addTable(service, {
      tableNumber: 1,
      tableType: 'four',
      capacity: 4,
    });
    const first = await makeReservation(store, {
      guestName: 'Reabre A',
      adults: 4,
      bookingCode: 'REAB-A',
    });
    const second = await makeReservation(store, {
      guestName: 'Ocupa B',
      adults: 4,
      bookingCode: 'REAB-B',
    });
    await service.assignReservation({ reservationId: first.id, tableId: table.id });
    await service.checkInReservation({ reservationId: first.id, eventId: NATAL_2026 });
    const checkedOut = await service.checkOutReservation({
      reservationId: first.id,
      eventId: NATAL_2026,
    });
    const assignmentId = checkedOut.assignment.id;
    const checkInAt = checkedOut.assignment.checkedInAt;

    let map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables[0]?.occupancy.assignedPeople, 0);
    assert.equal(map.tables[0]?.occupancy.availableSeats, 4);

    // Preenche a mesa com outra reserva antes de tentar reabrir.
    await service.assignReservation({ reservationId: second.id, tableId: table.id });
    map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables[0]?.occupancy.assignedPeople, 4);
    const reopenAuditsBefore = (await store.snapshot()).auditLogs.filter(
      (log) => log.action === 'checkout_mesa_reaberto',
    ).length;

    await expectTableError(
      () =>
        service.reopenCheckout({
          reservationId: first.id,
          eventId: NATAL_2026,
          reason: 'Tentativa de reabrir sem capacidade disponível',
        }),
      'TABLE_CAPACITY_EXCEEDED',
    );
    map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables[0]?.occupancy.assignedPeople, 4);
    assert.equal(map.tables[0]?.occupancy.availableSeats, 0);
    assert.equal(
      map.tables[0]?.assignments.find((item) => item.id === assignmentId)?.checkedOutAt !== null,
      true,
    );
    assert.equal(
      (await store.snapshot()).auditLogs.filter((log) => log.action === 'checkout_mesa_reaberto')
        .length,
      reopenAuditsBefore,
    );

    // Libera a mesa e reabre: a mesma atribuição volta a consumir capacidade.
    await service.unassignReservation({ reservationId: second.id, eventId: NATAL_2026 });
    const reopened = await service.reopenCheckout({
      reservationId: first.id,
      eventId: NATAL_2026,
      reason: 'Cliente permaneceu no salão após o caixa',
    });
    assert.equal(reopened.assignment.id, assignmentId);
    assert.equal(reopened.assignment.checkedOutAt, null);
    assert.equal(reopened.assignment.checkedInAt, checkInAt);

    map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables[0]?.occupancy.assignedPeople, 4);
    assert.equal(map.tables[0]?.occupancy.availableSeats, 0);
    assert.equal(map.tables[0]?.occupancy.status, 'full');
    assert.equal(map.tables[0]?.assignments.length, 1);
    assert.equal(map.tables[0]?.assignments[0]?.id, assignmentId);
  });
});

test('Ficha 15 C: múltiplas atribuições históricas distinguem o que ocupa capacidade', async () => {
  await withFixture(async ({ store, service }) => {
    const table = await addTable(service, {
      tableNumber: 1,
      tableType: 'large',
      capacity: 6,
    });
    const done = await makeReservation(store, {
      guestName: 'Já saiu',
      adults: 3,
      children: 1,
      courtesy: 0,
      bookingCode: 'HIS-1',
    });
    const active = await makeReservation(store, {
      guestName: 'Ainda presente',
      adults: 1,
      children: 0,
      courtesy: 1,
      bookingCode: 'HIS-2',
    });

    await service.assignReservation({ reservationId: done.id, tableId: table.id });
    await service.checkInReservation({ reservationId: done.id, eventId: NATAL_2026 });
    await service.checkOutReservation({ reservationId: done.id, eventId: NATAL_2026 });
    await service.assignReservation({ reservationId: active.id, tableId: table.id });

    const doneBefore = await assignmentSnapshot(done.id);
    const activeBefore = await assignmentSnapshot(active.id);

    const map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables[0]?.assignments.length, 2);
    assert.equal(map.tables[0]?.occupancy.assignedPeople, 2);
    assert.equal(map.tables[0]?.occupancy.availableSeats, 4);
    assert.equal(map.tables[0]?.occupancy.status, 'partial');

    // Histórico da reserva com checkout permanece intacto.
    const doneAfter = await assignmentSnapshot(done.id);
    assert.deepEqual(doneAfter, doneBefore);
    assert.equal(doneAfter.checkedInAt !== null, true);
    assert.equal(doneAfter.checkedOutAt !== null, true);
    const activeAfter = await assignmentSnapshot(active.id);
    assert.deepEqual(activeAfter, activeBefore);
    assert.equal(activeAfter.checkedOutAt, null);

    // A reserva ativa ainda consome capacidade e pode fazer checkout.
    await service.checkInReservation({ reservationId: active.id, eventId: NATAL_2026 });
    const activeOut = await service.checkOutReservation({
      reservationId: active.id,
      eventId: NATAL_2026,
    });
    assert.equal(activeOut.assignment.id, activeBefore.id);
    const afterAll = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(afterAll.tables[0]?.occupancy.assignedPeople, 0);
    assert.equal(afterAll.tables[0]?.occupancy.availableSeats, 6);
    assert.equal(afterAll.tables[0]?.assignments.length, 2);
  });
});

test('Ficha 15 D: concorrência, canceladas/lista de espera e permissões', async () => {
  await withFixture(async ({ store, service }) => {
    const table = await addTable(service, {
      tableNumber: 1,
      tableType: 'four',
      capacity: 4,
    });
    const left = await makeReservation(store, {
      guestName: 'Corrida A',
      adults: 4,
      bookingCode: 'RACE-A',
    });
    const right = await makeReservation(store, {
      guestName: 'Corrida B',
      adults: 4,
      bookingCode: 'RACE-B',
    });

    const makeService = (userId: string) =>
      createTablesService(
        new JsonTablesRepository({
          actor: { userId, employeeId: userId === 'user-a' ? LEANDRO : OTHER_EMPLOYEE },
        }),
        createPrincipal({ userId, role: 'admin' }),
      );
    const serviceA = makeService('user-a');
    const serviceB = makeService('user-b');

    const race = await Promise.allSettled([
      serviceA.assignReservation({ reservationId: left.id, tableId: table.id }),
      serviceB.assignReservation({ reservationId: right.id, tableId: table.id }),
    ]);
    assert.equal(race.filter((item) => item.status === 'fulfilled').length, 1);
    const rejected = race.find((item): item is PromiseRejectedResult => item.status === 'rejected');
    assert.ok(rejected);
    assert.ok(rejected.reason instanceof TableError);
    assert.equal(rejected.reason.code, 'TABLE_CAPACITY_EXCEEDED');

    let map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables[0]?.occupancy.assignedPeople, 4);
    assert.equal(map.tables[0]?.assignments.length, 1);

    // Reabertura e nova atribuição concorrem pela mesma vaga operacional.
    const reopenTable = await addTable(service, {
      tableNumber: 2,
      tableType: 'four',
      capacity: 4,
    });
    const reopenRes = await makeReservation(store, {
      guestName: 'Reabre concorrente',
      adults: 4,
      bookingCode: 'RACE-R',
    });
    const newRes = await makeReservation(store, {
      guestName: 'Nova concorrente',
      adults: 4,
      bookingCode: 'RACE-N',
    });
    await service.assignReservation({ reservationId: reopenRes.id, tableId: reopenTable.id });
    await service.checkInReservation({ reservationId: reopenRes.id, eventId: NATAL_2026 });
    await service.checkOutReservation({ reservationId: reopenRes.id, eventId: NATAL_2026 });

    const raceReopen = await Promise.allSettled([
      serviceA.reopenCheckout({
        reservationId: reopenRes.id,
        eventId: NATAL_2026,
        reason: 'Reabrir durante concorrência de capacidade',
      }),
      serviceB.assignReservation({ reservationId: newRes.id, tableId: reopenTable.id }),
    ]);
    assert.equal(raceReopen.filter((item) => item.status === 'fulfilled').length, 1);
    const reopenRejected = raceReopen.find(
      (item): item is PromiseRejectedResult => item.status === 'rejected',
    );
    assert.ok(reopenRejected);
    assert.ok(reopenRejected.reason instanceof TableError);
    assert.equal(reopenRejected.reason.code, 'TABLE_CAPACITY_EXCEEDED');

    map = await service.getTableMap({ eventId: NATAL_2026 });
    const target = map.tables.find((item) => item.id === reopenTable.id);
    assert.equal(target?.occupancy.assignedPeople, 4);
    assert.equal(target?.occupancy.availableSeats, 0);

    // Cancelada e lista de espera não consomem capacidade.
    for (const kind of ['canceled', 'waitlist'] as const) {
      const stateTable = await addTable(service, {
        tableNumber: kind === 'canceled' ? 3 : 4,
        tableType: 'four',
        capacity: 4,
      });
      const reservation = await makeReservation(store, {
        guestName: `Reserva ${kind}`,
        adults: 2,
        bookingCode: `STATE-${kind}`,
      });
      await service.assignReservation({
        reservationId: reservation.id,
        tableId: stateTable.id,
      });
      let stateMap = await service.getTableMap({ eventId: NATAL_2026 });
      assert.equal(
        stateMap.tables.find((item) => item.id === stateTable.id)?.occupancy.assignedPeople,
        2,
      );
      await store.setReservationState(
        reservation.id,
        kind === 'canceled'
          ? { canceled: true, reason: 'Cliente desistiu da reserva' }
          : { waitlist: true, reason: 'Aguardando confirmação do cliente' },
        STORE_ACTOR,
      );
      stateMap = await service.getTableMap({ eventId: NATAL_2026 });
      assert.equal(
        stateMap.tables.find((item) => item.id === stateTable.id)?.occupancy.assignedPeople,
        0,
      );
      assert.equal(
        stateMap.tables.find((item) => item.id === stateTable.id)?.assignments.length,
        1,
      );
    }

    // Operador sem permissão administrativa não cria, atribui, faz checkout nem reabre.
    const operator = createTablesService(
      new JsonTablesRepository({
        actor: { userId: 'user-op', employeeId: LEANDRO },
      }),
      createPrincipal({ userId: 'user-op', role: 'operator' }),
    );
    await expectTableError(
      () =>
        operator.createTable({
          eventId: NATAL_2026,
          tableNumber: 99,
          tableType: 'two',
          capacity: 2,
        }),
      'FORBIDDEN',
    );
    const operatorTarget = await makeReservation(store, {
      guestName: 'Sem permissão',
      adults: 2,
      bookingCode: 'PERM-OP',
    });
    await expectTableError(
      () =>
        operator.assignReservation({
          reservationId: operatorTarget.id,
          tableId: table.id,
        }),
      'FORBIDDEN',
    );
    const checkedInTarget = await makeReservation(store, {
      guestName: 'Sem permissão checkout',
      adults: 2,
      bookingCode: 'PERM-CO',
    });
    const permTable = await addTable(service, {
      tableNumber: 5,
      tableType: 'four',
      capacity: 4,
    });
    await service.assignReservation({
      reservationId: checkedInTarget.id,
      tableId: permTable.id,
    });
    await service.checkInReservation({
      reservationId: checkedInTarget.id,
      eventId: NATAL_2026,
    });
    await expectTableError(
      () =>
        operator.checkOutReservation({
          reservationId: checkedInTarget.id,
          eventId: NATAL_2026,
        }),
      'FORBIDDEN',
    );
    await service.checkOutReservation({
      reservationId: checkedInTarget.id,
      eventId: NATAL_2026,
    });
    await expectTableError(
      () =>
        operator.reopenCheckout({
          reservationId: checkedInTarget.id,
          eventId: NATAL_2026,
          reason: 'Sem permissão para reabrir checkout',
        }),
      'FORBIDDEN',
    );
    await expectTableError(
      () =>
        service.checkOutReservation({
          reservationId: checkedInTarget.id,
          eventId: REVEILLON_2026,
        }),
      'EVENT_MISMATCH',
    );
  });
});

test('Ficha 15 E: compatibilidade com capacidades 2/4/6/8/10 e contagem de pessoas', async () => {
  await withFixture(async ({ store, service }) => {
    const cases: Array<{
      tableType: TableType;
      capacity: number;
      adults: number;
      children: number;
      courtesy: number;
    }> = [
      { tableType: 'two', capacity: 2, adults: 1, children: 0, courtesy: 1 },
      { tableType: 'four', capacity: 4, adults: 2, children: 1, courtesy: 1 },
      { tableType: 'large', capacity: 6, adults: 3, children: 2, courtesy: 1 },
      { tableType: 'large', capacity: 8, adults: 4, children: 3, courtesy: 1 },
      { tableType: 'large', capacity: 10, adults: 5, children: 3, courtesy: 2 },
    ];
    for (let index = 0; index < cases.length; index += 1) {
      const item = cases[index]!;
      const table = await addTable(service, {
        tableNumber: index + 1,
        tableType: item.tableType,
        capacity: item.capacity,
      });
      const reservation = await makeReservation(store, {
        guestName: `Capacidade ${item.capacity}`,
        adults: item.adults,
        children: item.children,
        courtesy: item.courtesy,
        bookingCode: `CAP-${item.capacity}`,
      });
      const people = item.adults + item.children + item.courtesy;
      assert.equal(people, item.capacity);
      const assigned = await service.assignReservation({
        reservationId: reservation.id,
        tableId: table.id,
      });
      assert.equal(assigned.table.occupancy.assignedPeople, people);
      assert.equal(assigned.table.occupancy.availableSeats, 0);
      assert.equal(assigned.table.occupancy.status, 'full');

      await service.checkInReservation({ reservationId: reservation.id, eventId: NATAL_2026 });
      const stillOccupied = await service.getTableMap({ eventId: NATAL_2026 });
      assert.equal(
        stillOccupied.tables.find((entry) => entry.id === table.id)?.occupancy.assignedPeople,
        people,
      );

      await service.checkOutReservation({ reservationId: reservation.id, eventId: NATAL_2026 });
      const released = await service.getTableMap({ eventId: NATAL_2026 });
      const after = released.tables.find((entry) => entry.id === table.id);
      assert.equal(after?.occupancy.assignedPeople, 0);
      assert.equal(after?.occupancy.availableSeats, item.capacity);
      assert.equal(after?.occupancy.status, 'available');
      assert.equal(after?.assignments.length, 1);
    }

    // Regra pura de domínio: misturas de checkouts, canceladas e lista de espera.
    const reservation = (
      id: string,
      adults: number,
      children: number,
      courtesy: number,
      canceledAt: string | null = null,
      waitlist = false,
    ): TableReservationOccupancy => ({
      id,
      eventId: NATAL_2026,
      guestName: id,
      bookingCode: id,
      adults,
      children,
      courtesy,
      waitlist,
      canceledAt,
    });
    const occupancy = tableOccupancy(
      { id: 'table-domain', capacity: 10 },
      [
        { eventTableId: 'table-domain', checkedOutAt: null, reservation: reservation('r1', 2, 1, 0) },
        {
          eventTableId: 'table-domain',
          checkedOutAt: '2026-12-01T13:00:00.000Z',
          reservation: reservation('r2', 3, 0, 1),
        },
        {
          eventTableId: 'table-domain',
          checkedOutAt: null,
          reservation: reservation('r3', 2, 0, 0, '2026-12-01T10:00:00.000Z'),
        },
        {
          eventTableId: 'table-domain',
          checkedOutAt: null,
          reservation: reservation('r4', 2, 0, 0, null, true),
        },
        { eventTableId: 'other-table', checkedOutAt: null, reservation: reservation('r5', 4, 0, 0) },
      ],
    );
    assert.equal(occupancy.assignedPeople, 3);
    assert.equal(occupancy.availableSeats, 7);
    assert.equal(occupancy.status, 'partial');
  });
});

test('Ficha 15 migration 0020: ocupação sem checkout, trigger e reabertura com capacidade', async () => {
  const sql = await fs.readFile(
    path.resolve('supabase/migrations/0020_operational_table_occupancy.sql'),
    'utf8',
  );

  assert.match(sql, /create or replace function public\.table_assigned_people\(/i);
  assert.match(sql, /security definer/i);
  assert.match(sql, /set search_path = public, pg_temp/i);
  assert.match(sql, /a\.checked_out_at is null/i);
  assert.match(sql, /r\.canceled_at is null/i);
  assert.match(sql, /r\.waitlist = false/i);
  assert.match(
    sql,
    /revoke all on function public\.table_assigned_people\(uuid, uuid\) from public;/i,
  );
  assert.match(
    sql,
    /revoke all on function public\.table_assigned_people\(uuid, uuid\) from anon;/i,
  );
  assert.match(
    sql,
    /revoke all on function public\.table_assigned_people\(uuid, uuid\) from authenticated;/i,
  );

  assert.match(sql, /create or replace function public\.reservations_guard_update_table_assignment\(/i);
  assert.match(sql, /v_assignment\.checked_out_at is null/i);
  assert.match(sql, /table_assigned_people\(v_table\.id, old\.id\)/i);
  assert.match(
    sql,
    /revoke all on function public\.reservations_guard_update_table_assignment\(\) from public;/i,
  );

  assert.match(sql, /create or replace function public\.reopen_table_reservation_checkout\(/i);
  assert.match(sql, /pg_advisory_xact_lock\(hashtext\('event_tables\|' \|\| p_event_id::text\)\)/i);
  assert.match(sql, /from public\.event_tables[\s\S]*?for update/i);
  assert.match(sql, /table_assigned_people\(v_table\.id, v_assignment\.reservation_id\)/i);
  assert.match(sql, /if v_occupancy \+ v_guests > v_table\.capacity then/i);
  assert.match(sql, /'TABLE_CAPACITY_EXCEEDED'/i);
  assert.match(sql, /char_length\(v_reason\) < 5/i);
  assert.match(sql, /char_length\(v_reason\) > 500/i);
  assert.match(
    sql,
    /set checked_out_at = null,\s*checked_out_by_employee_id = null,\s*checked_out_by_user_id = null/i,
  );
  assert.doesNotMatch(sql, /set checked_out_at = null[\s\S]{0,220}checked_in_at\s*=/i);
  assert.match(sql, /'checkout_mesa_reaberto'[\s\S]*?'reason', v_reason/i);
  assert.match(
    sql,
    /grant execute on function public\.reopen_table_reservation_checkout\(uuid, uuid, text, text\)\s*to authenticated;/i,
  );
  assert.match(
    sql,
    /revoke all on function public\.reopen_table_reservation_checkout\(uuid, uuid, text, text\) from anon;/i,
  );

  assert.doesNotMatch(sql, /service_role/i);
  assert.doesNotMatch(sql, /delete from public\.table_assignments/i);
  assert.doesNotMatch(sql, /update public\.table_assignments\s+set[^;]*checked_in_at/i);
});
