import test from 'node:test';
import assert from 'node:assert/strict';
import {
  currentPeriodEvents,
  eventsForYear,
  historicalEvents,
  historicalYears,
  upcomingEvents,
  eventLabel,
} from '../lib/domain/event-period.ts';
import { paginate } from '../lib/domain/pagination.ts';
import type { EventRecord } from '../lib/domain/types.ts';

function event(overrides: Partial<EventRecord> & Pick<EventRecord, 'id' | 'name'>): EventRecord {
  return {
    slug: `${overrides.name.toLowerCase()}-${overrides.editionYear ?? 2026}`,
    eventDate: '',
    adultPriceCents: 0,
    childPriceCents: 0,
    courtesyFree: true,
    createdAt: '2026-11-01T12:00:00.000Z',
    status: 'open',
    editionYear: 2026,
    isCurrentPeriod: false,
    ...overrides,
  };
}

const events: EventRecord[] = [
  event({ id: 'natal-2026', name: 'Natal', editionYear: 2026, isCurrentPeriod: true }),
  event({ id: 'reveillon-2027', name: 'Réveillon', editionYear: 2027, isCurrentPeriod: true }),
  event({ id: 'natal-2025', name: 'Natal', editionYear: 2025, status: 'archived' }),
  event({ id: 'reveillon-2025', name: 'Réveillon', editionYear: 2025, status: 'archived' }),
  event({ id: 'natal-2024', name: 'Natal', editionYear: 2024, status: 'archived' }),
  event({ id: 'natal-2027', name: 'Natal', editionYear: 2027, status: 'planning' }),
];

test('o período atual aceita mais de uma edição e não depende do ano calendário', () => {
  const current = currentPeriodEvents(events).map((item) => item.id);
  assert.deepEqual(current, ['natal-2026', 'reveillon-2027']);
  assert.ok(!current.includes('natal-2027'), 'edição futura em planejamento não é atual');
});

test('edição arquivada ou em planejamento fica fora do período atual', () => {
  const current = currentPeriodEvents([
    event({ id: 'arquivada', name: 'Natal', isCurrentPeriod: true, status: 'archived' }),
    event({ id: 'planejada', name: 'Natal', isCurrentPeriod: false, status: 'planning' }),
  ]);
  assert.deepEqual(current, []);
});

test('histórico lista os anos disponíveis sem misturar o período atual', () => {
  assert.deepEqual(historicalYears(events), [2025, 2024]);
  assert.deepEqual(
    historicalEvents(events).map((item) => item.id),
    ['natal-2025', 'reveillon-2025', 'natal-2024'],
  );
});

test('edição futura em planejamento fica fora do histórico', () => {
  const historical = historicalEvents(events).map((item) => item.id);
  assert.ok(!historical.includes('natal-2027'), 'planejamento não é histórico');
  assert.ok(!historicalYears(events).includes(2027), 'ano futuro não aparece no seletor');
  assert.deepEqual(upcomingEvents(events).map((item) => item.id), ['natal-2027']);
  assert.deepEqual(eventsForYear(events, 2027), []);
});

test('a seleção por ano traz somente as edições daquele ano', () => {
  assert.deepEqual(
    eventsForYear(events, 2025).map((item) => item.id),
    ['natal-2025', 'reveillon-2025'],
  );
  assert.deepEqual(eventsForYear(events, 2023), []);
  assert.deepEqual(eventsForYear(events, null), []);
});

test('rótulo da edição mostra nome e ano reais', () => {
  assert.equal(eventLabel(events[0]), 'Natal 2026');
  assert.equal(eventLabel(events[1]), 'Réveillon 2027');
});

test('paginação limita a página e informa o intervalo exibido', () => {
  const items = Array.from({ length: 138 }, (_, index) => index + 1);

  const first = paginate(items, { page: 1, pageSize: 25 });
  assert.equal(first.total, 138);
  assert.equal(first.totalPages, 6);
  assert.equal(first.data.length, 25);
  assert.deepEqual([first.firstItem, first.lastItem], [1, 25]);

  const last = paginate(items, { page: 6, pageSize: 25 });
  assert.equal(last.data.length, 13);
  assert.deepEqual([last.firstItem, last.lastItem], [126, 138]);

  // Página fora do intervalo (registros removidos) volta para a última válida.
  const clamped = paginate(items, { page: 99, pageSize: 25 });
  assert.equal(clamped.currentPage, 6);
  assert.equal(clamped.totalPages, 6);

  const low = paginate(items, { page: -3, pageSize: 10 });
  assert.equal(low.currentPage, 1);
  assert.equal(low.totalPages, 14);
});

test('paginação de lista vazia não cria página inexistente', () => {
  const empty = paginate([], { page: 4, pageSize: 25 });
  assert.deepEqual(empty.data, []);
  assert.equal(empty.currentPage, 1);
  assert.equal(empty.totalPages, 1);
  assert.deepEqual([empty.firstItem, empty.lastItem], [0, 0]);
});
