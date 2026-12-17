import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../lib/store/json-store.ts';
import { JsonTablesRepository } from '../lib/store/json-tables-repository.ts';
import {
  TableError,
  createTablesService,
  isTableError,
  type TableService,
} from '../lib/application/tables/index.ts';
import { createPrincipal, type Principal } from '../lib/application/access/principal.ts';
import { SupabaseTablesRepository, type TablesRestClient } from '../lib/supabase/tables-repository.ts';
import { AppError } from '../lib/security/errors.ts';
import type { AppRole } from '../lib/security/permissions.ts';
import type { ReservationRecord } from '../lib/domain/types.ts';

const NATAL_2026 = '11111111-1111-4111-8111-111111111111';
const REVEILLON_2026 = '22222222-2222-4222-8222-222222222222';
const LEANDRO = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000006';
const STORE_ACTOR = { employeeId: LEANDRO, label: 'Leandro' };

type Fixture = {
  dir: string;
  store: JsonStore;
  repo: JsonTablesRepository;
  service: TableService;
  cleanup: () => Promise<void>;
};

async function createFixture(role: AppRole = 'admin'): Promise<Fixture> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-tables-'));
  process.env.DATA_FILE = path.join(dir, 'db.json');
  const store = new JsonStore();
  const repo = new JsonTablesRepository({
    actor: { userId: `user-${role}`, employeeId: LEANDRO },
  });
  const service = createTablesService(repo, createPrincipal({ userId: `user-${role}`, role }));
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
  role: AppRole,
  run: (fixture: Fixture) => Promise<T>,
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
    initialPaymentCents?: number;
  } = {},
): Promise<ReservationRecord> {
  return store.createReservation(
    {
      eventId: overrides.eventId ?? NATAL_2026,
      employeeId: LEANDRO,
      guestName: overrides.guestName ?? 'Hóspede Mesa',
      phone: '(41) 99999-0000',
      bookingCode: '',
      stay: false,
      adults: overrides.adults ?? 2,
      children: overrides.children ?? 0,
      courtesy: overrides.courtesy ?? 0,
      notes: 'nota privada que não deve sair no DTO',
      initialPaymentCents: overrides.initialPaymentCents ?? 0,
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
    tableType: 'two' | 'four' | 'large';
    capacity: number;
  }> = {},
) {
  return service.createTable({
    eventId: overrides.eventId ?? NATAL_2026,
    tableNumber: overrides.tableNumber ?? 1,
    tableType: overrides.tableType ?? 'four',
    capacity: overrides.capacity ?? 4,
  });
}

async function expectTableError(
  operation: () => Promise<unknown>,
  code: string,
): Promise<void> {
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(isTableError(error), `erro inesperado: ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

test('mesas: capacidade 2, 4, 6 e 8, cortesias e pagamento pendente', async () => {
  await withFixture('admin', async ({ store, service }) => {
    const pending = await makeReservation(store, {
      guestName: 'Sem pagamento',
      adults: 2,
      initialPaymentCents: 0,
    });
    const snapshot = await store.snapshot();
    const pendingView = snapshot.reservations.find((item) => item.id === pending.id);
    assert.equal(pendingView?.status, 'Aguardando pagamento');

    const tableTwo = await addTable(service, { tableNumber: 1, tableType: 'two', capacity: 2 });
    const assignedTwo = await service.assignReservation({
      reservationId: pending.id,
      tableId: tableTwo.id,
    });
    assert.equal(assignedTwo.table.occupancy.status, 'full');
    assert.equal(assignedTwo.table.occupancy.assignedPeople, 2);
    assert.equal(assignedTwo.table.occupancy.availableSeats, 0);
    assert.equal(assignedTwo.assignment.reservation.totalGuests, 2);
    assert.equal('phone' in assignedTwo.assignment.reservation, false);
    assert.equal('notes' in assignedTwo.assignment.reservation, false);

    const tableFour = await addTable(service, { tableNumber: 2, tableType: 'four', capacity: 4 });
    const r1 = await makeReservation(store, { guestName: 'Mesa 4 A', adults: 2 });
    const r2 = await makeReservation(store, { guestName: 'Mesa 4 B', adults: 2 });
    const r3 = await makeReservation(store, { guestName: 'Mesa 4 C', adults: 1 });
    const first = await service.assignReservation({ reservationId: r1.id, tableId: tableFour.id });
    assert.equal(first.table.occupancy.status, 'partial');
    assert.equal(first.table.occupancy.assignedPeople, 2);
    assert.equal(first.table.occupancy.availableSeats, 2);
    const second = await service.assignReservation({ reservationId: r2.id, tableId: tableFour.id });
    assert.equal(second.table.occupancy.status, 'full');
    assert.equal(second.table.occupancy.assignedPeople, 4);
    await expectTableError(
      () => service.assignReservation({ reservationId: r3.id, tableId: tableFour.id }),
      'TABLE_CAPACITY_EXCEEDED',
    );
    assert.equal(await service.getReservationAssignment({ reservationId: r3.id }), null);

    const tableSix = await addTable(service, { tableNumber: 3, tableType: 'large', capacity: 6 });
    const r4 = await makeReservation(store, { guestName: 'Mesa 6 A', adults: 4 });
    const r5 = await makeReservation(store, { guestName: 'Mesa 6 B', adults: 2 });
    await service.assignReservation({ reservationId: r4.id, tableId: tableSix.id });
    const fullSix = await service.assignReservation({ reservationId: r5.id, tableId: tableSix.id });
    assert.equal(fullSix.table.occupancy.status, 'full');
    assert.equal(fullSix.table.occupancy.assignedPeople, 6);

    const tableEight = await addTable(service, { tableNumber: 4, tableType: 'large', capacity: 8 });
    const r6 = await makeReservation(store, { guestName: 'Mesa 8', adults: 6, children: 2 });
    const fullEight = await service.assignReservation({ reservationId: r6.id, tableId: tableEight.id });
    assert.equal(fullEight.table.occupancy.status, 'full');
    assert.equal(fullEight.table.occupancy.assignedPeople, 8);

    const tableCourtesy = await addTable(service, {
      tableNumber: 5,
      tableType: 'two',
      capacity: 2,
    });
    const courtesy = await makeReservation(store, {
      guestName: 'Cortesia ocupa lugar',
      adults: 1,
      courtesy: 1,
    });
    const courtesyResult = await service.assignReservation({
      reservationId: courtesy.id,
      tableId: tableCourtesy.id,
    });
    assert.equal(courtesyResult.assignment.reservation.totalGuests, 2);
    assert.equal(courtesyResult.table.occupancy.status, 'full');
    assert.equal(courtesyResult.table.occupancy.assignedPeople, 2);
  });
});

test('mesas: estados derivados e exclusão de canceladas e lista de espera', async () => {
  await withFixture('admin', async ({ store, service }) => {
    const table = await addTable(service, { tableNumber: 1, tableType: 'four', capacity: 4 });
    const emptyMap = await service.getTableMap({ eventId: NATAL_2026 });
    const empty = emptyMap.tables.find((item) => item.id === table.id);
    assert.equal(empty?.occupancy.status, 'available');
    assert.equal(empty?.occupancy.assignedPeople, 0);

    const r1 = await makeReservation(store, { guestName: 'Parcial', adults: 2 });
    const r2 = await makeReservation(store, { guestName: 'Completa', adults: 2 });
    await service.assignReservation({ reservationId: r1.id, tableId: table.id });
    let map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables.find((item) => item.id === table.id)?.occupancy.status, 'partial');
    await service.assignReservation({ reservationId: r2.id, tableId: table.id });
    map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables.find((item) => item.id === table.id)?.occupancy.status, 'full');

    const tableCanceled = await addTable(service, {
      tableNumber: 2,
      tableType: 'two',
      capacity: 2,
    });
    const canceled = await makeReservation(store, { guestName: 'Cancelada', adults: 2 });
    await service.assignReservation({ reservationId: canceled.id, tableId: tableCanceled.id });
    await store.setReservationState(
      canceled.id,
      { canceled: true, reason: 'Cliente desistiu da reserva' },
      STORE_ACTOR,
    );
    map = await service.getTableMap({ eventId: NATAL_2026 });
    const canceledTable = map.tables.find((item) => item.id === tableCanceled.id);
    assert.equal(canceledTable?.occupancy.status, 'available');
    assert.equal(canceledTable?.occupancy.assignedPeople, 0);
    assert.equal(canceledTable?.assignments[0]?.reservation.assignable, false);

    const tableWaitlist = await addTable(service, {
      tableNumber: 3,
      tableType: 'two',
      capacity: 2,
    });
    const waitlist = await makeReservation(store, { guestName: 'Espera', adults: 2 });
    await service.assignReservation({ reservationId: waitlist.id, tableId: tableWaitlist.id });
    await store.setReservationState(
      waitlist.id,
      { waitlist: true, reason: 'Aguardando confirmação do cliente' },
      STORE_ACTOR,
    );
    map = await service.getTableMap({ eventId: NATAL_2026 });
    const waitlistTable = map.tables.find((item) => item.id === tableWaitlist.id);
    assert.equal(waitlistTable?.occupancy.status, 'available');
    assert.equal(waitlistTable?.occupancy.assignedPeople, 0);
    assert.equal(waitlistTable?.assignments[0]?.reservation.assignable, false);
  });
});

test('mesas: integridade de atribuição, reatribuição atômica e edição', async () => {
  await withFixture('admin', async ({ store, service, repo }) => {
    const tableA = await addTable(service, { tableNumber: 1, tableType: 'four', capacity: 4 });
    const tableB = await addTable(service, { tableNumber: 2, tableType: 'four', capacity: 4 });
    const reservation = await makeReservation(store, { guestName: 'Móvel', adults: 2 });

    const first = await service.assignReservation({
      reservationId: reservation.id,
      tableId: tableA.id,
    });
    assert.equal(first.previousTableId, null);

    const moved = await service.assignReservation({
      reservationId: reservation.id,
      tableId: tableB.id,
    });
    assert.equal(moved.previousTableId, tableA.id);
    const map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables.find((item) => item.id === tableA.id)?.occupancy.assignedPeople, 0);
    assert.equal(map.tables.find((item) => item.id === tableB.id)?.occupancy.assignedPeople, 2);
    assert.equal((await service.listAssignments({ eventId: NATAL_2026 })).length, 1);

    // Reserva não pode ocupar duas mesas e a falha não desfaz a mesa original.
    const fillerB = await makeReservation(store, { guestName: 'Ocupa B', adults: 2 });
    await service.assignReservation({ reservationId: fillerB.id, tableId: tableB.id });
    const fillerA = await makeReservation(store, { guestName: 'Ocupa A', adults: 4 });
    await service.assignReservation({ reservationId: fillerA.id, tableId: tableA.id });
    await expectTableError(
      () => service.assignReservation({ reservationId: reservation.id, tableId: tableA.id }),
      'TABLE_CAPACITY_EXCEEDED',
    );
    const tableC = await addTable(service, { tableNumber: 3, tableType: 'two', capacity: 2 });
    const blocker = await makeReservation(store, { guestName: 'Bloqueia C', adults: 2 });
    await service.assignReservation({ reservationId: blocker.id, tableId: tableC.id });
    await expectTableError(
      () => service.assignReservation({ reservationId: reservation.id, tableId: tableC.id }),
      'TABLE_CAPACITY_EXCEEDED',
    );
    const stillThere = await service.getReservationAssignment({ reservationId: reservation.id });
    assert.equal(stillThere?.tableId, tableB.id);

    // Outra edição.
    const reveillonTable = await addTable(service, {
      eventId: REVEILLON_2026,
      tableNumber: 1,
      tableType: 'four',
      capacity: 4,
    });
    const natalReservation = await makeReservation(store, { guestName: 'Natal', adults: 2 });
    await expectTableError(
      () => service.assignReservation({ reservationId: natalReservation.id, tableId: reveillonTable.id }),
      'EVENT_MISMATCH',
    );

    // Mesa inativa.
    const inactiveTable = await addTable(service, {
      tableNumber: 4,
      tableType: 'two',
      capacity: 2,
    });
    await service.setTableActive({
      eventId: NATAL_2026,
      tableId: inactiveTable.id,
      active: false,
    });
    await expectTableError(
      () => service.assignReservation({ reservationId: natalReservation.id, tableId: inactiveTable.id }),
      'TABLE_INACTIVE',
    );

    // Cancelada / lista de espera não podem ser atribuídas.
    const canceled = await makeReservation(store, { guestName: 'Cancelada', adults: 2 });
    await store.setReservationState(
      canceled.id,
      { canceled: true, reason: 'Cliente desistiu da reserva' },
      STORE_ACTOR,
    );
    await expectTableError(
      () => service.assignReservation({ reservationId: canceled.id, tableId: tableA.id }),
      'RESERVATION_NOT_ASSIGNABLE',
    );

    // Reserva inexistente / mesa inexistente.
    await expectTableError(
      () =>
        service.assignReservation({
          reservationId: '00000000-0000-4000-8000-000000000001',
          tableId: tableA.id,
        }),
      'RESERVATION_NOT_FOUND',
    );
    await expectTableError(
      () =>
        service.assignReservation({
          reservationId: natalReservation.id,
          tableId: '00000000-0000-4000-8000-000000000002',
        }),
      'TABLE_NOT_FOUND',
    );

    // Mapa de mesas não inclui mesas/atribuições em GET /api/state.
    const stateSnapshot = await store.snapshot();
    assert.equal('eventTables' in stateSnapshot, false);
    assert.equal('tableAssignments' in stateSnapshot, false);
  });
});

test('mesas: capacidade mínima, desativação, desasignação e check-in', async () => {
  await withFixture('admin', async ({ store, service }) => {
    const large = await addTable(service, { tableNumber: 1, tableType: 'large', capacity: 8 });
    const group = await makeReservation(store, {
      guestName: 'Grupo grande',
      adults: 5,
      children: 2,
    });
    await service.assignReservation({ reservationId: group.id, tableId: large.id });
    await expectTableError(
      () =>
        service.updateTable({
          eventId: NATAL_2026,
          tableId: large.id,
          tableNumber: 1,
          tableType: 'large',
          capacity: 6,
          active: true,
        }),
      'TABLE_CAPACITY_BELOW_OCCUPANCY',
    );
    await expectTableError(
      () =>
        service.setTableActive({
          eventId: NATAL_2026,
          tableId: large.id,
          active: false,
        }),
      'TABLE_HAS_ASSIGNMENTS',
    );
    await expectTableError(
      () =>
        service.updateTable({
          eventId: NATAL_2026,
          tableId: large.id,
          tableNumber: 1,
          tableType: 'large',
          capacity: 8,
          active: false,
        }),
      'TABLE_HAS_ASSIGNMENTS',
    );

    const table = await addTable(service, { tableNumber: 2, tableType: 'four', capacity: 4 });
    const reservation = await makeReservation(store, { guestName: 'Check-in', adults: 2 });
    await service.assignReservation({ reservationId: reservation.id, tableId: table.id });
    const before = await service.getTableMap({ eventId: NATAL_2026 });
    const occupancyBefore = before.tables.find((item) => item.id === table.id)?.occupancy;
    assert.equal(occupancyBefore?.assignedPeople, 2);
    assert.equal(occupancyBefore?.status, 'partial');

    const checked = await service.checkInReservation({
      reservationId: reservation.id,
      eventId: NATAL_2026,
    });
    assert.equal(checked.alreadyCheckedIn, false);
    assert.ok(checked.assignment.checkedInAt);
    assert.equal(checked.assignment.checkedInByUserId, 'user-admin');

    const after = await service.getTableMap({ eventId: NATAL_2026 });
    assert.deepEqual(after.tables.find((item) => item.id === table.id)?.occupancy, occupancyBefore);

    const repeated = await service.checkInReservation({
      reservationId: reservation.id,
      eventId: NATAL_2026,
    });
    assert.equal(repeated.alreadyCheckedIn, true);
    assert.equal(repeated.assignment.checkedInAt, checked.assignment.checkedInAt);

    const snapshot = await store.snapshot();
    const checkinAudits = snapshot.auditLogs.filter(
      (log) => log.action === 'checkin_mesa_registrado',
    );
    assert.equal(checkinAudits.length, 1);

    const unassigned = await service.unassignReservation({
      reservationId: reservation.id,
      eventId: NATAL_2026,
    });
    assert.equal(unassigned.removed, true);
    assert.equal(unassigned.previousTableId, table.id);
    assert.equal(await service.getReservationAssignment({ reservationId: reservation.id }), null);
    assert.equal((await service.listAssignments({ eventId: NATAL_2026 })).some((item) => item.reservationId === reservation.id), false);
    await expectTableError(
      () =>
        service.unassignReservation({
          reservationId: reservation.id,
          eventId: NATAL_2026,
        }),
      'RESERVATION_NOT_ASSIGNED',
    );
    await expectTableError(
      () =>
        service.unassignReservation({
          reservationId: group.id,
          eventId: REVEILLON_2026,
        }),
      'EVENT_MISMATCH',
    );

    const unassignAudits = (await store.snapshot()).auditLogs.filter(
      (log) => log.action === 'reserva_desassinalada_mesa',
    );
    assert.equal(unassignAudits.length, 1);
    assert.equal(unassignAudits[0]?.entityType, 'table_assignment');

    // Depois de desasignar, a mesa pode ser desativada.
    const deactivated = await service.setTableActive({
      eventId: NATAL_2026,
      tableId: table.id,
      active: false,
    });
    assert.equal(deactivated.active, false);
  });
});

test('mesas: layout, renumeração, criação e validações de administração', async () => {
  await withFixture('admin', async ({ store, service }) => {
    const table1 = await addTable(service, { tableNumber: 1, tableType: 'four', capacity: 4 });
    const table2 = await addTable(service, { tableNumber: 2, tableType: 'two', capacity: 2 });
    const table3 = await addTable(service, { tableNumber: 3, tableType: 'large', capacity: 6 });

    const reservation = await makeReservation(store, { guestName: 'Layout', adults: 2 });
    await service.assignReservation({ reservationId: reservation.id, tableId: table1.id });

    const layoutResult = await service.saveLayout({
      eventId: NATAL_2026,
      items: [
        { tableId: table1.id, positionX: 0.25, positionY: 0.75, rotation: 90 },
        { tableId: table2.id, positionX: 0.1, positionY: 0.2, rotation: 45 },
      ],
    });
    assert.equal(layoutResult.updatedCount, 2);
    const tables = await service.listTables({ eventId: NATAL_2026 });
    const moved = tables.find((item) => item.id === table1.id);
    assert.equal(moved?.positionX, 0.25);
    assert.equal(moved?.positionY, 0.75);
    assert.equal(moved?.rotation, 90);
    assert.equal(moved?.occupancy.assignedPeople, 2);

    await expectTableError(
      () =>
        service.saveLayout({
          eventId: NATAL_2026,
          items: [{ tableId: table1.id, positionX: 1.5, positionY: 0.5, rotation: 0 }],
        }),
      'INVALID_INPUT',
    );

    const reveillonTable = await addTable(service, {
      eventId: REVEILLON_2026,
      tableNumber: 1,
      tableType: 'four',
      capacity: 4,
    });
    await expectTableError(
      () =>
        service.saveLayout({
          eventId: NATAL_2026,
          items: [{ tableId: reveillonTable.id, positionX: 0.2, positionY: 0.2, rotation: 0 }],
        }),
      'EVENT_MISMATCH',
    );

    // Troca 1 <-> 2 sem conflito de unicidade.
    const renumbered = await service.renumberTables({
      eventId: NATAL_2026,
      items: [
        { tableId: table1.id, tableNumber: 2 },
        { tableId: table2.id, tableNumber: 1 },
      ],
    });
    assert.equal(renumbered.updatedCount, 2);
    const afterSwap = await service.listTables({ eventId: NATAL_2026 });
    assert.equal(afterSwap.find((item) => item.id === table1.id)?.tableNumber, 2);
    assert.equal(afterSwap.find((item) => item.id === table2.id)?.tableNumber, 1);

    // Colisão com mesa não incluída na renumeração.
    await expectTableError(
      () =>
        service.renumberTables({
          eventId: NATAL_2026,
          items: [{ tableId: table1.id, tableNumber: 3 }],
        }),
      'TABLE_NUMBER_CONFLICT',
    );
    // Duplicidade no próprio pedido.
    await expectTableError(
      () =>
        service.renumberTables({
          eventId: NATAL_2026,
          items: [
            { tableId: table1.id, tableNumber: 10 },
            { tableId: table2.id, tableNumber: 10 },
          ],
        }),
      'INVALID_INPUT',
    );

    // Capacidade incompatível com o tipo.
    await expectTableError(
      () => addTable(service, { tableNumber: 10, tableType: 'two', capacity: 6 }),
      'INVALID_INPUT',
    );
    // Número repetido.
    await expectTableError(
      () => addTable(service, { tableNumber: 3, tableType: 'two', capacity: 2 }),
      'TABLE_NUMBER_CONFLICT',
    );
    // Evento inexistente.
    await expectTableError(
      () =>
        service.createTable({
          eventId: '00000000-0000-4000-8000-000000000099',
          tableNumber: 99,
          tableType: 'two',
          capacity: 2,
        }),
      'EVENT_NOT_FOUND',
    );

    // Layout e renumeração auditados.
    const audits = (await store.snapshot()).auditLogs;
    assert.ok(audits.some((log) => log.action === 'layout_mesas_atualizado'));
    assert.ok(audits.some((log) => log.action === 'mesa_renumerada'));
    assert.ok(audits.some((log) => log.action === 'mesa_criada'));

    // table3 permanece com o número original e pode ser desativada sem atribuições.
    const inactive = await service.setTableActive({
      eventId: NATAL_2026,
      tableId: table3.id,
      active: false,
    });
    assert.equal(inactive.active, false);
  });
});

test('mesas: permissões owner/admin/eventos, operator e anônimo', async () => {
  await withFixture('admin', async ({ store, repo, service }) => {
    const reservation = await makeReservation(store, { guestName: 'Permissões', adults: 2 });
    for (const [index, role] of (['owner', 'admin', 'eventos'] as const).entries()) {
      const roleService = createTablesService(
        repo,
        createPrincipal({ userId: `user-${role}`, role }),
      );
      const table = await roleService.createTable({
        eventId: NATAL_2026,
        tableNumber: index + 1,
        tableType: 'four',
        capacity: 4,
      });
      const listed = await roleService.listTables({ eventId: NATAL_2026 });
      assert.ok(listed.some((item) => item.id === table.id));
      if (role === 'eventos') {
        const assigned = await roleService.assignReservation({
          reservationId: reservation.id,
          tableId: table.id,
        });
        assert.equal(assigned.table.occupancy.assignedPeople, 2);
        await roleService.unassignReservation({
          reservationId: reservation.id,
          eventId: NATAL_2026,
        });
      }
    }
    assert.ok((await service.listTables({ eventId: NATAL_2026 })).length === 3);

    const operatorService = createTablesService(
      repo,
      createPrincipal({ userId: 'user-operator', role: 'operator' }),
    );
    await expectTableError(
      () => operatorService.listTables({ eventId: NATAL_2026 }),
      'FORBIDDEN',
    );
    await expectTableError(
      () => operatorService.getTableMap({ eventId: NATAL_2026 }),
      'FORBIDDEN',
    );
    await expectTableError(
      () =>
        operatorService.createTable({
          eventId: NATAL_2026,
          tableNumber: 99,
          tableType: 'two',
          capacity: 2,
        }),
      'FORBIDDEN',
    );
    const firstTableId = (await service.listTables({ eventId: NATAL_2026 }))[0]!.id;
    await expectTableError(
      () =>
        operatorService.assignReservation({
          reservationId: reservation.id,
          tableId: firstTableId,
        }),
      'FORBIDDEN',
    );

    // Sem identidade válida: falha fechado.
    assert.throws(
      () => createTablesService(repo, { userId: '', role: 'owner' } as Principal),
      (error: unknown) => isTableError(error) && error.code === 'FORBIDDEN',
    );
    assert.throws(
      () => createTablesService(repo, null as unknown as Principal),
      (error: unknown) => isTableError(error) && error.code === 'FORBIDDEN',
    );
    // Nenhuma mesa criada pelo operator.
    assert.equal((await service.listTables({ eventId: NATAL_2026 })).some((item) => item.tableNumber === 99), false);
  });
});

class FakeTablesClient implements TablesRestClient {
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  selectCalls: Array<{ table: string; query: string }> = [];
  private readonly options: {
    rpc?: (fn: string, args: Record<string, unknown>) => Promise<unknown>;
    rows?: Record<string, Record<string, unknown>[]>;
  };

  constructor(
    options: {
      rpc?: (fn: string, args: Record<string, unknown>) => Promise<unknown>;
      rows?: Record<string, Record<string, unknown>[]>;
    } = {},
  ) {
    this.options = options;
  }

  async select<T>(table: string, query = 'select=*'): Promise<T[]> {
    this.selectCalls.push({ table, query });
    return (this.options.rows?.[table] ?? []) as T[];
  }

  async rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    this.rpcCalls.push({ fn, args });
    if (!this.options.rpc) return { ok: true } as T;
    return (await this.options.rpc(fn, args)) as T;
  }
}

test('mesas: repositório Supabase usa RPC, valida RLS/erros e não expõe PII', async () => {
  const assignmentRow = {
    id: 'aaaaaaaa-0000-4000-8000-000000000001',
    event_id: NATAL_2026,
    event_table_id: 'bbbbbbbb-0000-4000-8000-000000000001',
    reservation_id: 'cccccccc-0000-4000-8000-000000000001',
    assigned_at: '2026-12-01T12:00:00.000Z',
    assigned_by_employee_id: null,
    assigned_by_user_id: 'user-events',
    checked_in_at: null,
    checked_in_by_employee_id: null,
    checked_in_by_user_id: null,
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

  const client = new FakeTablesClient({
    rpc: async (fn) => {
      if (fn === 'assign_reservation_to_table') {
        return {
          ok: true,
          previousTableId: null,
          assignment: assignmentRow,
          reservation: reservationRow,
        };
      }
      if (fn === 'check_in_table_reservation') {
        return {
          ok: true,
          alreadyCheckedIn: true,
          assignment: { ...assignmentRow, checked_in_at: '2026-12-01T12:30:00.000Z' },
          reservation: reservationRow,
        };
      }
      if (fn === 'unassign_reservation_from_table') {
        return {
          ok: true,
          reservationId: reservationRow.id,
          eventId: NATAL_2026,
          previousTableId: assignmentRow.event_table_id,
        };
      }
      return { ok: false, code: 'TABLE_CAPACITY_EXCEEDED' };
    },
    rows: {
      table_assignments: [assignmentRow],
      reservations: [reservationRow],
    },
  });
  const repo = new SupabaseTablesRepository(client);

  const assigned = await repo.assignReservation({
    reservationId: reservationRow.id,
    tableId: assignmentRow.event_table_id,
    requestId: 'req-1',
  });
  assert.equal(
    assigned.assignment.reservation.adults +
      assigned.assignment.reservation.children +
      assigned.assignment.reservation.courtesy,
    4,
  );
  assert.equal(assigned.assignment.reservation.guestName, 'Hóspede RPC');
  assert.equal(client.rpcCalls[0]?.fn, 'assign_reservation_to_table');
  assert.deepEqual(client.rpcCalls[0]?.args, {
    p_reservation_id: reservationRow.id,
    p_event_table_id: assignmentRow.event_table_id,
    p_request_id: 'req-1',
  });
  assert.equal('phone' in assigned.assignment.reservation, false);
  assert.equal('notes' in assigned.assignment.reservation, false);

  // Segunda atribuição: a RPC devolve capacidade excedida.
  client.rpcCalls = [];
  const capacityClient = new FakeTablesClient({
    rpc: async () => ({ ok: false, code: 'TABLE_CAPACITY_EXCEEDED' }),
  });
  const capacityRepo = new SupabaseTablesRepository(capacityClient);
  await expectTableError(
    () =>
      capacityRepo.assignReservation({
        reservationId: reservationRow.id,
        tableId: assignmentRow.event_table_id,
        requestId: 'req-2',
      }),
    'TABLE_CAPACITY_EXCEEDED',
  );
  assert.equal(capacityClient.rpcCalls.length, 1);
  assert.equal(capacityClient.selectCalls.length, 0, 'não deve fazer escrita direta na tabela');

  // RPC rejeitada por autorização (42501/HTTP 403) vira FORBIDDEN.
  const forbiddenClient = new FakeTablesClient({
    rpc: async () => {
      throw new AppError('Operação não permitida pelos controles de acesso.', 403);
    },
  });
  const forbiddenRepo = new SupabaseTablesRepository(forbiddenClient);
  await expectTableError(
    () =>
      forbiddenRepo.assignReservation({
        reservationId: reservationRow.id,
        tableId: assignmentRow.event_table_id,
        requestId: 'req-3',
      }),
    'FORBIDDEN',
  );

  // Leitura de reservas na listagem busca apenas colunas mínimas.
  await repo.listAssignments({ eventId: NATAL_2026 });
  const reservationQuery = client.selectCalls.find((call) => call.table === 'reservations')?.query;
  assert.ok(reservationQuery);
  assert.equal(reservationQuery.includes('phone'), false);
  assert.equal(reservationQuery.includes('notes'), false);
  assert.equal(reservationQuery.includes('total_cents'), false);
  assert.match(reservationQuery, /adults_count,children_count,courtesy_count/);

  const checked = await repo.checkInReservation({
    reservationId: reservationRow.id,
    eventId: NATAL_2026,
    requestId: 'req-4',
  });
  assert.equal(checked.alreadyCheckedIn, true);
  const unassigned = await repo.unassignReservation({
    reservationId: reservationRow.id,
    eventId: NATAL_2026,
    requestId: 'req-5',
  });
  assert.equal(unassigned.previousTableId, assignmentRow.event_table_id);

  // Exclusão em lote usa RPC dedicada e valida o contador devolvido.
  const deleteClient = new FakeTablesClient({
    rpc: async () => ({ ok: true, deletedCount: 2 }),
  });
  const deleteRepo = new SupabaseTablesRepository(deleteClient);
  const deletedCount = await deleteRepo.deleteTables({
    eventId: NATAL_2026,
    tableIds: ['bbbbbbbb-0000-4000-8000-000000000010', 'bbbbbbbb-0000-4000-8000-000000000011'],
    requestId: 'req-delete',
  });
  assert.equal(deletedCount, 2);
  assert.equal(deleteClient.rpcCalls[0]?.fn, 'delete_event_tables');
  assert.deepEqual(deleteClient.rpcCalls[0]?.args, {
    p_event_id: NATAL_2026,
    p_table_ids: [
      'bbbbbbbb-0000-4000-8000-000000000010',
      'bbbbbbbb-0000-4000-8000-000000000011',
    ],
    p_request_id: 'req-delete',
  });

  // Criação em lote usa UMA RPC com o array completo e valida o retorno.
  const bulkRows = [
    {
      id: 'bbbbbbbb-0000-4000-8000-000000000021',
      event_id: NATAL_2026,
      table_number: 1,
      table_type: 'two',
      capacity: 2,
      position_x: 0.5,
      position_y: 0.5,
      rotation: 0,
      active: true,
      created_at: '2026-12-01T12:00:00.000Z',
      updated_at: '2026-12-01T12:00:00.000Z',
    },
    {
      id: 'bbbbbbbb-0000-4000-8000-000000000022',
      event_id: NATAL_2026,
      table_number: 2,
      table_type: 'large',
      capacity: 8,
      position_x: 0.25,
      position_y: 0.75,
      rotation: 90,
      active: true,
      created_at: '2026-12-01T12:00:00.000Z',
      updated_at: '2026-12-01T12:00:00.000Z',
    },
  ];
  const bulkInput = {
    eventId: NATAL_2026,
    tables: [
      { tableNumber: 1, tableType: 'two' as const, capacity: 2, positionX: 0.5, positionY: 0.5, rotation: 0 },
      { tableNumber: 2, tableType: 'large' as const, capacity: 8, positionX: 0.25, positionY: 0.75, rotation: 90 },
    ],
    requestId: 'req-bulk',
  };
  const bulkClient = new FakeTablesClient({
    rpc: async () => ({ ok: true, tables: bulkRows, createdCount: 2 }),
  });
  const bulkRepo = new SupabaseTablesRepository(bulkClient);
  const bulkCreated = await bulkRepo.createTablesBulk(bulkInput);
  assert.equal(bulkClient.rpcCalls.length, 1);
  assert.equal(bulkClient.selectCalls.length, 0);
  assert.equal(bulkClient.rpcCalls[0]?.fn, 'create_event_tables_bulk');
  assert.deepEqual(bulkClient.rpcCalls[0]?.args, {
    p_event_id: NATAL_2026,
    p_tables: bulkInput.tables,
    p_request_id: 'req-bulk',
  });
  assert.equal(bulkCreated.length, 2);
  assert.equal(bulkCreated[1]?.tableType, 'large');
  assert.equal(bulkCreated[1]?.capacity, 8);
  assert.equal(bulkCreated[1]?.positionY, 0.75);

  // Retorno inconsistente ou erro da RPC são mapeados sem expor detalhes.
  const mismatchRepo = new SupabaseTablesRepository(
    new FakeTablesClient({
      rpc: async () => ({ ok: true, tables: bulkRows, createdCount: 1 }),
    }),
  );
  await expectTableError(() => mismatchRepo.createTablesBulk(bulkInput), 'UPSTREAM_UNAVAILABLE');

  const badShapeRepo = new SupabaseTablesRepository(
    new FakeTablesClient({
      rpc: async () => ({ ok: true, tables: 'nao-e-array', createdCount: 2 }),
    }),
  );
  await expectTableError(() => badShapeRepo.createTablesBulk(bulkInput), 'UPSTREAM_UNAVAILABLE');

  const wrongEventRepo = new SupabaseTablesRepository(
    new FakeTablesClient({
      rpc: async () => ({
        ok: true,
        tables: [{ ...bulkRows[0], event_id: REVEILLON_2026 }],
        createdCount: 1,
      }),
    }),
  );
  await expectTableError(
    () =>
      wrongEventRepo.createTablesBulk({
        ...bulkInput,
        tables: [bulkInput.tables[0]!],
      }),
    'EVENT_MISMATCH',
  );

  const conflictRepo = new SupabaseTablesRepository(
    new FakeTablesClient({
      rpc: async () => ({ ok: false, code: 'TABLE_NUMBER_CONFLICT' }),
    }),
  );
  await expectTableError(() => conflictRepo.createTablesBulk(bulkInput), 'TABLE_NUMBER_CONFLICT');
});

test('mesas: lock local do JSON impede ocupar a última vaga em corrida simulada', async () => {
  await withFixture('admin', async ({ store, service }) => {
    const table = await addTable(service, { tableNumber: 1, tableType: 'two', capacity: 2 });
    const r1 = await makeReservation(store, { guestName: 'Corrida 1', adults: 2 });
    const r2 = await makeReservation(store, { guestName: 'Corrida 2', adults: 2 });

    // LIMITAÇÃO: isto exercita o lock em memória do repositório JSON. Não é
    // prova de concorrência real do PostgreSQL; a garantia definitiva é a RPC
    // SECURITY DEFINER com advisory lock por event_id (ver teste SQL abaixo).
    const results = await Promise.allSettled([
      service.assignReservation({ reservationId: r1.id, tableId: table.id }),
      service.assignReservation({ reservationId: r2.id, tableId: table.id }),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    const error = (rejected[0] as PromiseRejectedResult).reason as unknown;
    assert.ok(isTableError(error));
    assert.equal(error.code, 'TABLE_CAPACITY_EXCEEDED');
    const map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables.find((item) => item.id === table.id)?.occupancy.assignedPeople, 2);
    assert.equal((await service.listAssignments({ eventId: NATAL_2026 })).length, 1);
  });
});

test('mesas: criação em lote cria várias mesas por tipo e capacidade em uma chamada', async () => {
  await withFixture('admin', async ({ service, store }) => {
    const tables = [
      ...Array.from({ length: 17 }, (_, index) => ({
        tableNumber: index + 1,
        tableType: 'two' as const,
        capacity: 2,
      })),
      ...Array.from({ length: 15 }, (_, index) => ({
        tableNumber: index + 18,
        tableType: 'four' as const,
        capacity: 4,
      })),
      ...Array.from({ length: 2 }, (_, index) => ({
        tableNumber: index + 33,
        tableType: 'large' as const,
        capacity: 8,
      })),
    ];
    const created = await service.createTablesBulk({ eventId: NATAL_2026, tables });
    assert.equal(created.length, 34);
    assert.equal(created[0]?.tableNumber, 1);
    assert.equal(created[16]?.tableType, 'two');
    assert.equal(created[17]?.tableNumber, 18);
    assert.equal(created[17]?.tableType, 'four');
    assert.equal(created[33]?.tableNumber, 34);
    assert.equal(created[33]?.capacity, 8);

    const map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.equal(map.tables.length, 34);
    assert.equal(map.summary.totalCapacity, 17 * 2 + 15 * 4 + 2 * 8);
    assert.equal(map.tables.every((table) => table.active), true);

    // Uma auditoria `mesa_criada` por mesa do lote, com o número correspondente.
    const snapshot = await store.snapshot();
    const createdAudits = snapshot.auditLogs.filter(
      (entry) => entry.action === 'mesa_criada' && entry.entityType === 'event_table',
    );
    assert.equal(createdAudits.length, 34);
    assert.deepEqual(
      createdAudits
        .map((entry) => (entry.metadata as { tableNumber?: number } | null)?.tableNumber)
        .sort((a, b) => Number(a) - Number(b)),
      Array.from({ length: 34 }, (_, index) => index + 1),
    );
  });
});

test('mesas: criação em lote delega uma única operação transacional ao repositório', async () => {
  await withFixture('admin', async ({ repo, service }) => {
    const originalBulk = repo.createTablesBulk.bind(repo);
    let bulkCalls = 0;
    let singleCalls = 0;
    repo.createTablesBulk = async (input) => {
      bulkCalls += 1;
      return originalBulk(input);
    };
    repo.createTable = async () => {
      singleCalls += 1;
      throw new Error('createTable não deve ser chamado no lote');
    };

    const created = await service.createTablesBulk({
      eventId: NATAL_2026,
      tables: [
        { tableNumber: 1, tableType: 'two', capacity: 2 },
        { tableNumber: 2, tableType: 'four', capacity: 4 },
        { tableNumber: 3, tableType: 'large', capacity: 6 },
      ],
    });
    assert.equal(created.length, 3);
    assert.equal(bulkCalls, 1);
    assert.equal(singleCalls, 0);
  });
});

test('mesas: criação em lote atômica em falha de escrita JSON não deixa mesas parciais', async () => {
  await withFixture('admin', async ({ service, store }) => {
    await addTable(service, { tableNumber: 9, tableType: 'two', capacity: 2 });

    const originalRename = fs.rename;
    let renameCalls = 0;
    fs.rename = async () => {
      renameCalls += 1;
      throw new Error('falha simulada de escrita em disco');
    };
    try {
      await assert.rejects(
        () =>
          service.createTablesBulk({
            eventId: NATAL_2026,
            tables: [
              { tableNumber: 1, tableType: 'two', capacity: 2 },
              { tableNumber: 2, tableType: 'four', capacity: 4 },
              { tableNumber: 3, tableType: 'large', capacity: 8 },
            ],
          }),
        /falha simulada/,
      );
    } finally {
      fs.rename = originalRename;
    }

    // Uma única tentativa de gravação para o lote inteiro.
    assert.equal(renameCalls, 1);
    const map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.deepEqual(
      map.tables.map((table) => table.tableNumber),
      [9],
    );
    const snapshot = await store.snapshot();
    const createdNumbers = snapshot.auditLogs
      .filter((entry) => entry.action === 'mesa_criada')
      .map((entry) => (entry.metadata as { tableNumber?: number } | null)?.tableNumber);
    assert.deepEqual(createdNumbers, [9]);
  });
});

test('mesas: criação em lote bloqueia conflito com mesa inativa e acima de 200', async () => {
  await withFixture('admin', async ({ service }) => {
    const inactive = await addTable(service, {
      tableNumber: 7,
      tableType: 'four',
      capacity: 4,
    });
    await service.setTableActive({
      eventId: NATAL_2026,
      tableId: inactive.id,
      active: false,
    });

    await expectTableError(
      () =>
        service.createTablesBulk({
          eventId: NATAL_2026,
          tables: [
            { tableNumber: 7, tableType: 'two', capacity: 2 },
            { tableNumber: 8, tableType: 'two', capacity: 2 },
          ],
        }),
      'TABLE_NUMBER_CONFLICT',
    );
    const map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.deepEqual(
      map.tables.map((table) => table.tableNumber),
      [7],
    );

    const tooMany = Array.from({ length: 201 }, (_, index) => ({
      tableNumber: index + 1,
      tableType: 'two' as const,
      capacity: 2,
    }));
    await expectTableError(
      () => service.createTablesBulk({ eventId: NATAL_2026, tables: tooMany }),
      'INVALID_INPUT',
    );
  });
});

test('mesas: criação em lote valida números repetidos, conflitos e permissão', async () => {
  await withFixture('admin', async ({ service }) => {
    await expectTableError(
      () =>
        service.createTablesBulk({
          eventId: NATAL_2026,
          tables: [
            { tableNumber: 1, tableType: 'two', capacity: 2 },
            { tableNumber: 1, tableType: 'four', capacity: 4 },
          ],
        }),
      'INVALID_INPUT',
    );
    await expectTableError(
      () =>
        service.createTablesBulk({
          eventId: NATAL_2026,
          tables: [
            { tableNumber: 1, tableType: 'two', capacity: 2 },
            { tableNumber: 2, tableType: 'two', capacity: 4 },
          ],
        }),
      'INVALID_INPUT',
    );

    await addTable(service, { tableNumber: 5, tableType: 'four', capacity: 4 });
    await expectTableError(
      () =>
        service.createTablesBulk({
          eventId: NATAL_2026,
          tables: [
            { tableNumber: 4, tableType: 'two', capacity: 2 },
            { tableNumber: 5, tableType: 'four', capacity: 4 },
          ],
        }),
      'TABLE_NUMBER_CONFLICT',
    );
    // Pré-validação: nenhuma mesa parcial foi criada antes do conflito.
    const map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.deepEqual(
      map.tables.map((table) => table.tableNumber),
      [5],
    );

    await expectTableError(
      () =>
        service.createTablesBulk({
          eventId: NATAL_2026,
          tables: [{ tableNumber: 6, tableType: 'large', capacity: 4 }],
        }),
      'INVALID_INPUT',
    );

    await expectTableError(() => service.createTablesBulk({ eventId: NATAL_2026, tables: [] }), 'INVALID_INPUT');
  });

  await withFixture('operator', async ({ service }) => {
    await expectTableError(
      () =>
        service.createTablesBulk({
          eventId: NATAL_2026,
          tables: [{ tableNumber: 1, tableType: 'two', capacity: 2 }],
        }),
      'FORBIDDEN',
    );
  });
});

test('mesas: exclusão em lote remove desocupadas, bloqueia ocupadas e exige permissão', async () => {
  await withFixture('admin', async ({ store, service }) => {
    const t1 = await addTable(service, { tableNumber: 1, tableType: 'two', capacity: 2 });
    const t2 = await addTable(service, { tableNumber: 2, tableType: 'four', capacity: 4 });
    const t3 = await addTable(service, { tableNumber: 3, tableType: 'four', capacity: 4 });
    const reservation = await makeReservation(store, { guestName: 'Ocupa mesa 2', adults: 2 });
    await service.assignReservation({ reservationId: reservation.id, tableId: t2.id });

    // Lote com mesa ocupada é rejeitado por inteiro (nada é excluído).
    await expectTableError(
      () => service.deleteTables({ eventId: NATAL_2026, tableIds: [t1.id, t2.id] }),
      'TABLE_HAS_ASSIGNMENTS',
    );
    let map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.deepEqual(
      map.tables.map((table) => table.tableNumber),
      [1, 2, 3],
    );

    const result = await service.deleteTables({
      eventId: NATAL_2026,
      tableIds: [t1.id, t3.id],
    });
    assert.equal(result.eventId, NATAL_2026);
    assert.equal(result.deletedCount, 2);

    map = await service.getTableMap({ eventId: NATAL_2026 });
    assert.deepEqual(
      map.tables.map((table) => table.tableNumber),
      [2],
    );
    assert.equal(map.tables[0]?.id, t2.id);

    const snapshot = await store.snapshot();
    const deletions = snapshot.auditLogs.filter((entry) => entry.action === 'mesa_excluida');
    assert.equal(deletions.length, 2);

    await expectTableError(
      () => service.deleteTables({ eventId: NATAL_2026, tableIds: [] }),
      'INVALID_INPUT',
    );
    await expectTableError(
      () => service.deleteTables({ eventId: NATAL_2026, tableIds: [t2.id, t2.id] }),
      'INVALID_INPUT',
    );
    await expectTableError(
      () => service.deleteTables({ eventId: NATAL_2026, tableIds: [t2.id] }),
      'TABLE_HAS_ASSIGNMENTS',
    );
  });

  await withFixture('operator', async ({ service }) => {
    await expectTableError(
      () =>
        service.deleteTables({
          eventId: NATAL_2026,
          tableIds: ['bbbbbbbb-0000-4000-8000-000000000010'],
        }),
      'FORBIDDEN',
    );
  });
});

test('mesas: migration 0015 define exclusão em lote transacional e auditada', async () => {
  const sql = await fs.readFile(
    path.resolve('supabase/migrations/0015_bulk_delete_event_tables.sql'),
    'utf8',
  );
  assert.match(sql, /function public\.delete_event_tables\(/i);
  assert.match(sql, /revoke all on function public\.delete_event_tables\([\s\S]*?\) from public;/i);
  assert.match(
    sql,
    /grant execute on function public\.delete_event_tables\([\s\S]*?\) to authenticated;/i,
  );
  assert.match(sql, /pg_advisory_xact_lock\(hashtext\('event_tables\|' \|\|/i);
  assert.match(sql, /security definer/i);
  assert.match(sql, /set search_path = public, pg_temp/i);
  assert.match(sql, /if v_actor_user_id is null or not public\.can_manage_tables\(\)/i);
  assert.match(sql, /TABLE_HAS_ASSIGNMENTS/);
  assert.match(sql, /mesa_excluida/);
  assert.match(sql, /audit_logs/i);
  assert.match(sql, /'deletedCount'/);
  assert.match(sql, /v_total > 500/i);
});

test('mesas: migration 0016 define criação em lote transacional, advisory lock e auditoria', async () => {
  const sql = await fs.readFile(
    path.resolve('supabase/migrations/0016_bulk_create_event_tables.sql'),
    'utf8',
  );
  assert.match(sql, /function public\.create_event_tables_bulk\(/i);
  assert.match(sql, /revoke all on function public\.create_event_tables_bulk\([\s\S]*?\) from public;/i);
  assert.match(sql, /revoke all on function public\.create_event_tables_bulk\([\s\S]*?\) from anon;/i);
  assert.match(
    sql,
    /grant execute on function public\.create_event_tables_bulk\([\s\S]*?\) to authenticated;/i,
  );
  assert.match(sql, /security definer/i);
  assert.match(sql, /set search_path = public, pg_temp/i);
  assert.match(sql, /if v_actor_user_id is null or not public\.can_manage_tables\(\)/i);
  assert.match(sql, /pg_advisory_xact_lock\(hashtext\('event_tables\|' \|\| p_event_id::text\)\)/i);
  assert.match(sql, /v_total > 200/i);
  assert.match(sql, /v_table_number = any\(v_numbers\)/i);
  assert.match(sql, /t\.table_number = any\(v_numbers\)/i);
  assert.match(sql, /'TABLE_NUMBER_CONFLICT'/);
  assert.match(sql, /'INVALID_INPUT'/);
  assert.match(sql, /'EVENT_NOT_FOUND'/);
  assert.match(sql, /v_rotation_raw < 0/i);
  assert.match(sql, /v_rotation_raw > 359/i);
  assert.match(sql, /v_x < 0/i);
  assert.match(sql, /v_y > 1/i);
  assert.match(sql, /'mesa_criada'/);
  assert.match(sql, /audit_logs/i);
  assert.match(sql, /'createdCount'/);
  assert.match(sql, /when unique_violation then[\s\S]*?TABLE_NUMBER_CONFLICT/i);
  assert.match(sql, /when check_violation then[\s\S]*?INVALID_INPUT/i);
  // Inserts e auditorias ocorrem após a pré-validação integral, dentro de uma
  // única função transacional; qualquer exceção reverte o lote.
  const validationIndex = sql.indexOf('Pré-validação integral');
  const insertIndex = sql.indexOf('insert into public.event_tables');
  assert.ok(validationIndex >= 0 && insertIndex > validationIndex);
  assert.equal((sql.match(/insert into public\.event_tables/g) ?? []).length, 1);
  assert.equal((sql.match(/insert into public\.audit_logs/g) ?? []).length, 1);
});

test('mesas: migration 0014 define schema, RLS, RPCs, advisory lock e auditoria', async () => {
  const sql = await fs.readFile(
    path.resolve('supabase/migrations/0014_event_tables_and_assignments.sql'),
    'utf8',
  );

  // Tabelas e constraints.
  assert.match(sql, /create table if not exists public\.event_tables/i);
  assert.match(sql, /create table if not exists public\.table_assignments/i);
  assert.match(sql, /table_type in \('two', 'four', 'large'\)/i);
  assert.match(sql, /table_type = 'two' and capacity = 2/i);
  assert.match(sql, /table_type = 'four' and capacity = 4/i);
  assert.match(sql, /table_type = 'large' and capacity in \(6, 8\)/i);
  assert.match(sql, /position_x >= 0 and position_x <= 1/i);
  assert.match(sql, /position_y >= 0 and position_y <= 1/i);
  assert.match(sql, /unique \(event_id, table_number\)/i);
  assert.match(sql, /unique \(id, event_id\)/i);
  assert.match(sql, /unique \(reservation_id\)/i);
  assert.match(sql, /foreign key \(event_table_id, event_id\)/i);
  assert.match(sql, /foreign key \(reservation_id, event_id\)/i);
  assert.match(sql, /table_assignments_guard_active_table/i);
  assert.match(sql, /TABLE_INACTIVE/);

  // Ocupação: cortesias incluídas, canceladas/lista de espera excluídas,
  // sem filtro por pagamentos.
  assert.match(sql, /r\.adults_count \+ r\.children_count \+ r\.courtesy_count/i);
  assert.match(sql, /r\.canceled_at is null/i);
  assert.match(sql, /r\.waitlist = false/i);
  assert.doesNotMatch(sql, /payments/i);

  // RLS e permissões.
  assert.match(sql, /alter table public\.event_tables enable row level security/i);
  assert.match(sql, /alter table public\.table_assignments enable row level security/i);
  assert.match(sql, /public\.can_manage_tables\(\)/i);
  assert.match(sql, /revoke all on public\.event_tables from anon/i);
  assert.match(sql, /revoke all on public\.table_assignments from anon/i);
  assert.match(sql, /grant select on public\.table_assignments to authenticated/i);
  assert.doesNotMatch(sql, /grant[^;]*insert[^;]*on public\.table_assignments/i);
  assert.doesNotMatch(sql, /grant[^;]*update[^;]*on public\.table_assignments/i);
  assert.doesNotMatch(sql, /grant[^;]*delete[^;]*on public\.table_assignments/i);

  // RPCs transacionais e erros de domínio.
  for (const fn of [
    'assign_reservation_to_table',
    'unassign_reservation_from_table',
    'check_in_table_reservation',
    'save_event_tables_layout',
    'create_event_table',
    'update_event_table',
    'set_event_table_active',
    'renumber_event_tables',
  ]) {
    assert.match(sql, new RegExp(`function public\\.${fn}\\(`, 'i'));
    assert.match(sql, new RegExp(`revoke all on function public\\.${fn}\\([\\s\\S]*?\\) from public;`, 'i'));
    assert.match(sql, new RegExp(`grant execute on function public\\.${fn}\\([\\s\\S]*?\\)\\s*to authenticated;`, 'i'));
  }
  for (const code of [
    'TABLE_NOT_FOUND',
    'TABLE_INACTIVE',
    'RESERVATION_NOT_FOUND',
    'RESERVATION_NOT_ASSIGNABLE',
    'EVENT_MISMATCH',
    'TABLE_CAPACITY_EXCEEDED',
    'TABLE_ASSIGNMENT_CONFLICT',
    'FORBIDDEN',
  ]) {
    assert.ok(sql.includes(code), `código de domínio ausente: ${code}`);
  }
  assert.match(sql, /pg_advisory_xact_lock\(hashtext\('event_tables\|' \|\|/i);
  assert.match(sql, /security definer/i);
  assert.match(sql, /set search_path = public, pg_temp/i);
  assert.match(sql, /if v_actor_user_id is null or not public\.can_manage_tables\(\)/i);
  assert.match(sql, /audit_logs/i);
  assert.match(sql, /table_assigned_people\(v_table\.id, p_reservation_id\)/i);
  assert.match(sql, /alreadyCheckedIn/i);
  assert.match(sql, /set constraints event_tables_event_number_unique deferred/i);
  assert.match(sql, /TABLE_CAPACITY_BELOW_OCCUPANCY/i);
  assert.match(sql, /TABLE_HAS_ASSIGNMENTS/i);

  // Gatilho de capacidade ao alterar reserva já atribuída.
  assert.match(sql, /reservations_guard_update_table_assignment/i);
  assert.match(sql, /TABLE_ASSIGNMENT_EVENT_MISMATCH/i);
  assert.match(sql, /before update on public\.reservations/i);
});

test('mesas: erros de domínio têm códigos e mensagens seguras', () => {
  const error = new TableError('TABLE_CAPACITY_EXCEEDED');
  assert.equal(error.code, 'TABLE_CAPACITY_EXCEEDED');
  assert.equal(error.safeMessage, 'A capacidade da mesa foi excedida.');
  assert.equal(isTableError(error), true);
});
