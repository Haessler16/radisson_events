import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../lib/store/json-store.ts';
import { currentPeriodEvents } from '../lib/domain/event-period.ts';
import {
  EVENT_STATUS_LABELS,
  eventManagementMetrics,
  hasDuplicateEdition,
  normalizeEventName,
  slugifyEventName,
  sortEditionsForManagement,
  uniqueEventSlug,
} from '../lib/domain/event-management.ts';
import {
  eventEditionCreateSchema,
  eventEditionUpdateSchema,
  eventTypeCreateSchema,
  eventTypeUpdateSchema,
} from '../lib/validation.ts';
import {
  SYNC_ROOT_FOLDER,
  SYNC_TARGETS,
  resolveSyncTargetEventId,
  type SyncTarget,
} from '../lib/import/sync.ts';
import type { EventRecord, EventTypeRecord } from '../lib/domain/types.ts';

type Actor = { employeeId: string; label: string };

async function withStore<T>(
  run: (context: { store: JsonStore; actor: Actor }) => Promise<T>,
): Promise<T> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-eventos-'));
  process.env.DATA_FILE = path.join(directory, 'db.json');
  try {
    const store = new JsonStore();
    const snapshot = await store.snapshot();
    const employee = snapshot.employees.find((item) => item.active);
    assert.ok(employee, 'funcionário ativo no seed');
    return await run({
      store,
      actor: { employeeId: employee.id, label: employee.name },
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.DATA_FILE;
  }
}

function eventType(overrides: Partial<EventTypeRecord> = {}): EventTypeRecord {
  return {
    id: 'tipo',
    slug: 'natal',
    name: 'Natal',
    description: null,
    active: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function edition(overrides: Partial<EventRecord> = {}): EventRecord {
  return {
    id: 'edicao',
    slug: 'natal-2026',
    name: 'Natal',
    eventDate: '2026-12-24',
    adultPriceCents: 10000,
    childPriceCents: 5000,
    courtesyFree: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    eventTypeId: 'tipo',
    editionYear: 2026,
    status: 'open',
    ...overrides,
  };
}

const editionPayload = (eventTypeId: string, overrides: Record<string, unknown> = {}) =>
  eventEditionCreateSchema.parse({
    eventTypeId,
    editionYear: 2027,
    name: 'Dia das Mães',
    adultPriceCents: 15000,
    childPriceCents: 7500,
    ...overrides,
  });

test('normaliza nomes e gera slug estável sem acentos', () => {
  assert.equal(normalizeEventName('  DIA   das Mães  '), 'dia das maes');
  assert.equal(slugifyEventName('Dia das Mães'), 'dia-das-maes');
  assert.equal(slugifyEventName('Réveillon'), 'reveillon');
  assert.equal(slugifyEventName('!!!'), 'evento');
  assert.equal(uniqueEventSlug('Natal', ['natal', 'natal-2']), 'natal-3');
  assert.equal(uniqueEventSlug('Páscoa', ['natal']), 'pascoa');
});

test('duplicidade exige mesmo tipo, ano e nome normalizado', () => {
  const events = [edition({ id: 'a', name: 'Natal', editionYear: 2026 })];
  assert.equal(
    hasDuplicateEdition(events, { eventTypeId: 'tipo', editionYear: 2026, name: 'natal' }),
    true,
  );
  assert.equal(
    hasDuplicateEdition(events, { eventTypeId: 'outro', editionYear: 2026, name: 'Natal' }),
    false,
  );
  assert.equal(
    hasDuplicateEdition(events, { eventTypeId: 'tipo', editionYear: 2027, name: 'Natal' }),
    false,
  );
  assert.equal(
    hasDuplicateEdition(events, {
      eventTypeId: 'tipo',
      editionYear: 2026,
      name: 'Natal',
      ignoreId: 'a',
    }),
    false,
  );
  // Duas edições legítimas no mesmo ano são permitidas com nomes distintos.
  assert.equal(
    hasDuplicateEdition(events, { eventTypeId: 'tipo', editionYear: 2026, name: 'Natal - Turno 2' }),
    false,
  );
});

test('ordena gestão com abertas, planejamento e histórico', () => {
  const sorted = sortEditionsForManagement([
    edition({ id: 'hist', status: 'archived', eventDate: '2025-12-24', editionYear: 2025 }),
    edition({ id: 'plan', status: 'planning', eventDate: '2027-05-10', editionYear: 2027 }),
    edition({ id: 'open', status: 'open', eventDate: '2026-12-24', editionYear: 2026 }),
    edition({ id: 'closed', status: 'closed', eventDate: '2026-11-01', editionYear: 2026 }),
  ]);
  assert.deepEqual(sorted.map((item) => item.id), ['open', 'plan', 'closed', 'hist']);
  assert.equal(EVENT_STATUS_LABELS.planning, 'Planejamento');
});

test('métricas usam dados reais e não o nome do evento', () => {
  const metrics = eventManagementMetrics(
    [
      edition({ id: '1', status: 'open' }),
      edition({ id: '2', status: 'planning' }),
      edition({ id: '3', status: 'closed' }),
      edition({ id: '4', status: 'archived' }),
    ],
    [eventType({ id: 'a', active: true }), eventType({ id: 'b', name: 'Páscoa', active: false })],
  );
  assert.deepEqual(metrics, {
    activeTypes: 1,
    openEditions: 1,
    planningEditions: 1,
    historicalEditions: 2,
  });
});

test('schema de edição assume planejamento e fora do período atual', () => {
  const payload = editionPayload('11111111-1111-4111-8111-111111111111');
  assert.equal(payload.status, 'planning');
  assert.equal(payload.includeInCurrentPeriod, false);
  assert.equal(payload.courtesyFree, true);
  assert.equal(payload.eventDate, null);
  assert.throws(() => eventEditionCreateSchema.parse({ eventTypeId: 'x' }), /uuid/i);
  assert.doesNotThrow(() => eventTypeCreateSchema.parse({ name: 'Dia das Mães' }));

  // Atualizações parciais não podem preencher `description` com null e apagar
  // o valor existente (ex.: apenas desativar um tipo ou mudar o estado).
  assert.equal('description' in eventTypeUpdateSchema.parse({ active: false }), false);
  assert.equal('description' in eventEditionUpdateSchema.parse({ status: 'closed' }), false);
  assert.throws(() => eventTypeUpdateSchema.parse({}), /ao menos um campo/);
  assert.throws(() => eventEditionUpdateSchema.parse({}), /ao menos um campo/);
});

test('cria tipo com slug automático e recusa nome repetido', async () => {
  await withStore(async ({ store, actor }) => {
    const type = await store.createEventType(
      { name: 'Dia das Mães', description: 'Almoço especial' },
      actor,
    );
    assert.equal(type.slug, 'dia-das-maes');
    assert.equal(type.active, true);

    await assert.rejects(
      store.createEventType({ name: 'DIA DAS MAES', description: null }, actor),
      /Já existe um tipo/,
    );

    const snapshot = await store.snapshot();
    const audit = snapshot.auditLogs.find(
      (log) => log.entityType === 'event_type' && log.entityId === type.id,
    );
    assert.equal(audit?.action, 'tipo_evento_criado');
  });
});

test('renomear tipo normaliza o slug e preserva a unicidade', async () => {
  await withStore(async ({ store, actor }) => {
    const first = await store.createEventType({ name: 'Dia das Mães', description: null }, actor);
    const second = await store.createEventType({ name: 'Páscoa', description: null }, actor);
    assert.equal(first.slug, 'dia-das-maes');
    assert.equal(second.slug, 'pascoa');

    await assert.rejects(
      store.updateEventType(
        first.id,
        eventTypeUpdateSchema.parse({ name: 'PÁSCOA' }),
        actor,
      ),
      /Já existe um tipo/,
    );

    const renamed = await store.updateEventType(
      first.id,
      eventTypeUpdateSchema.parse({ name: 'Dia das Mães Especial' }),
      actor,
    );
    assert.equal(renamed.slug, 'dia-das-maes-especial');
  });
});

test('cria edição em planejamento, fora do período atual e sem preço por nome', async () => {
  await withStore(async ({ store, actor }) => {
    const type = await store.createEventType({ name: 'Páscoa', description: null }, actor);
    const created = await store.createEventEdition(
      editionPayload(type.id, { name: 'Páscoa', editionYear: 2027, adultPriceCents: 18900 }),
      actor,
    );

    assert.equal(created.status, 'planning');
    assert.equal(created.isCurrentPeriod, false);
    assert.equal(created.eventTypeId, type.id);
    assert.equal(created.editionYear, 2027);
    assert.equal(created.slug, 'pascoa-2027');
    assert.equal(created.adultPriceCents, 18900);
    assert.equal(created.childPriceCents, 7500);

    const snapshot = await store.snapshot();
    assert.equal(currentPeriodEvents(snapshot.events).some((item) => item.id === created.id), false);

    // Mesma edição pode entrar no período somente por decisão explícita.
    const included = await store.createEventEdition(
      editionPayload(type.id, {
        name: 'Páscoa - Turno 2',
        editionYear: 2027,
        includeInCurrentPeriod: true,
        status: 'open',
      }),
      actor,
    );
    const after = await store.snapshot();
    assert.equal(currentPeriodEvents(after.events).some((item) => item.id === included.id), true);

    await assert.rejects(
      store.createEventEdition(
        editionPayload(type.id, {
          name: 'Páscoa encerrada',
          includeInCurrentPeriod: true,
          status: 'closed',
        }),
        actor,
      ),
      /encerrada ou arquivada/,
    );
  });
});

test('impede duplicidade acidental e permite edições distintas no mesmo ano', async () => {
  await withStore(async ({ store, actor }) => {
    const type = await store.createEventType({ name: 'Páscoa', description: null }, actor);
    await store.createEventEdition(
      editionPayload(type.id, { name: 'Páscoa', editionYear: 2028 }),
      actor,
    );
    await assert.rejects(
      store.createEventEdition(
        editionPayload(type.id, { name: 'pascoa', editionYear: 2028 }),
        actor,
      ),
      /mesmo ano e nome/,
    );
    const second = await store.createEventEdition(
      editionPayload(type.id, { name: 'Páscoa - Turno 2', editionYear: 2028 }),
      actor,
    );
    assert.equal(second.editionYear, 2028);
  });
});

test('preços são da edição e alterar preço não recalcula reservas existentes', async () => {
  await withStore(async ({ store, actor }) => {
    const type = await store.createEventType({ name: 'Dia das Mães', description: null }, actor);
    const event = await store.createEventEdition(
      editionPayload(type.id, {
        name: 'Dia das Mães',
        editionYear: 2029,
        description: 'Almoço comemorativo',
        status: 'open',
        includeInCurrentPeriod: true,
        adultPriceCents: 10000,
        childPriceCents: 5000,
      }),
      actor,
    );

    const reservation = await store.createReservation(
      {
        eventId: event.id,
        employeeId: actor.employeeId,
        guestName: 'Cliente teste',
        phone: '',
        bookingCode: '',
        stay: false,
        adults: 2,
        children: 1,
        courtesy: 0,
        notes: '',
        initialPaymentCents: 0,
        paymentMethod: 'pix',
        paidAt: '2029-05-01',
        statusOverride: null,
        statusOverrideReason: null,
      },
      actor,
    );
    assert.equal(reservation.totalCents, 25000);

    const updated = await store.updateEventEdition(
      event.id,
      eventEditionUpdateSchema.parse({ adultPriceCents: 12000, childPriceCents: 6000 }),
      actor,
    );
    assert.equal(updated.adultPriceCents, 12000);
    assert.equal(updated.description, 'Almoço comemorativo');
    assert.equal(updated.slug, event.slug, 'edição existente mantém o slug ao editar');

    let snapshot = await store.snapshot();
    const preserved = snapshot.reservations.find((item) => item.id === reservation.id);
    assert.equal(preserved?.totalCents, 25000);

    // Uma nova reserva usa o preço atual da edição, não o nome "Dia das Mães".
    const newer = await store.createReservation(
      {
        eventId: event.id,
        employeeId: actor.employeeId,
        guestName: 'Outro cliente',
        phone: '',
        bookingCode: '',
        stay: false,
        adults: 1,
        children: 0,
        courtesy: 0,
        notes: '',
        initialPaymentCents: 0,
        paymentMethod: 'pix',
        paidAt: '2029-05-02',
        statusOverride: null,
        statusOverrideReason: null,
      },
      actor,
    );
    assert.equal(newer.totalCents, 12000);

    // Outra edição do mesmo tipo mantém preço próprio.
    const other = await store.createEventEdition(
      editionPayload(type.id, {
        name: 'Dia das Mães - Jantar',
        editionYear: 2029,
        adultPriceCents: 20000,
      }),
      actor,
    );
    assert.equal(other.adultPriceCents, 20000);
    snapshot = await store.snapshot();
    assert.equal(
      snapshot.events.find((item) => item.id === event.id)?.adultPriceCents,
      12000,
    );
  });
});

test('desativar tipo preserva edições/reservas e bloqueia novas edições', async () => {
  await withStore(async ({ store, actor }) => {
    const type = await store.createEventType(
      { name: 'Corporativo', description: 'Confraternização da empresa' },
      actor,
    );
    const event = await store.createEventEdition(
      editionPayload(type.id, {
        name: 'Corporativo',
        editionYear: 2030,
        description: 'Salão principal',
        status: 'open',
        includeInCurrentPeriod: true,
      }),
      actor,
    );
    const reservation = await store.createReservation(
      {
        eventId: event.id,
        employeeId: actor.employeeId,
        guestName: 'Cliente réveillon',
        phone: '',
        bookingCode: '',
        stay: true,
        adults: 1,
        children: 0,
        courtesy: 0,
        notes: '',
        initialPaymentCents: 0,
        paymentMethod: 'pix',
        paidAt: '2030-12-30',
        statusOverride: null,
        statusOverrideReason: null,
      },
      actor,
    );

    await store.updateEventType(type.id, eventTypeUpdateSchema.parse({ active: false }), actor);
    await assert.rejects(
      store.createEventEdition(
        editionPayload(type.id, { name: 'Réveillon 2031', editionYear: 2031 }),
        actor,
      ),
      /inativo/,
    );

    const snapshot = await store.snapshot();
    assert.equal(snapshot.eventTypes.find((item) => item.id === type.id)?.active, false);
    assert.equal(
      snapshot.eventTypes.find((item) => item.id === type.id)?.description,
      'Confraternização da empresa',
    );
    assert.equal(snapshot.events.find((item) => item.id === event.id)?.status, 'open');
    assert.equal(snapshot.events.find((item) => item.id === event.id)?.description, 'Salão principal');
    assert.equal(snapshot.reservations.find((item) => item.id === reservation.id)?.totalCents, 15000);
  });
});

test('exclusão física de tipo só é permitida sem edições', async () => {
  await withStore(async ({ store, actor }) => {
    const withEdition = await store.createEventType({ name: 'Formatura', description: null }, actor);
    await store.createEventEdition(
      editionPayload(withEdition.id, { name: 'Formatura', editionYear: 2032 }),
      actor,
    );
    await assert.rejects(store.deleteEventType(withEdition.id, actor), /não pode ser excluído/);

    const empty = await store.createEventType({ name: 'Corporativo', description: null }, actor);
    await store.deleteEventType(empty.id, actor);
    const snapshot = await store.snapshot();
    assert.equal(snapshot.eventTypes.some((item) => item.id === empty.id), false);
  });
});

test('sincronização resolve pelo slug estável e mantém alvos fixos', () => {
  const natal = SYNC_TARGETS.find((target) => target.key === 'natal');
  const reveillon = SYNC_TARGETS.find((target) => target.key === 'reveillon');
  assert.ok(natal);
  assert.ok(reveillon);
  assert.equal(SYNC_ROOT_FOLDER, '00 - CEIAS_2026');
  assert.deepEqual(SYNC_TARGETS.map((target) => target.key), ['natal', 'reveillon']);
  assert.equal(natal.fileName, 'RESERVAS NATAL 2026.xlsx');
  assert.equal(
    natal.relativePath,
    '2026/1 - CEIA NATAL/RESERVAS NATAL 2026.xlsx',
  );
  assert.equal(reveillon.fileName, 'RESERVAS REVEILLON 2026.xlsx');
  assert.equal(
    reveillon.relativePath,
    '2026/2 - CEIA REVEILLON/RESERVAS REVEILLON 2026.xlsx',
  );

  const events = [
    {
      id: 'renomeada',
      slug: 'natal-2026',
      name: 'Ceia de Natal Especial',
      editionYear: 2026,
      eventDate: '2026-12-24',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'antiga',
      slug: 'natal-2025',
      name: 'Natal',
      editionYear: 2025,
      eventDate: '2025-12-24',
      createdAt: '2025-01-01T00:00:00.000Z',
    },
  ];
  assert.equal(resolveSyncTargetEventId(natal, events), 'renomeada');

  // Base antiga sem slug estável continua resolvendo pelo nome visível, mas
  // nunca escolhe uma edição histórica de outro ano.
  const legacy = [
    {
      id: 'legado-2025',
      slug: 'x',
      name: 'Réveillon',
      editionYear: 2025,
      eventDate: '2025-12-31',
      createdAt: '2025-01-01T00:00:00.000Z',
    },
    {
      id: 'legado-2026',
      slug: 'y',
      name: 'Réveillon',
      editionYear: 2026,
      eventDate: '2026-12-31',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  assert.equal(resolveSyncTargetEventId(reveillon, legacy), 'legado-2026');
  assert.equal(
    resolveSyncTargetEventId(reveillon as SyncTarget, legacy.filter((item) => item.id !== 'legado-2026')),
    null,
  );
  assert.equal(resolveSyncTargetEventId(reveillon as SyncTarget, []), null);
});
