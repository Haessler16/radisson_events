import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEditionMetrics,
  editionOptions,
  metricDifference,
  resolveEventType,
} from '../lib/domain/analytics.ts';
import type {
  EventRecord,
  LegacyFinancialRecord,
  PaymentRecord,
  ReservationRecord,
} from '../lib/domain/types.ts';

function makeEvent(overrides: Partial<EventRecord> = {}): EventRecord {
  return {
    id: 'e1',
    slug: 'natal-2026',
    name: 'Natal',
    eventDate: '2026-12-24',
    adultPriceCents: 89650,
    childPriceCents: 44825,
    courtesyFree: true,
    createdAt: '2026-11-01T00:00:00.000Z',
    eventTypeId: 'tipo-natal',
    editionYear: 2026,
    status: 'open',
    description: null,
    ...overrides,
  };
}

function makeReservation(overrides: Partial<ReservationRecord> = {}): ReservationRecord {
  return {
    id: 'r1',
    eventId: 'e1',
    employeeId: null,
    guestName: 'Hóspede',
    phone: '',
    bookingCode: '',
    stay: false,
    adults: 2,
    children: 1,
    courtesy: 0,
    notes: '',
    totalCents: 224125,
    legacyDueCents: null,
    isHistorical: false,
    source: 'manual',
    sourceFile: null,
    sourceSheet: null,
    sourceRow: null,
    statusOverride: null,
    statusOverrideReason: null,
    waitlist: false,
    canceledAt: null,
    canceledReason: null,
    dataQualityFlags: [],
    createdByEmployeeId: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

function makePayment(overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  return {
    id: 'p1',
    reservationId: 'r1',
    amountCents: 100000,
    method: 'outro',
    paidAt: '2026-11-01',
    note: '',
    origin: 'imported',
    createdByEmployeeId: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

test('diferença não calcula percentual com base zero ou negativa', () => {
  const baseZero = metricDifference(5, 0);
  assert.equal(baseZero.absolute, 5);
  assert.equal(baseZero.percentage, null);
  assert.equal(baseZero.direction, 'up');

  const drop = metricDifference(0, 10);
  assert.equal(drop.absolute, -10);
  assert.equal(drop.percentage, -100);
  assert.equal(drop.direction, 'down');
});

test('edição sem reservas retorna zeros e qualidade desconhecida', () => {
  const metrics = computeEditionMetrics({
    event: makeEvent(),
    reservations: [],
    payments: [],
  });
  assert.deepEqual(
    {
      reservations: metrics.reservations,
      guests: metrics.guests,
      soldCents: metrics.soldCents,
      receivedCents: metrics.receivedCents,
      pendingCents: metrics.pendingCents,
      quality: metrics.financialQuality,
    },
    {
      reservations: 0,
      guests: 0,
      soldCents: 0,
      receivedCents: 0,
      pendingCents: 0,
      quality: 'unknown',
    },
  );
});

test('canceladas são excluídas e lista de espera só entra quando pedida', () => {
  const reservations = [
    makeReservation({ id: 'ativo', adults: 2, children: 0, courtesy: 0 }),
    makeReservation({ id: 'cancelado', canceledAt: '2026-11-20T00:00:00.000Z' }),
    makeReservation({ id: 'espera', waitlist: true, adults: 4 }),
  ];
  const payments = [
    makePayment({ id: 'p1', reservationId: 'ativo', amountCents: 100000 }),
    makePayment({ id: 'p2', reservationId: 'cancelado', amountCents: 50000 }),
    makePayment({ id: 'p3', reservationId: 'espera', amountCents: 50000 }),
  ];

  const withoutWaitlist = computeEditionMetrics({
    event: makeEvent(),
    reservations,
    payments,
  });
  assert.equal(withoutWaitlist.reservations, 1);
  assert.equal(withoutWaitlist.adults, 2);
  assert.equal(withoutWaitlist.receivedCents, 100000);

  const withWaitlist = computeEditionMetrics({
    event: makeEvent(),
    reservations,
    payments,
    includeWaitlist: true,
  });
  assert.equal(withWaitlist.reservations, 2);
  assert.equal(withWaitlist.adults, 6);
});

test('total vendido usa o total registrado, não recalcula com preço atual', () => {
  const metrics = computeEditionMetrics({
    event: makeEvent(),
    reservations: [makeReservation({ totalCents: 999900 })],
    payments: [],
  });
  assert.equal(metrics.soldCents, 999900);
});

test('histórico parcial não apresenta recebido nem saldo confiável', () => {
  const event = makeEvent({ status: 'archived', editionYear: 2025 });
  const reservation = makeReservation({
    id: 'hist',
    isHistorical: true,
    totalCents: 203500,
    legacyDueCents: 203500,
    dataQualityFlags: ['pagamento_vazio'],
  });
  const metrics = computeEditionMetrics({ event, reservations: [reservation], payments: [] });

  assert.equal(metrics.isHistorical, true);
  assert.equal(metrics.soldCents, 203500);
  assert.equal(metrics.receivedCents, null);
  assert.equal(metrics.pendingCents, null);
  assert.equal(metrics.financialQuality, 'partial');
});

test('divergência financeira vira revisão e não gera saldo derivado', () => {
  const event = makeEvent({ status: 'archived', editionYear: 2025 });
  const reservation = makeReservation({
    id: 'hist',
    isHistorical: true,
    totalCents: 206800,
    legacyDueCents: 0,
  });
  const payment = makePayment({ id: 'pago', reservationId: 'hist', amountCents: 578020 });
  const metrics = computeEditionMetrics({
    event,
    reservations: [reservation],
    payments: [payment],
  });

  assert.equal(metrics.financialQuality, 'review');
  assert.equal(metrics.receivedCents, 578020);
  assert.equal(metrics.pendingCents, null);
});

test('tabela legada completa permite recebido e saldo informados', () => {
  const event = makeEvent({ status: 'archived', editionYear: 2025 });
  const reservation = makeReservation({
    id: 'hist',
    isHistorical: true,
    totalCents: 206800,
    legacyDueCents: 100000,
    dataQualityFlags: ['pagamento_vazio'],
  });
  const legacy: LegacyFinancialRecord = {
    reservationId: 'hist',
    totalCents: 206800,
    paidCents: 106800,
    dueCents: 100000,
    quality: 'complete',
    sourceFile: 'REVEILLON 2025.xlsx',
    sourceSheet: 'Plan1',
    sourceRow: 12,
    note: '',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };

  const metrics = computeEditionMetrics({
    event,
    reservations: [reservation],
    payments: [makePayment({ reservationId: 'hist', amountCents: 106800 })],
    legacyFinancials: [legacy],
  });

  assert.equal(metrics.financialQuality, 'complete');
  assert.equal(metrics.receivedCents, 106800);
  assert.equal(metrics.pendingCents, 100000);
});

test('histórico depende do status da edição, não das reservas importadas', () => {
  // Edição aberta com todas as reservas marcadas como históricas (seed):
  // continua sendo uma edição operacional.
  const openMetrics = computeEditionMetrics({
    event: makeEvent(),
    reservations: [makeReservation({ isHistorical: true, totalCents: 100000 })],
    payments: [makePayment({ origin: 'imported', amountCents: 40000 })],
  });
  assert.equal(openMetrics.isHistorical, false);
  assert.equal(openMetrics.receivedCents, 40000);
  assert.equal(openMetrics.pendingCents, 60000);
  assert.equal(openMetrics.financialQuality, 'complete');

  // Edição arquivada é histórica mesmo com linhas sem a marca de importação.
  const archivedMetrics = computeEditionMetrics({
    event: makeEvent({ status: 'archived', editionYear: 2025 }),
    reservations: [
      makeReservation({ isHistorical: false, totalCents: 100000, legacyDueCents: 100000 }),
    ],
    payments: [],
  });
  assert.equal(archivedMetrics.isHistorical, true);
  assert.equal(archivedMetrics.receivedCents, 0);
  assert.equal(archivedMetrics.pendingCents, 100000);
});

test('edição anual explícita não é derivada da data civil', () => {
  const reveillon = makeEvent({
    id: 'e2',
    slug: 'reveillon-2027',
    name: 'Réveillon',
    eventDate: '2026-12-31',
    editionYear: 2027,
    eventTypeId: 'tipo-reveillon',
  });
  const options = editionOptions([reveillon], []);
  assert.equal(options[0].year, 2027);
  assert.equal(options[0].label, 'Réveillon 2027');
});

test('edição carrega o tipo de evento e o ano da comparação', () => {
  const natal = makeEvent();
  const reveillon = makeEvent({
    id: 'e2',
    slug: 'reveillon-2027',
    name: 'Réveillon',
    eventTypeId: 'tipo-reveillon',
    editionYear: 2027,
  });

  assert.equal(resolveEventType(natal, []).slug, 'natal');
  assert.equal(resolveEventType(reveillon, []).slug, 'reveillon');

  const editions = editionOptions([natal, reveillon], []);
  const natalEdition = editions.find((edition) => edition.id === natal.id)!;
  const reveillonEdition = editions.find((edition) => edition.id === reveillon.id)!;
  assert.notEqual(natalEdition.eventTypeId, reveillonEdition.eventTypeId);

  const natal2025 = editionOptions(
    [
      natal,
      makeEvent({ id: 'e3', slug: 'natal-2025', editionYear: 2025, status: 'archived' }),
    ],
    [],
  );
  assert.equal(
    natal2025.find((edition) => edition.id === 'e3')!.eventTypeId,
    natal2025.find((edition) => edition.id === natal.id)!.eventTypeId,
  );
  assert.equal(natal2025.find((edition) => edition.id === 'e3')!.year, 2025);
});
