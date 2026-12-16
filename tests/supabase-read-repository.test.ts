import test from 'node:test';
import assert from 'node:assert/strict';
import { SupabaseEventReadRepository } from '../lib/supabase/read-repository.ts';
import { parseContentRangeTotal } from '../lib/supabase/rest.ts';
import { AppError } from '../lib/security/errors.ts';
import { EventReadError } from '../lib/application/events/errors.ts';
import { createEventApplicationServices } from '../lib/application/events/index.ts';
import { createPrincipal } from '../lib/application/access/principal.ts';
import { JsonEventReadRepository } from '../lib/store/json-read-repository.ts';
import { buildSnapshot, createSeedData } from '../lib/store/seed.ts';

type Row = Record<string, unknown>;

const NATAL_2026 = '11111111-1111-4111-8111-111111111111';
const LEANDRO = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000006';

class FakeReadClient {
  readonly calls: Array<{
    table: string;
    query: string;
    options?: { quiet?: boolean; range?: { from: number; to: number } };
  }> = [];

  private readonly data: Record<string, Row[]>;

  constructor(data: Record<string, Row[]>) {
    this.data = data;
  }

  async select<T>(
    table: string,
    query = 'select=*',
    options: { quiet?: boolean; range?: { from: number; to: number } } = {},
  ): Promise<T[]> {
    this.calls.push({ table, query, options });
    return (this.data[table] ?? []) as T[];
  }

  async selectRange<T>(
    table: string,
    query: string,
    options: { range: { from: number; to: number }; quiet?: boolean },
  ): Promise<{ rows: T[]; total: number | null }> {
    this.calls.push({ table, query, options });
    const all = (this.data[table] ?? []) as T[];
    const limit = options.range.to - options.range.from + 1;
    return { rows: all.slice(0, Math.max(0, limit)), total: all.length };
  }

  lastQuery(table: string): string {
    const call = [...this.calls].reverse().find((item) => item.table === table);
    assert.ok(call, `consulta ausente para ${table}`);
    return call.query;
  }

  lastCall(table: string) {
    const call = [...this.calls].reverse().find((item) => item.table === table);
    assert.ok(call, `consulta ausente para ${table}`);
    return call;
  }
}

const EVENT_TYPE_ROWS: Row[] = [
  {
    id: '55555555-5555-4555-8555-000000000001',
    slug: 'natal',
    name: 'Natal',
    description: 'Ceia de Natal',
    active: true,
    created_at: '2026-11-01T12:00:00.000Z',
  },
  {
    id: '55555555-5555-4555-8555-000000000002',
    slug: 'reveillon',
    name: 'Réveillon',
    description: null,
    active: true,
    created_at: '2026-11-01T12:00:00.000Z',
  },
];

const RESERVATION_ROW: Row = {
  id: 'N-001',
  event_id: NATAL_2026,
  employee_id: LEANDRO,
  guest_name: 'Maria Vanessa de Souza',
  booking_code: '1091357196',
  stay: true,
  adults_count: 2,
  children_count: 1,
  courtesy_count: 0,
  total_cents: 234312,
  legacy_due_cents: 117156,
  is_historical: true,
  source: 'import',
  waitlist: false,
  canceled_at: null,
  status_override: null,
  created_at: '2026-11-18T12:00:00.000Z',
  updated_at: '2026-11-18T12:00:00.000Z',
  // Presentes no banco, mas NÃO devem ser selecionados na listagem.
  phone: '(43) 8416-6734',
  notes: 'nota interna',
  source_file: 'planilha-natal-2026.xlsx',
  source_raw: { headers: [], cells: [] },
  status_override_reason: 'motivo interno',
  canceled_reason: null,
  data_quality_flags: ['carga_inicial'],
};

const EVENT_ROW: Row = {
  id: NATAL_2026,
  name: 'Natal',
  slug: 'natal-2026',
};

const EMPLOYEE_ROW: Row = { id: LEANDRO, name: 'Leandro' };

const PAYMENT_ROW: Row = {
  id: 'pay-N-001',
  reservation_id: 'N-001',
  amount_cents: 117156,
  paid_at: '2026-11-18',
  origin: 'imported',
};

function clientWithListData(): FakeReadClient {
  return new FakeReadClient({
    event_types: EVENT_TYPE_ROWS,
    reservations: [RESERVATION_ROW],
    events: [EVENT_ROW],
    employees: [EMPLOYEE_ROW],
    payments: [PAYMENT_ROW],
  });
}

test('supabase: tipos de evento usam colunas explícitas e keyset', async () => {
  const client = clientWithListData();
  const repo = new SupabaseEventReadRepository(client);

  const page = await repo.listEventTypes({ limit: 1, cursor: null });
  const query = client.lastQuery('event_types'); // A query é registrada no select real; ver abaixo.

  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].slug, 'natal');
  assert.ok(page.nextCursor);
  assert.match(query, /select=id,slug,name,description,active,created_at/);
  assert.match(query, /order=slug\.asc,id\.asc/);
  assert.match(query, /limit=2/);
});

test('supabase: listagem de reservas nunca seleciona telefone, notas ou provenance', async () => {
  const client = clientWithListData();
  const repo = new SupabaseEventReadRepository(client);

  const page = await repo.listReservations({
    limit: 25,
    cursor: null,
    includeWaitlist: false,
    includeCanceled: false,
  });

  const query = client.lastQuery('reservations');
  assert.match(query, /select=id,event_id,employee_id,guest_name,booking_code,stay,adults_count,children_count,courtesy_count,total_cents,legacy_due_cents,is_historical,source,waitlist,canceled_at,status_override,created_at,updated_at/);
  assert.match(query, /order=created_at\.desc,id\.desc/);
  assert.match(query, /limit=26/);
  assert.match(query, /waitlist=eq\.false/);
  assert.match(query, /canceled_at=is\.null/);

  for (const forbidden of [
    'phone',
    'notes',
    'source_file',
    'source_sheet',
    'source_row',
    'source_raw',
    'status_override_reason',
    'canceled_reason',
    'data_quality_flags',
  ]) {
    assert.equal(query.includes(forbidden), false, `coluna sensível na consulta: ${forbidden}`);
  }

  assert.equal(page.items.length, 1);
  const item = page.items[0];
  assert.equal(item.eventName, 'Natal');
  assert.equal(item.employeeName, 'Leandro');
  assert.equal(item.payments.length, 1);
  assert.equal(item.payments[0].amountCents, 117156);
  assert.equal('phone' in item.reservation, false);
  assert.equal('notes' in item.reservation, false);
});

test('supabase: busca textual remove metacaracteres e usa cursor keyset', async () => {
  const secondReservation = {
    ...RESERVATION_ROW,
    id: 'N-002',
    created_at: '2026-11-19T12:00:00.000Z',
  };
  const client = new FakeReadClient({
    reservations: [secondReservation, RESERVATION_ROW],
    events: [EVENT_ROW],
    employees: [EMPLOYEE_ROW],
    payments: [PAYMENT_ROW],
  });
  const repo = new SupabaseEventReadRepository(client);

  const first = await repo.listReservations({
    limit: 1,
    cursor: null,
    query: 'ana%(*)',
    includeWaitlist: true,
    includeCanceled: true,
  });
  assert.ok(first.nextCursor);

  const termQuery = client.lastQuery('reservations');
  assert.match(termQuery, /guest_name\.ilike\.\*ana\*/);
  assert.equal(termQuery.includes('%'), false, 'metacaractere % não deve ir ao PostgREST');

  await repo.listReservations({
    limit: 1,
    cursor: first.nextCursor,
    query: 'ana%(*)',
    includeWaitlist: true,
    includeCanceled: true,
  });
  const cursorQuery = client.lastQuery('reservations');
  assert.match(cursorQuery, /created_at\.lt\./);
  assert.match(cursorQuery, /created_at\.eq\./);
});

test('supabase: detalhe de operador não consulta colunas sensíveis; admin consulta', async () => {
  const safeClient = clientWithListData();
  const safeRepo = new SupabaseEventReadRepository(safeClient);
  const safe = await safeRepo.getReservation({ id: 'N-001', sensitive: false });
  assert.ok(safe);
  const safeQuery = safeClient.lastQuery('reservations');
  assert.equal(safeQuery.includes('phone'), false);
  assert.equal(safeQuery.includes('notes'), false);
  assert.equal(safeQuery.includes('source_raw'), false);

  const adminClient = clientWithListData();
  const adminRepo = new SupabaseEventReadRepository(adminClient);
  const authorized = await adminRepo.getReservation({ id: 'N-001', sensitive: true });
  assert.ok(authorized);
  assert.equal('phone' in authorized.reservation, true);
  const adminQuery = adminClient.lastQuery('reservations');
  assert.match(adminQuery, /phone/);
  assert.match(adminQuery, /notes/);
  assert.match(adminQuery, /source_raw/);
});

test('supabase: métricas usam Range e recusam acima do limite', async () => {
  const metricsRows = [
    {
      id: 'N-001',
      event_id: NATAL_2026,
      adults_count: 2,
      children_count: 1,
      courtesy_count: 0,
      total_cents: 234312,
      legacy_due_cents: 117156,
      is_historical: true,
      canceled_at: null,
      waitlist: false,
      data_quality_flags: [],
    },
    {
      id: 'N-002',
      event_id: NATAL_2026,
      adults_count: 2,
      children_count: 1,
      courtesy_count: 0,
      total_cents: 234312,
      legacy_due_cents: 117156,
      is_historical: true,
      canceled_at: null,
      waitlist: false,
      data_quality_flags: [],
    },
  ];

  const overClient = new FakeReadClient({
    events: [
      {
        id: NATAL_2026,
        slug: 'natal-2026',
        name: 'Natal',
        event_date: '2026-12-24',
        adult_price_cents: 89650,
        child_price_cents: 44825,
        created_at: '2026-11-01T12:00:00.000Z',
        event_type_id: '55555555-5555-4555-8555-000000000001',
        edition_year: 2026,
        status: 'open',
        description: null,
        is_current_period: true,
      },
    ],
    reservations: metricsRows,
    payments: [],
    reservation_legacy_financials: [],
    event_metric_snapshots: [],
  });
  const overRepo = new SupabaseEventReadRepository(overClient);

  await assert.rejects(
    () =>
      overRepo.getEditionMetricsData({
        eventId: NATAL_2026,
        includeWaitlist: false,
        maxReservations: 1,
      }),
    (error: unknown) => error instanceof EventReadError && error.code === 'RESULT_TOO_LARGE',
  );
  const rangeCall = overClient.lastCall('reservations');
  assert.deepEqual(rangeCall.options?.range, { from: 0, to: 0 });

  const okClient = new FakeReadClient({
    events: [
      {
        id: NATAL_2026,
        slug: 'natal-2026',
        name: 'Natal',
        event_date: '2026-12-24',
        adult_price_cents: 89650,
        child_price_cents: 44825,
        created_at: '2026-11-01T12:00:00.000Z',
        event_type_id: '55555555-5555-4555-8555-000000000001',
        edition_year: 2026,
        status: 'open',
        description: null,
        is_current_period: true,
      },
    ],
    reservations: [metricsRows[0]],
    payments: [{ reservation_id: 'N-001', amount_cents: 117156, origin: 'imported' }],
    reservation_legacy_financials: [],
    event_metric_snapshots: [],
  });
  const okRepo = new SupabaseEventReadRepository(okClient);
  const data = await okRepo.getEditionMetricsData({
    eventId: NATAL_2026,
    includeWaitlist: false,
    maxReservations: 1,
  });
  assert.ok(data);
  assert.equal(data.reservations.length, 1);
  assert.equal(data.reservations[0].id, 'N-001');
  assert.equal(data.payments[0].amountCents, 117156);
});

test('supabase: falhas do banco viram erros de aplicação sem vazar detalhes', async () => {
  async function expectCode(status: number, code: string) {
    const repo = new SupabaseEventReadRepository({
      async select() {
        throw new AppError(`detalhe interno ${status}`, status);
      },
    });
    await assert.rejects(
      () => repo.listEventTypes({ limit: 25, cursor: null }),
      (error: unknown) => error instanceof EventReadError && error.code === code,
    );
  }

  await expectCode(401, 'AUTH_EXPIRED');
  await expectCode(403, 'FORBIDDEN');
  await expectCode(500, 'UPSTREAM_UNAVAILABLE');

  const repo = new SupabaseEventReadRepository({
    async select() {
      throw new Error('mensagem crua do banco');
    },
  });
  await assert.rejects(
    () => repo.listEventTypes({ limit: 25, cursor: null }),
    (error: unknown) =>
      error instanceof EventReadError &&
      error.code === 'UPSTREAM_UNAVAILABLE' &&
      !error.message.includes('mensagem crua'),
  );
});

test('supabase: Content-Range total é interpretado com segurança', () => {
  assert.equal(parseContentRangeTotal('0-0/2'), 2);
  assert.equal(parseContentRangeTotal('0-4999/5001'), 5001);
  assert.equal(parseContentRangeTotal('*/0'), 0);
  assert.equal(parseContentRangeTotal('0-9/*'), null);
  assert.equal(parseContentRangeTotal(null), null);
  assert.equal(parseContentRangeTotal('lixo'), null);
});

test('paridade: DTO do Supabase para N-001 é igual ao do repositório JSON', async () => {
  const jsonServices = createEventApplicationServices(
    new JsonEventReadRepository({
      snapshot: async () => buildSnapshot(createSeedData()),
    }),
    createPrincipal({ userId: 'u1', role: 'operator' }),
  );
  const jsonPage = await jsonServices.reservations.listReservations({
    limit: 25,
    query: 'Maria Vanessa',
  });
  const jsonSummary = jsonPage.items.find((item) => item.id === 'N-001');
  assert.ok(jsonSummary);

  const supaServices = createEventApplicationServices(
    new SupabaseEventReadRepository(clientWithListData()),
    createPrincipal({ userId: 'u1', role: 'operator' }),
  );
  const supaPage = await supaServices.reservations.listReservations({
    limit: 25,
    query: 'Maria Vanessa',
  });
  const supaSummary = supaPage.items.find((item) => item.id === 'N-001');
  assert.ok(supaSummary);

  assert.deepEqual(supaSummary, jsonSummary);
});
