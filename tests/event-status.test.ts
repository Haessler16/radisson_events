import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { JsonStore } from '../lib/store/json-store.ts';
import {
  EVENT_NOT_OPEN_FOR_RESERVATIONS_MESSAGE,
  LAST_CURRENT_EDITION_MESSAGE,
  hasAnotherCurrentEdition,
  importBlockedReason,
  isPeriodEligible,
  newReservationBlockedReason,
} from '../lib/domain/event-status.ts';
import { computeEditionMetrics } from '../lib/domain/analytics.ts';
import { deriveStatus } from '../lib/domain/pricing.ts';
import { eventEditionCreateSchema } from '../lib/validation.ts';

type Actor = { employeeId: string; label: string };

async function withStore<T>(
  run: (context: { store: JsonStore; actor: Actor }) => Promise<T>,
): Promise<T> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-status-'));
  process.env.DATA_FILE = path.join(directory, 'db.json');
  const store = new JsonStore();
  const snapshot = await store.snapshot();
  const employee = snapshot.employees.find((item) => item.active);
  assert.ok(employee);
  try {
    return await run({
      store,
      actor: { employeeId: employee.id, label: employee.name },
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.DATA_FILE;
  }
}

const editionPayload = (eventTypeId: string, overrides: Record<string, unknown> = {}) =>
  eventEditionCreateSchema.parse({
    eventTypeId,
    editionYear: 2031,
    name: 'Páscoa',
    adultPriceCents: 10000,
    childPriceCents: 5000,
    ...overrides,
  });

function reservationInput(eventId: string, employeeId: string) {
  return {
    eventId,
    employeeId,
    guestName: 'Cliente teste',
    phone: '',
    bookingCode: '',
    stay: false,
    adults: 1,
    children: 0,
    courtesy: 0,
    notes: '',
    initialPaymentCents: 0,
    paymentMethod: 'pix' as const,
    paidAt: '2031-04-01',
    statusOverride: null,
    statusOverrideReason: null,
  };
}

function importPayload(eventId: string, isHistoricalImport: boolean) {
  return {
    fileName: 'reservas.xlsx',
    eventId,
    isHistoricalImport,
    idempotencyKey: randomUUID(),
    rows: [
      {
        rowNumber: 2,
        sheetName: 'Reservas',
        guestName: 'Cliente importado',
        phone: '',
        bookingCode: '',
        employeeName: '',
        stay: false,
        adults: 1,
        children: 0,
        courtesy: 0,
        totalCents: 10000,
        paidCents: 0,
        legacyDueCents: null,
        notes: '',
        waitlist: false,
        flags: [],
        sourceRaw: null,
      },
    ],
    skippedRows: 0,
    reviewRows: 0,
    errors: [],
  };
}

test('matriz de estados: planejamento e encerrado não são operacionais', () => {
  assert.equal(newReservationBlockedReason({ status: 'open' }), null);
  for (const status of ['planning', 'closed', 'archived'] as const) {
    assert.equal(
      newReservationBlockedReason({ status }),
      EVENT_NOT_OPEN_FOR_RESERVATIONS_MESSAGE,
    );
  }

  assert.equal(importBlockedReason({ status: 'open' }, false), null);
  assert.ok(importBlockedReason({ status: 'planning' }, false)?.includes('planejamento'));
  assert.ok(importBlockedReason({ status: 'closed' }, false)?.includes('encerrada'));
  assert.ok(importBlockedReason({ status: 'archived' }, false)?.includes('histórica'));
  assert.equal(importBlockedReason({ status: 'archived' }, true), null);
  // O modo histórico não transforma planejamento/encerrado em importável.
  assert.ok(importBlockedReason({ status: 'planning' }, true));
  assert.ok(importBlockedReason({ status: 'closed' }, true));

  assert.equal(isPeriodEligible({ status: 'planning' }), true);
  assert.equal(isPeriodEligible({ status: 'open' }), true);
  assert.equal(isPeriodEligible({ status: 'closed' }), false);
  assert.equal(isPeriodEligible({ status: 'archived' }), false);
});

test('guarda de última edição atual considera apenas edições válidas', () => {
  const events = [
    { id: 'a', status: 'open' as const, isCurrentPeriod: true },
    { id: 'b', status: 'planning' as const, isCurrentPeriod: true },
    { id: 'c', status: 'closed' as const, isCurrentPeriod: true },
  ];
  assert.equal(hasAnotherCurrentEdition(events, 'a'), true);
  assert.equal(hasAnotherCurrentEdition([events[0]], 'a'), false);
  // Fechada/arquivada não salva o período de ficar vazio.
  assert.equal(hasAnotherCurrentEdition([events[0], events[2]], 'a'), false);
  assert.match(LAST_CURRENT_EDITION_MESSAGE, /última edição do período operacional/);
});

test('planejamento bloqueia reserva e importação no store', async () => {
  await withStore(async ({ store, actor }) => {
    const type = await store.createEventType({ name: 'Páscoa', description: null }, actor);
    const planning = await store.createEventEdition(
      editionPayload(type.id, { name: 'Páscoa', status: 'planning' }),
      actor,
    );

    await assert.rejects(
      store.createReservation(reservationInput(planning.id, actor.employeeId), actor),
      (error: unknown) => {
        assert.equal(
          (error as Error).message,
          EVENT_NOT_OPEN_FOR_RESERVATIONS_MESSAGE,
        );
        return true;
      },
    );

    await assert.rejects(
      store.commitImport(importPayload(planning.id, false), actor),
      /planejamento/,
    );
  });
});

test('encerrada não importa; arquivada só importa no modo histórico', async () => {
  await withStore(async ({ store, actor }) => {
    const type = await store.createEventType({ name: 'Páscoa', description: null }, actor);
    const closed = await store.createEventEdition(
      editionPayload(type.id, { name: 'Páscoa encerrada', status: 'closed' }),
      actor,
    );
    await assert.rejects(
      store.commitImport(importPayload(closed.id, false), actor),
      /encerrada/,
    );

    const snapshot = await store.snapshot();
    const archived = snapshot.events.find((event) => event.status === 'archived');
    assert.ok(archived, 'edição arquivada do seed');
    await assert.rejects(
      store.commitImport(importPayload(archived.id, false), actor),
      /histórica/,
    );
    const result = await store.commitImport(importPayload(archived.id, true), actor);
    assert.equal(result.imported, 1);
  });
});

test('cortesia é sempre gratuita: conta pessoas, não entra no total nem no pago', async () => {
  await withStore(async ({ store, actor }) => {
    const type = await store.createEventType({ name: 'Páscoa', description: null }, actor);
    const event = await store.createEventEdition(
      editionPayload(type.id, {
        name: 'Páscoa',
        status: 'open',
        includeInCurrentPeriod: true,
        adultPriceCents: 10000,
        childPriceCents: 5000,
      }),
      actor,
    );
    const reservation = await store.createReservation(
      {
        ...reservationInput(event.id, actor.employeeId),
        adults: 1,
        children: 0,
        courtesy: 3,
      },
      actor,
    );

    assert.equal(
      reservation.totalCents,
      10000,
      'cortesias não entram na fórmula adults*adult + children*child',
    );
    assert.equal(
      deriveStatus({
        totalCents: reservation.totalCents,
        paidCents: 0,
        adults: reservation.adults,
        children: reservation.children,
        courtesy: reservation.courtesy,
        canceledAt: null,
        waitlist: false,
        statusOverride: null,
      }),
      'Aguardando pagamento',
      'cortesia não conta como valor pago',
    );

    const snapshot = await store.snapshot();
    const metrics = computeEditionMetrics({
      event,
      reservations: snapshot.reservations,
      payments: snapshot.payments,
      legacyFinancials: snapshot.legacyFinancials,
      snapshots: snapshot.metricSnapshots,
    });
    assert.equal(metrics.courtesy, 3);
    assert.equal(metrics.guests, 4);
    assert.equal(metrics.soldCents, 10000);
  });
});
