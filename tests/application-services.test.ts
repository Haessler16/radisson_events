import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot, createSeedData, type StoreData } from '../lib/store/seed.ts';
import { JsonEventReadRepository } from '../lib/store/json-read-repository.ts';
import {
  EventReadError,
  FORBIDDEN_RESERVATION_LIST_KEYS,
  MAX_EDITION_RESERVATIONS,
  assertCanRead,
  canViewSensitiveReservation,
  createEventApplicationServices,
} from '../lib/application/events/index.ts';
import { createPrincipal } from '../lib/application/access/principal.ts';
import type { AppRole } from '../lib/security/permissions.ts';
import type { EventReadRepository } from '../lib/application/events/ports.ts';
import type { ReservationDetailAuthorized } from '../lib/application/events/dto.ts';
import type { ReservationRecord } from '../lib/domain/types.ts';

const NATAL_2026 = '11111111-1111-4111-8111-111111111111';
const REVEILLON_2026 = '22222222-2222-4222-8222-222222222222';
const NATAL_2025 = '66666666-6666-4666-8666-000000000001';

function servicesFor(data: StoreData = createSeedData(), role: AppRole = 'admin') {
  const snapshot = buildSnapshot(data);
  const repository = new JsonEventReadRepository({ snapshot: async () => snapshot });
  return createEventApplicationServices(repository, createPrincipal({ userId: `user-${role}`, role }));
}

function baseReservation(overrides: Partial<ReservationRecord>): ReservationRecord {
  const template = createSeedData().reservations[0];
  return { ...template, ...overrides };
}

async function assertErrorCode(
  operation: () => Promise<unknown>,
  code: string,
): Promise<void> {
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(error instanceof EventReadError, `erro inesperado: ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

function assertNoForbiddenDtoKeys(record: Record<string, unknown>) {
  for (const key of FORBIDDEN_RESERVATION_LIST_KEYS) {
    assert.equal(key in record, false, `campo proibido no DTO: ${key}`);
  }
}

test('serviço: listagem de tipos e edições respeita filtros e paginação', async () => {
  const services = servicesFor();

  const types = await services.events.listEventTypes({ limit: 1 });
  assert.equal(types.items.length, 1);
  assert.equal(types.items[0].slug, 'natal');
  assert.ok(types.nextCursor);
  const nextTypes = await services.events.listEventTypes({ limit: 1, cursor: types.nextCursor });
  assert.equal(nextTypes.items[0].slug, 'reveillon');
  assert.equal(nextTypes.nextCursor, null);

  const editions = await services.events.listEventEditions({ limit: 25 });
  assert.deepEqual(
    editions.items.map((item) => `${item.name}:${item.editionYear}`),
    ['Natal:2026', 'Réveillon:2026', 'Natal:2025', 'Réveillon:2025'],
  );

  const archived = await services.events.listEventEditions({ status: 'archived' });
  assert.equal(archived.items.length, 2);
  assert.ok(archived.items.every((item) => item.status === 'archived'));

  const detail = await services.events.getEventEdition({ eventId: NATAL_2026 });
  assert.equal(detail.slug, 'natal-2026');
  assert.equal(detail.adultPriceCents, 89650);
  assert.ok(detail.createdAt);

  await assertErrorCode(
    () => services.events.getEventEdition({ eventId: '00000000-0000-4000-8000-000000000000' }),
    'NOT_FOUND',
  );
});

test('serviço: operador lista reservas sem PII, provenance ou motivos internos', async () => {
  const services = servicesFor(createSeedData(), 'operator');
  const page = await services.reservations.listReservations({ limit: 25 });

  assert.ok(page.items.length > 0);
  for (const item of page.items) {
    assertNoForbiddenDtoKeys(item as unknown as Record<string, unknown>);
    assert.equal('phone' in item, false);
    assert.equal('notes' in item, false);
    assert.equal('sourceRaw' in item, false);
  }

  const courtesy = page.items.find((item) => item.id === 'N-003');
  assert.ok(courtesy);
  assert.equal(courtesy.courtesy, 1);
  assert.equal(courtesy.guestsTotal, 3);
  assert.equal(courtesy.paidCents, 179300);
  assert.equal(courtesy.balanceCents, 0);
  assert.equal(courtesy.status, 'Pago');

  const partial = page.items.find((item) => item.id === 'N-001');
  assert.ok(partial);
  assert.equal(partial.status, 'Pagamento parcial');
  assert.equal(partial.balanceCents, 117156);
  assert.equal(partial.creditCents, 0);
});

test('serviço: detalhe de reserva é sensível só para admin', async () => {
  const operator = servicesFor(createSeedData(), 'operator');
  const safe = await operator.reservations.getReservation({ reservationId: 'N-001' });
  assertNoForbiddenDtoKeys(safe as unknown as Record<string, unknown>);
  assert.equal('phone' in safe, false);
  assert.equal('notes' in safe, false);
  assert.equal('sourceFile' in safe, false);

  const admin = servicesFor(createSeedData(), 'admin');
  const authorized = (await admin.reservations.getReservation({
    reservationId: 'N-001',
  })) as ReservationDetailAuthorized;
  assert.equal(authorized.phone, '(43) 8416-6734');
  assert.equal(authorized.notes.length > 0, true);
  assert.equal(authorized.source, 'import');
  assert.equal(authorized.sourceFile, 'planilha-natal-2026.xlsx');
  assert.equal(authorized.statusOverride, null);

  await assertErrorCode(
    () => admin.reservations.getReservation({ reservationId: 'N-999' }),
    'NOT_FOUND',
  );
});

test('serviço: reserva somente cortesia é gratuita e não gera receita', async () => {
  const data = createSeedData();
  data.reservations.push(
    baseReservation({
      id: 'CORTESIA-1',
      eventId: NATAL_2026,
      guestName: 'Convidado Cortesia',
      adults: 0,
      children: 0,
      courtesy: 2,
      totalCents: 0,
      legacyDueCents: 0,
      dataQualityFlags: [],
      waitlist: false,
      canceledAt: null,
    }),
  );
  const services = servicesFor(data, 'admin');
  const page = await services.reservations.listReservations({ limit: 25 });
  const courtesy = page.items.find((item) => item.id === 'CORTESIA-1');
  assert.ok(courtesy);
  assert.equal(courtesy.totalCents, 0);
  assert.equal(courtesy.paidCents, 0);
  assert.equal(courtesy.balanceCents, 0);
  assert.equal(courtesy.creditCents, 0);
  assert.equal(courtesy.guestsTotal, 2);
  assert.equal(courtesy.status, 'Pago');

  const metrics = await services.metrics.getEditionMetrics({ eventId: NATAL_2026 });
  assert.equal(metrics.courtesy, 3); // 1 da N-003 + 2 da cortesia
  assert.equal(metrics.soldCents, 647924);
});

test('serviço: lista de espera e canceladas ficam fora por padrão', async () => {
  const data = createSeedData();
  data.reservations.push(
    baseReservation({
      id: 'ESPERA-1',
      eventId: NATAL_2026,
      guestName: 'Espera Teste',
      waitlist: true,
      createdAt: '2026-11-25T12:00:00.000Z',
    }),
    baseReservation({
      id: 'CANCELADA-1',
      eventId: NATAL_2026,
      guestName: 'Cancelada Teste',
      canceledAt: '2026-12-01T00:00:00.000Z',
      createdAt: '2026-11-26T12:00:00.000Z',
    }),
  );
  const services = servicesFor(data, 'operator');

  const defaults = await services.reservations.listReservations({ limit: 25 });
  assert.equal(defaults.items.some((item) => item.id === 'ESPERA-1'), false);
  assert.equal(defaults.items.some((item) => item.id === 'CANCELADA-1'), false);

  const included = await services.reservations.listReservations({
    includeWaitlist: true,
    includeCanceled: true,
  });
  assert.equal(included.items.some((item) => item.id === 'ESPERA-1'), true);
  assert.equal(included.items.some((item) => item.id === 'CANCELADA-1'), true);

  const waitlist = included.items.find((item) => item.id === 'ESPERA-1');
  assert.equal(waitlist?.status, 'Lista de espera');
  const canceled = included.items.find((item) => item.id === 'CANCELADA-1');
  assert.equal(canceled?.status, 'Cancelado');
});

test('serviço: métricas de edição aberta usam pagamentos operacionais', async () => {
  const services = servicesFor();
  const natal = await services.metrics.getEditionMetrics({ eventId: NATAL_2026 });

  assert.equal(natal.reservations, 3);
  assert.equal(natal.adults, 6);
  assert.equal(natal.children, 2);
  assert.equal(natal.courtesy, 1);
  assert.equal(natal.guests, 9);
  assert.equal(natal.soldCents, 647924);
  assert.equal(natal.receivedCents, 413612);
  assert.equal(natal.pendingCents, 234312);
  assert.equal(natal.financialQuality, 'complete');
  assert.equal(natal.isHistorical, false);
  assert.equal(natal.hasDailySnapshots, false);

  const reveillon = await services.metrics.getEditionMetrics({ eventId: REVEILLON_2026 });
  assert.equal(reveillon.reservations, 3);
  assert.equal(reveillon.adults, 5);
  assert.equal(reveillon.soldCents, 544500);
  assert.equal(reveillon.receivedCents, 435600);
  assert.equal(reveillon.pendingCents, 108900);

  await assertErrorCode(
    () => services.metrics.getEditionMetrics({ eventId: '00000000-0000-4000-8000-000000000000' }),
    'NOT_FOUND',
  );
});

test('serviço: edição histórica incompleta não afirma recebido nem saldo', async () => {
  const incomplete = createSeedData();
  incomplete.reservations.push(
    baseReservation({
      id: 'H-INCOMPLETA',
      eventId: NATAL_2025,
      guestName: 'Histórico Incompleto',
      adults: 2,
      children: 0,
      courtesy: 0,
      totalCents: 1000,
      legacyDueCents: 500,
      isHistorical: true,
      dataQualityFlags: ['pagamento_vazio'],
    }),
  );
  const incompleteServices = servicesFor(incomplete, 'admin');
  const partialMetrics = await incompleteServices.metrics.getEditionMetrics({
    eventId: NATAL_2025,
  });
  assert.equal(partialMetrics.isHistorical, true);
  assert.equal(partialMetrics.reservations, 1);
  assert.equal(partialMetrics.soldCents, 1000);
  assert.equal(partialMetrics.receivedCents, null);
  assert.equal(partialMetrics.pendingCents, null);
  assert.equal(partialMetrics.financialQuality, 'partial');

  const complete = createSeedData();
  complete.reservations.push(
    baseReservation({
      id: 'H-COMPLETA',
      eventId: NATAL_2025,
      guestName: 'Histórico Completo',
      adults: 2,
      children: 0,
      courtesy: 0,
      totalCents: 1000,
      legacyDueCents: 500,
      isHistorical: true,
      dataQualityFlags: [],
    }),
  );
  complete.payments.push({
    id: 'pay-H-COMPLETA',
    reservationId: 'H-COMPLETA',
    amountCents: 500,
    method: 'outro',
    paidAt: '2025-12-24',
    note: '',
    origin: 'imported',
    createdByEmployeeId: null,
    createdAt: '2025-12-24T12:00:00.000Z',
  });
  complete.legacyFinancials.push({
    reservationId: 'H-COMPLETA',
    totalCents: 1000,
    paidCents: 500,
    dueCents: 500,
    quality: 'complete',
    sourceFile: 'planilha-natal-2025.xlsx',
    sourceSheet: 'Natal',
    sourceRow: 2,
    note: '',
    createdAt: '2025-12-24T12:00:00.000Z',
    updatedAt: '2025-12-24T12:00:00.000Z',
  });
  const completeServices = servicesFor(complete, 'admin');
  const completeMetrics = await completeServices.metrics.getEditionMetrics({
    eventId: NATAL_2025,
  });
  assert.equal(completeMetrics.receivedCents, 500);
  assert.equal(completeMetrics.pendingCents, 500);
  assert.equal(completeMetrics.financialQuality, 'complete');
});

test('serviço: comparação exige o mesmo tipo de evento e trata dados incompletos', async () => {
  const services = servicesFor();

  const sameType = await services.metrics.compareEditions({
    referenceEventId: NATAL_2026,
    comparisonEventId: NATAL_2025,
  });
  assert.equal(sameType.eventTypeId, '55555555-5555-4555-8555-000000000001');
  assert.equal(sameType.differences.reservations.absolute, 3);
  assert.equal(sameType.differences.reservations.direction, 'up');
  assert.equal(sameType.differences.soldCents.absolute, 647924);
  // A edição histórica não permite afirmar valores: a diferença é null.
  assert.equal(sameType.differences.receivedCents, null);
  assert.equal(sameType.differences.pendingCents, null);

  await assertErrorCode(
    () =>
      services.metrics.compareEditions({
        referenceEventId: NATAL_2026,
        comparisonEventId: REVEILLON_2026,
      }),
    'INVALID_INPUT',
  );
});

test('serviço: entradas inválidas falham fechado com erro tipado', async () => {
  const services = servicesFor();

  await assertErrorCode(() => services.events.listEventTypes({ limit: 0 }), 'INVALID_INPUT');
  await assertErrorCode(() => services.events.listEventTypes({ limit: 101 }), 'INVALID_INPUT');
  await assertErrorCode(
    () => services.events.listEventTypes({ extra: true } as never),
    'INVALID_INPUT',
  );
  await assertErrorCode(
    () => services.events.getEventEdition({ eventId: 'id com espaço!' }),
    'INVALID_INPUT',
  );
  await assertErrorCode(
    () => services.events.listEventEditions({ year: 1999 }),
    'INVALID_INPUT',
  );
  await assertErrorCode(
    () => services.reservations.listReservations({ query: '50%' }),
    'INVALID_INPUT',
  );
  await assertErrorCode(
    () => services.events.listEventTypes({ cursor: 'nao-e-um-cursor' }),
    'INVALID_CURSOR',
  );
});

test('serviço: autorização rejeita principal inválido e restringe PII a owner/admin', () => {
  assert.throws(
    () => assertCanRead({ userId: '   ', role: 'operator', permissions: [] }),
    (error: unknown) => error instanceof EventReadError && error.code === 'FORBIDDEN',
  );
  assert.throws(
    () => assertCanRead({ userId: 'u1', role: 'superuser' } as never),
    (error: unknown) => error instanceof EventReadError && error.code === 'FORBIDDEN',
  );
  assert.equal(canViewSensitiveReservation(createPrincipal({ userId: 'u1', role: 'operator' })), false);
  assert.equal(canViewSensitiveReservation(createPrincipal({ userId: 'u1', role: 'eventos' })), false);
  assert.equal(canViewSensitiveReservation(createPrincipal({ userId: 'u1', role: 'admin' })), true);
  assert.equal(canViewSensitiveReservation(createPrincipal({ userId: 'u1', role: 'owner' })), true);
});

test('serviço: métricas impõem o limite máximo e propagam RESULT_TOO_LARGE', async () => {
  let observedMax: number | null = null;
  let mode: 'null' | 'too-large' = 'null';
  const repository: EventReadRepository = {
    async listEventTypes() {
      throw new Error('não usado');
    },
    async listEventEditions() {
      throw new Error('não usado');
    },
    async getEventEdition() {
      return null;
    },
    async listReservations() {
      throw new Error('não usado');
    },
    async getReservation() {
      return null;
    },
    async getEditionMetricsData(query) {
      observedMax = query.maxReservations;
      if (mode === 'too-large') throw new EventReadError('RESULT_TOO_LARGE');
      return null;
    },
  };
  const services = createEventApplicationServices(
    repository,
    createPrincipal({ userId: 'user-1', role: 'admin' }),
  );

  await assertErrorCode(
    () => services.metrics.getEditionMetrics({ eventId: NATAL_2026 }),
    'NOT_FOUND',
  );
  assert.equal(observedMax, MAX_EDITION_RESERVATIONS);

  mode = 'too-large';
  await assertErrorCode(
    () => services.metrics.getEditionMetrics({ eventId: NATAL_2026 }),
    'RESULT_TOO_LARGE',
  );
});
