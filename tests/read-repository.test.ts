import test from 'node:test';
import assert from 'node:assert/strict';
import { JsonEventReadRepository } from '../lib/store/json-read-repository.ts';
import { buildSnapshot, createSeedData, type StoreData } from '../lib/store/seed.ts';
import type { DataSnapshot } from '../lib/domain/types.ts';

const EVENT_NATAL = '11111111-1111-4111-8111-111111111111';
const EVENT_REVEILLON = '22222222-2222-4222-8222-222222222222';
const HISTORICAL_NATAL = '66666666-6666-4666-8666-000000000001';

function repositoryFor(data: StoreData = createSeedData()) {
  const snapshot: DataSnapshot = buildSnapshot(data);
  return new JsonEventReadRepository({ snapshot: async () => snapshot });
}

/**
 * Colunas que o repositório NUNCA deve buscar/entregar numa listagem.
 * `source` e `statusOverride` continuam disponíveis internamente porque o
 * status derivado depende do override; o DTO público os remove (ver testes de
 * serviço com FORBIDDEN_RESERVATION_LIST_KEYS).
 */
const SENSITIVE_REPOSITORY_KEYS = [
  'phone',
  'notes',
  'sourceRaw',
  'sourceFile',
  'sourceSheet',
  'sourceRow',
  'statusOverrideReason',
  'canceledReason',
  'dataQualityFlags',
] as const;

function assertNoSensitiveRepositoryKeys(record: Record<string, unknown>) {
  for (const key of SENSITIVE_REPOSITORY_KEYS) {
    assert.equal(key in record, false, `campo sensível exposto no repositório: ${key}`);
  }
}

test('repositório JSON: tipos de evento ordenados e paginação por cursor', async () => {
  const repo = repositoryFor();
  const first = await repo.listEventTypes({ limit: 1, cursor: null });
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].slug, 'natal');
  assert.ok(first.nextCursor);

  const second = await repo.listEventTypes({ limit: 1, cursor: first.nextCursor });
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].slug, 'reveillon');
  assert.equal(second.nextCursor, null);

  const all = await repo.listEventTypes({ limit: 25, cursor: null });
  assert.deepEqual(all.items.map((item) => item.slug), ['natal', 'reveillon']);
});

test('repositório JSON: cursor inválido e cursor de outra listagem são recusados', async () => {
  const repo = repositoryFor();
  await assert.rejects(
    () => repo.listEventTypes({ limit: 25, cursor: 'nao-e-um-cursor' }),
    (error: unknown) => (error as { code?: string }).code === 'INVALID_CURSOR',
  );

  const page = await repo.listEventTypes({ limit: 1, cursor: null });
  await assert.rejects(
    () => repo.listEventEditions({ limit: 1, cursor: page.nextCursor }),
    (error: unknown) => (error as { code?: string }).code === 'INVALID_CURSOR',
  );
});

test('repositório JSON: filtros e ordenação de edições', async () => {
  const repo = repositoryFor();
  const all = await repo.listEventEditions({ limit: 25, cursor: null });
  assert.deepEqual(
    all.items.map((item) => `${item.name}:${item.editionYear}`),
    ['Natal:2026', 'Réveillon:2026', 'Natal:2025', 'Réveillon:2025'],
  );

  const natal = await repo.listEventEditions({
    limit: 25,
    cursor: null,
    eventTypeId: '55555555-5555-4555-8555-000000000001',
  });
  assert.deepEqual(natal.items.map((item) => item.editionYear), [2026, 2025]);

  const archived = await repo.listEventEditions({ limit: 25, cursor: null, status: 'archived' });
  assert.equal(archived.items.length, 2);
  assert.ok(archived.items.every((item) => item.status === 'archived'));

  const year = await repo.listEventEditions({ limit: 25, cursor: null, year: 2026 });
  assert.equal(year.items.length, 2);
});

test('repositório JSON: paginação estável em edições com cursor', async () => {
  const repo = repositoryFor();
  const first = await repo.listEventEditions({ limit: 1, cursor: null });
  assert.equal(first.items[0].slug, 'natal-2026');
  assert.ok(first.nextCursor);
  const second = await repo.listEventEditions({ limit: 1, cursor: first.nextCursor });
  assert.equal(second.items[0].slug, 'reveillon-2026');
  assert.ok(second.nextCursor);

  const third = await repo.listEventEditions({ limit: 2, cursor: second.nextCursor });
  assert.deepEqual(third.items.map((item) => item.slug), ['natal-2025', 'reveillon-2025']);
});

test('repositório JSON: lista de reservas é segura e nunca inclui campos proibidos', async () => {
  const repo = repositoryFor();
  const page = await repo.listReservations({
    limit: 25,
    cursor: null,
    includeWaitlist: false,
    includeCanceled: false,
  });
  assert.ok(page.items.length > 0);
  for (const item of page.items) {
    assertNoSensitiveRepositoryKeys(item.reservation as unknown as Record<string, unknown>);
  }
  const natal = await repo.listReservations({
    limit: 25,
    cursor: null,
    eventId: EVENT_NATAL,
    includeWaitlist: false,
    includeCanceled: false,
  });
  assert.ok(natal.items.every((item) => item.reservation.eventId === EVENT_NATAL));
  assert.deepEqual(natal.items.map((item) => item.reservation.guestName), [
    'Ana Paula Braga',
    'Fabio M. Malagó',
    'Maria Vanessa de Souza',
  ]);
});

test('repositório JSON: busca textual e paginação de reservas', async () => {
  const repo = repositoryFor();
  const search = await repo.listReservations({
    limit: 25,
    cursor: null,
    query: 'fabio',
    includeWaitlist: false,
    includeCanceled: false,
  });
  assert.equal(search.items.length, 1);
  assert.equal(search.items[0].reservation.guestName, 'Fabio M. Malagó');

  const first = await repo.listReservations({
    limit: 2,
    cursor: null,
    includeWaitlist: false,
    includeCanceled: false,
  });
  assert.equal(first.items.length, 2);
  assert.ok(first.nextCursor);
  const second = await repo.listReservations({
    limit: 2,
    cursor: first.nextCursor,
    includeWaitlist: false,
    includeCanceled: false,
  });
  const ids = new Set([...first.items, ...second.items].map((item) => item.reservation.id));
  assert.equal(ids.size, first.items.length + second.items.length);
});

test('repositório JSON: cancelações e lista de espera são excluídas por padrão', async () => {
  const data = createSeedData();
  const base = data.reservations[0];
  data.reservations.push(
    {
      ...base,
      id: 'TEST-CANCELED',
      guestName: 'Cancelada Teste',
      canceledAt: '2026-12-01T00:00:00.000Z',
      createdAt: '2026-11-25T12:00:00.000Z',
    },
    {
      ...base,
      id: 'TEST-WAITLIST',
      guestName: 'Espera Teste',
      waitlist: true,
      createdAt: '2026-11-24T12:00:00.000Z',
    },
  );
  const repo = repositoryFor(data);

  const defaults = await repo.listReservations({
    limit: 25,
    cursor: null,
    includeWaitlist: false,
    includeCanceled: false,
  });
  assert.equal(defaults.items.some((item) => item.reservation.id === 'TEST-CANCELED'), false);
  assert.equal(defaults.items.some((item) => item.reservation.id === 'TEST-WAITLIST'), false);

  const included = await repo.listReservations({
    limit: 25,
    cursor: null,
    includeWaitlist: true,
    includeCanceled: true,
  });
  assert.equal(included.items.some((item) => item.reservation.id === 'TEST-CANCELED'), true);
  assert.equal(included.items.some((item) => item.reservation.id === 'TEST-WAITLIST'), true);
});

test('repositório JSON: detalhe seguro omite PII e detalhe autorizado inclui', async () => {
  const repo = repositoryFor();
  const safe = await repo.getReservation({ id: 'N-001', sensitive: false });
  assert.ok(safe);
  assertNoSensitiveRepositoryKeys(safe.reservation as unknown as Record<string, unknown>);
  assert.equal('phone' in safe.reservation, false);
  assert.equal('notes' in safe.reservation, false);

  const authorized = await repo.getReservation({ id: 'N-001', sensitive: true });
  assert.ok(authorized);
  assert.equal(authorized.reservation.phone, '(43) 8416-6734');
  assert.equal(authorized.reservation.sourceRaw, null);
});

test('repositório JSON: métricas recusam conjunto acima do limite e evento inexistente', async () => {
  const repo = repositoryFor();
  await assert.rejects(
    () =>
      repo.getEditionMetricsData({
        eventId: EVENT_NATAL,
        includeWaitlist: false,
        maxReservations: 1,
      }),
    (error: unknown) => (error as { code?: string }).code === 'RESULT_TOO_LARGE',
  );
  const missing = await repo.getEditionMetricsData({
    eventId: '00000000-0000-4000-8000-000000000000',
    includeWaitlist: false,
    maxReservations: 5000,
  });
  assert.equal(missing, null);
  const historical = await repo.getEditionMetricsData({
    eventId: HISTORICAL_NATAL,
    includeWaitlist: false,
    maxReservations: 5000,
  });
  assert.ok(historical);
  assert.equal(historical.reservations.length, 0);
});

test('repositório JSON: detalhe de reserva inexistente retorna null', async () => {
  const repo = repositoryFor();
  const missing = await repo.getReservation({ id: 'N-999', sensitive: true });
  assert.equal(missing, null);
  const event = await repo.getEventEdition(EVENT_REVEILLON);
  assert.equal(event?.name, 'Réveillon');
});
