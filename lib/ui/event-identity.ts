import type { EventRecord, EventTypeRecord } from '../domain/types.ts';
import { normalizeEventName } from '../domain/event-management.ts';

/**
 * Identidade visual por tipo de evento.
 *
 * A resolução usa apenas o slug/nome do tipo (ou, como fallback, o nome/slug
 * da edição). Nunca usa índice, ordem, ID de edição ou coluna de banco.
 * Tipos novos/desconhecidos caem no tom neutro.
 */
export type EventIdentityKey = 'natal' | 'reveillon' | 'neutral';

export type EventIdentityPalette = {
  key: EventIdentityKey;
  label: string;
  primary: string;
  soft: string;
  border: string;
  text: string;
  dark: {
    primary: string;
    soft: string;
    border: string;
    text: string;
  };
};

export const EVENT_IDENTITY_PALETTES: Record<EventIdentityKey, EventIdentityPalette> = {
  natal: {
    key: 'natal',
    label: 'Natal',
    primary: '#B94B50',
    soft: '#FBF2F2',
    border: '#E6BFC1',
    text: '#7A252B',
    dark: {
      primary: '#E39A9D',
      soft: '#2D1B1C',
      border: '#64383B',
      text: '#F3BEC0',
    },
  },
  reveillon: {
    key: 'reveillon',
    label: 'Réveillon',
    primary: '#43866A',
    soft: '#F1F7F4',
    border: '#BFDCCF',
    text: '#245642',
    dark: {
      primary: '#7FC4A6',
      soft: '#182A23',
      border: '#2F5648',
      text: '#A9DEC5',
    },
  },
  neutral: {
    key: 'neutral',
    label: 'Neutro',
    primary: '#897653',
    soft: '#F4F1E9',
    border: '#DDD6C8',
    text: '#4F4638',
    dark: {
      primary: '#C0A77A',
      soft: '#29261F',
      border: '#4D463A',
      text: '#C1BAAA',
    },
  },
};

export type EventIdentity = {
  key: EventIdentityKey;
  label: string;
  /** Classe que injeta as variáveis `--event-*` no elemento e descendentes. */
  toneClass: string;
};

/**
 * Remove um ano de edição no final (`natal-2026`, `Natal 2026`) para comparar
 * identidades sem depender do ano ou da edição concreta.
 */
function stripEditionYear(value: string): string {
  return value
    .replace(/[\s_-]*(?:19|20|21)\d{2}$/u, '')
    .replace(/[\s_-]+$/u, '')
    .trim();
}

function identityKeyFromValue(value: string | null | undefined): EventIdentityKey | null {
  if (!value) return null;
  const normalized = stripEditionYear(normalizeEventName(value));
  if (!normalized) return null;
  if (normalized === 'natal') return 'natal';
  if (normalized === 'reveillon') return 'reveillon';
  return null;
}

function identityFor(key: EventIdentityKey): EventIdentity {
  return {
    key,
    label: EVENT_IDENTITY_PALETTES[key].label,
    toneClass: `event-tone-${key}`,
  };
}

export function resolveEventIdentity(input: {
  eventTypeSlug?: string | null;
  eventTypeName?: string | null;
  eventName?: string | null;
  eventSlug?: string | null;
}): EventIdentity {
  const key =
    identityKeyFromValue(input.eventTypeSlug) ??
    identityKeyFromValue(input.eventTypeName) ??
    identityKeyFromValue(input.eventName) ??
    identityKeyFromValue(input.eventSlug) ??
    'neutral';
  return identityFor(key);
}

export function resolveEventIdentityForType(
  type: Pick<EventTypeRecord, 'slug' | 'name'> | null | undefined,
): EventIdentity {
  return resolveEventIdentity({
    eventTypeSlug: type?.slug,
    eventTypeName: type?.name,
  });
}

export function resolveEventIdentityForEdition(
  event: Pick<EventRecord, 'eventTypeId' | 'name' | 'slug'>,
  eventTypes: EventTypeRecord[] = [],
): EventIdentity {
  const type = event.eventTypeId
    ? eventTypes.find((candidate) => candidate.id === event.eventTypeId)
    : undefined;
  return resolveEventIdentity({
    eventTypeSlug: type?.slug,
    eventTypeName: type?.name,
    eventName: event.name,
    eventSlug: event.slug,
  });
}

/** Para reservas, que carregam o nome/slug da edição (sem `eventTypeId`). */
export function resolveEventIdentityFromReservation(event: {
  eventName?: string | null;
  eventSlug?: string | null;
}): EventIdentity {
  return resolveEventIdentity({
    eventName: event.eventName,
    eventSlug: event.eventSlug,
  });
}
