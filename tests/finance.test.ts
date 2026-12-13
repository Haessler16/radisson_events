import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReservationView,
  deriveStatus,
  formatMoney,
  summarizePayments,
  totalForCounts,
} from '../lib/domain/pricing.ts';
import type {
  EventRecord,
  PaymentRecord,
  ReservationRecord,
} from '../lib/domain/types.ts';

// Preços comerciais vigentes em 2026, por edição (nunca por nome fixo).
const natal = { adultCents: 89650, childCents: 44825 };
const reveillon = { adultCents: 108900, childCents: 54450 };

function totalFor(prices: { adultCents: number; childCents: number }, adults: number, children: number) {
  return totalForCounts(adults, children, prices.adultCents, prices.childCents);
}

function status(overrides: Partial<Parameters<typeof deriveStatus>[0]> = {}) {
  return deriveStatus({
    totalCents: 10000,
    paidCents: 0,
    adults: 1,
    children: 0,
    courtesy: 0,
    canceledAt: null,
    waitlist: false,
    statusOverride: null,
    ...overrides,
  });
}

test('calcula total em centavos sem ponto flutuante', () => {
  assert.equal(totalForCounts(2, 1, natal.adultCents, natal.childCents), 224125);
  assert.equal(totalFor(natal, 2, 1), 224125);
  assert.equal(totalFor(reveillon, 2, 1), 272250);
});

test('zero convidados resulta em total zero e status pendente', () => {
  assert.equal(totalFor(natal, 0, 0), 0);
  assert.equal(status({ totalCents: 0, adults: 0, children: 0, courtesy: 0 }), 'Aguardando pagamento');
});

test('somente cortesia é total zero com status pago', () => {
  assert.equal(totalForCounts(0, 0, natal.adultCents, natal.childCents), 0);
  assert.equal(status({ totalCents: 0, courtesy: 2 }), 'Pago');
});

test('meia entrada infantil usa o preço de criança configurado', () => {
  assert.equal(natal.childCents, Math.round(natal.adultCents / 2));
  assert.equal(reveillon.childCents, Math.round(reveillon.adultCents / 2));
  assert.equal(totalFor(natal, 0, 1), 44825);
});

test('alteração de evento recalcula o total para reserva não histórica', () => {
  const before = totalFor(natal, 2, 0);
  const after = totalFor(reveillon, 2, 0);
  assert.equal(before, 179300);
  assert.equal(after, 217800);
  assert.notEqual(before, after);
});

test('pagamento parcial deriva Pagamento parcial e saldo correto', () => {
  const summary = summarizePayments(217800, [
    { amountCents: 108900, paidAt: '2026-11-01' },
  ]);
  assert.equal(summary.paidCents, 108900);
  assert.equal(summary.balanceCents, 108900);
  assert.equal(
    status({ totalCents: 217800, paidCents: summary.paidCents, adults: 2 }),
    'Pagamento parcial',
  );
});

test('pagamento maior que o total é aceito com crédito e status pago', () => {
  const summary = summarizePayments(10000, [
    { amountCents: 6000, paidAt: '2026-11-01' },
    { amountCents: 6000, paidAt: '2026-11-02' },
  ]);
  assert.equal(summary.paidCents, 12000);
  assert.equal(summary.balanceCents, 0);
  assert.equal(summary.creditCents, 2000);
  assert.equal(status({ totalCents: 10000, paidCents: 12000 }), 'Pago');
});

test('cancelamento prevalece sobre qualquer saldo ou ajuste', () => {
  assert.equal(
    status({
      totalCents: 10000,
      paidCents: 10000,
      canceledAt: '2026-11-20T10:00:00.000Z',
      statusOverride: 'Pago',
    }),
    'Cancelado',
  );
});

test('lista de espera prevalece e não é tratada como paga', () => {
  assert.equal(
    status({ totalCents: 10000, paidCents: 10000, waitlist: true }),
    'Lista de espera',
  );
});

test('ajuste administrativo de status prevalece sobre o saldo', () => {
  assert.equal(
    status({ totalCents: 10000, paidCents: 0, statusOverride: 'Pago' }),
    'Pago',
  );
});

test('reserva histórica preserva total original mesmo com tabela atual diferente', () => {
  const event: EventRecord = {
    id: 'evento',
    slug: 'natal-2026',
    name: 'Natal',
    eventDate: '2026-12-24',
    adultPriceCents: 89650,
    childPriceCents: 44825,
    courtesyFree: true,
    createdAt: '2026-11-01T00:00:00.000Z',
  };
  const reservation: ReservationRecord = {
    id: 'historica',
    eventId: event.id,
    employeeId: 'funcionario',
    guestName: 'Hóspede histórico',
    phone: '',
    bookingCode: '',
    stay: true,
    adults: 2,
    children: 1,
    courtesy: 0,
    notes: '',
    totalCents: 234312,
    legacyDueCents: 117156,
    isHistorical: true,
    source: 'import',
    sourceFile: 'natal.xlsx',
    sourceSheet: 'Natal',
    sourceRow: 7,
    statusOverride: null,
    statusOverrideReason: null,
    waitlist: false,
    canceledAt: null,
    canceledReason: null,
    dataQualityFlags: [],
    createdByEmployeeId: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };
  const payment: PaymentRecord = {
    id: 'pagamento',
    reservationId: reservation.id,
    amountCents: 117156,
    method: 'outro',
    paidAt: '2026-11-01',
    note: '',
    origin: 'imported',
    createdByEmployeeId: null,
    createdAt: '2026-11-01T00:00:00.000Z',
  };
  const view = buildReservationView(reservation, [payment], event, undefined);
  assert.equal(view.totalCents, 234312);
  assert.equal(view.paidCents, 117156);
  assert.equal(view.balanceCents, 117156);
  assert.equal(view.status, 'Pagamento parcial');
  assert.equal(view.isHistorical, true);
  assert.equal(view.legacyPaidCents, null);

  const legacy = {
    reservationId: reservation.id,
    totalCents: 234312,
    paidCents: 117156,
    dueCents: 117156,
    quality: 'complete' as const,
    sourceFile: 'natal.xlsx',
    sourceSheet: 'Natal',
    sourceRow: 7,
    note: '',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };

  // A planilha informou valores, mas não há recebimento operacional.
  const onlyInformed = buildReservationView(reservation, [], event, undefined, legacy);
  assert.equal(onlyInformed.paidCents, 0);
  assert.equal(onlyInformed.status, 'Aguardando pagamento');
  assert.equal(onlyInformed.legacyPaidCents, 117156);
  assert.equal(onlyInformed.legacyDueCents, 117156);
  assert.equal(onlyInformed.legacyQuality, 'complete');

  // Com pagamento real, os dois valores ficam separados.
  const both = buildReservationView(reservation, [payment], event, undefined, legacy);
  assert.equal(both.paidCents, 117156);
  assert.equal(both.legacyPaidCents, 117156);
});

test('formata valores em reais a partir de centavos', () => {
  const value = formatMoney(234312);
  assert.match(value, /2\.343,12/);
});
