import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  EVENT_IDENTITY_PALETTES,
  resolveEventIdentity,
  resolveEventIdentityForEdition,
  resolveEventIdentityForType,
  resolveEventIdentityFromReservation,
} from '../lib/ui/event-identity.ts';
import { currentPeriodEvents } from '../lib/domain/event-period.ts';
import type { EventRecord, EventTypeRecord } from '../lib/domain/types.ts';

const NATAL_TYPE: EventTypeRecord = {
  id: 'type-natal',
  name: 'Natal',
  slug: 'natal',
  description: null,
  active: true,
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-01-01T00:00:00.000Z',
} as EventTypeRecord;

const REVEILLON_TYPE: EventTypeRecord = {
  id: 'type-reveillon',
  name: 'Réveillon',
  slug: 'reveillon',
  description: null,
  active: true,
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-01-01T00:00:00.000Z',
} as EventTypeRecord;

function edition(overrides: Partial<EventRecord>): EventRecord {
  return {
    id: 'event-1',
    eventTypeId: NATAL_TYPE.id,
    name: 'Natal',
    slug: 'natal',
    editionYear: 2026,
    eventDate: '2026-12-24',
    description: null,
    adultPriceCents: 0,
    childPriceCents: 0,
    status: 'open',
    isCurrentPeriod: true,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    ...overrides,
  } as EventRecord;
}

function hexToLuminance(hex: string): number {
  const channels = hex
    .replace('#', '')
    .match(/../g)!
    .map((part) => parseInt(part, 16) / 255)
    .map((value) =>
      value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    );
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(a: string, b: string): number {
  const first = hexToLuminance(a);
  const second = hexToLuminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

test('identidade de evento: Natal e Réveillon resolvidos por slug/nome normalizado', () => {
  assert.equal(resolveEventIdentity({ eventTypeSlug: 'natal' }).key, 'natal');
  assert.equal(resolveEventIdentity({ eventTypeName: 'NATAL' }).key, 'natal');
  assert.equal(resolveEventIdentity({ eventTypeSlug: 'reveillon' }).key, 'reveillon');
  assert.equal(resolveEventIdentity({ eventTypeName: 'Réveillon' }).key, 'reveillon');
  assert.equal(resolveEventIdentity({ eventTypeName: 'REVEILLON' }).key, 'reveillon');
});

test('identidade de evento: fallback de edição com ano e acentos', () => {
  assert.equal(resolveEventIdentity({ eventName: 'Natal 2026' }).key, 'natal');
  assert.equal(resolveEventIdentity({ eventName: 'Natal 2026 Especial' }).key, 'neutral');
  assert.equal(resolveEventIdentity({ eventSlug: 'natal-2026' }).key, 'natal');
  assert.equal(resolveEventIdentity({ eventSlug: 'reveillon-2026' }).key, 'reveillon');
  assert.equal(resolveEventIdentity({ eventName: 'Réveillon 2027' }).key, 'reveillon');
});

test('identidade de evento: tipos desconhecidos ou vazios caem no neutro', () => {
  assert.equal(resolveEventIdentity({}).key, 'neutral');
  assert.equal(resolveEventIdentity({ eventTypeName: 'Páscoa' }).key, 'neutral');
  assert.equal(resolveEventIdentity({ eventTypeSlug: 'dia-das-maes' }).key, 'neutral');
  assert.equal(resolveEventIdentity({ eventName: null, eventSlug: null }).key, 'neutral');
  assert.equal(resolveEventIdentityForType(null).key, 'neutral');
});

test('identidade de evento: usa tipo antes do nome da edição e nunca índice/ID', () => {
  const byType = resolveEventIdentityForEdition(
    edition({ eventTypeId: 'type-reveillon', name: 'Edição especial', slug: 'especial' }),
    [NATAL_TYPE, REVEILLON_TYPE],
  );
  assert.equal(byType.key, 'reveillon');

  const reversed = resolveEventIdentityForEdition(
    edition({ eventTypeId: 'type-reveillon', name: 'Edição especial', slug: 'especial' }),
    [REVEILLON_TYPE, NATAL_TYPE],
  );
  assert.equal(reversed.key, byType.key);

  const sameEditionOtherIndex = resolveEventIdentityForEdition(
    edition({ id: 'outro-id', eventTypeId: 'type-natal', name: 'Natal 2026', slug: 'natal-2026' }),
    [REVEILLON_TYPE, NATAL_TYPE],
  );
  assert.equal(sameEditionOtherIndex.key, 'natal');

  assert.equal(resolveEventIdentityForType(REVEILLON_TYPE).key, 'reveillon');
  assert.equal(
    resolveEventIdentityFromReservation({ eventName: 'Natal 2026', eventSlug: 'natal-2026' }).key,
    'natal',
  );
  assert.equal(
    resolveEventIdentityFromReservation({ eventName: 'Confraternização', eventSlug: 'confra' }).key,
    'neutral',
  );
});

test('período atual: ordem estável por data/nome, independente da ordem do banco', () => {
  const reveillon = edition({
    id: 'reveillon-2026',
    eventTypeId: REVEILLON_TYPE.id,
    slug: 'reveillon-2026',
    name: 'Réveillon',
    eventDate: '2026-12-31',
    editionYear: 2026,
    isCurrentPeriod: true,
  });
  const natal = edition({
    id: 'natal-2026',
    eventTypeId: NATAL_TYPE.id,
    slug: 'natal-2026',
    name: 'Natal',
    eventDate: '2026-12-24',
    editionYear: 2026,
    isCurrentPeriod: true,
  });

  // O banco pode devolver Réveillon antes de Natal (ex.: empate em created_at).
  assert.deepEqual(
    currentPeriodEvents([reveillon, natal]).map((event) => event.name),
    ['Natal', 'Réveillon'],
  );
  assert.deepEqual(
    currentPeriodEvents([
      { ...reveillon, eventDate: '' },
      { ...natal, eventDate: '' },
    ]).map((event) => event.name),
    ['Natal', 'Réveillon'],
  );
  // Edição sem data fica ao final, após as datadas.
  assert.deepEqual(
    currentPeriodEvents([
      { ...reveillon, eventDate: '' },
      natal,
    ]).map((event) => event.name),
    ['Natal', 'Réveillon'],
  );
  // Não altera o array original.
  const original = [reveillon, natal];
  currentPeriodEvents(original);
  assert.deepEqual(original.map((event) => event.name), ['Réveillon', 'Natal']);
});

test('identidade de evento: paletas oficiais e contraste suficiente', () => {
  const natal = EVENT_IDENTITY_PALETTES.natal;
  const reveillon = EVENT_IDENTITY_PALETTES.reveillon;
  const neutral = EVENT_IDENTITY_PALETTES.neutral;

  assert.equal(natal.primary, '#B94B50');
  assert.equal(reveillon.primary, '#43866A');
  assert.equal(neutral.primary, '#897653');

  for (const palette of [natal, reveillon, neutral]) {
    assert.ok(contrast(palette.text, palette.soft) >= 4.5, `${palette.key} light text`);
    assert.ok(
      contrast(palette.dark.text, palette.dark.soft) >= 4.5,
      `${palette.key} dark text`,
    );
    assert.ok(contrast(palette.primary, palette.soft) >= 3, `${palette.key} light primary`);
    assert.ok(
      contrast(palette.dark.primary, palette.dark.soft) >= 3,
      `${palette.key} dark primary`,
    );
  }
});

test('identidade de evento: CSS centralizado sem tokens antigos por tipo', async () => {
  const css = await fs.readFile(path.resolve('app/globals.css'), 'utf8');
  assert.match(css, /\.event-tone-natal/);
  assert.match(css, /\.event-tone-reveillon/);
  assert.match(css, /\.event-tone-neutral/);
  assert.match(css, /\.dark \.event-tone-natal/);
  assert.match(css, /\.dark \.event-tone-reveillon/);
  assert.match(css, /\.event-chip/);
  assert.match(css, /\.event-card/);
  assert.match(css, /\.event-dot/);
  assert.match(css, /\.event-option-selected/);
  assert.doesNotMatch(css, /--natal:/);
  assert.doesNotMatch(css, /--reveillon:/);

  const dashboard = await fs.readFile(
    path.resolve('app/(painel)/dashboard/dashboard-client.tsx'),
    'utf8',
  );
  assert.match(dashboard, /resolveEventIdentityForEdition/);
  assert.doesNotMatch(dashboard, /index % 2/);
  assert.doesNotMatch(dashboard, /dotClass/);

  const tailwind = await fs.readFile(path.resolve('tailwind.config.ts'), 'utf8');
  assert.doesNotMatch(tailwind, /natal:/);
  assert.doesNotMatch(tailwind, /reveillon:/);
});
