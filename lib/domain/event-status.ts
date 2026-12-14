import type { EventRecord, EventStatus } from './types.ts';

/**
 * Regras comerciais de estado das edições, compartilhadas por JSON Store e
 * Supabase. A interface também usa estas mensagens para não divergir do
 * servidor.
 *
 * Matriz:
 *   planning  → sem reservas novas, sem importação
 *   open      → reservas novas e importação operacional
 *   closed    → somente leitura
 *   archived  → somente leitura; aceita apenas importação histórica
 */
export const EVENT_NOT_OPEN_FOR_RESERVATIONS_MESSAGE =
  'Esta edição ainda não está aberta para reservas.';

export const LAST_CURRENT_EDITION_MESSAGE =
  'Não é possível encerrar ou arquivar a última edição do período operacional. Adicione outra edição aberta ao período atual antes de continuar.';

export function eventStatus(event: Pick<EventRecord, 'status'>): EventStatus {
  return (event.status ?? 'open') as EventStatus;
}

/** Encerrada ou arquivada nunca pode pertencer ao período operacional atual. */
export function isPeriodEligible(event: Pick<EventRecord, 'status'>): boolean {
  const status = eventStatus(event);
  return status !== 'closed' && status !== 'archived';
}

export function newReservationBlockedReason(event: Pick<EventRecord, 'status'>): string | null {
  return eventStatus(event) === 'open' ? null : EVENT_NOT_OPEN_FOR_RESERVATIONS_MESSAGE;
}

/**
 * Importação: o destino e o modo precisam ser coerentes. Um parâmetro
 * `historical` não pode transformar `planning` ou `closed` em importável.
 */
export function importBlockedReason(
  event: Pick<EventRecord, 'status'>,
  historical: boolean,
): string | null {
  const status = eventStatus(event);
  if (status === 'archived') {
    return historical
      ? null
      : 'A edição está arquivada. Marque a importação como histórica para continuar.';
  }
  if (historical) {
    return 'Importação histórica só é permitida em edição arquivada. Desmarque a opção ou escolha a edição histórica correta.';
  }
  if (status === 'open') return null;
  if (status === 'planning') {
    return 'Esta edição está em planejamento e não aceita importações.';
  }
  return 'A edição está encerrada e não aceita importações.';
}

/**
 * Verifica se, ao retirar `eventId` do período atual, ainda sobra ao menos uma
 * edição válida. `planning` conta como válida (não é histórica); `closed` e
 * `archived` nunca contam.
 */
export function hasAnotherCurrentEdition(
  events: Pick<EventRecord, 'id' | 'status' | 'isCurrentPeriod'>[],
  eventId: string,
): boolean {
  return events.some(
    (event) =>
      event.id !== eventId &&
      event.isCurrentPeriod === true &&
      isPeriodEligible(event),
  );
}
