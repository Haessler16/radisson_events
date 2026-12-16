/**
 * Funções puras da interface de Mesas.
 *
 * Não recalculam ocupação: os estados e lugares vêm dos DTOs do backend
 * (`TableOccupancyDTO`). Aqui ficam apenas filtros, ordenação, distribuição
 * automática, pré-visualização de capacidade e mapeamentos de exibição.
 */
import type {
  TableDTO,
  TableMapDTO,
  TableMapTableDTO,
  TableOccupancyDTO,
  TableReservationDTO,
} from '../application/tables/dto.ts';
import {
  deriveTableOccupancy,
  isReservationAssignable,
  reservationPeople,
  type TableOccupancyStatus,
  type TableType,
} from '../domain/tables.ts';
import { currentPeriodEvents, eventLabel } from '../domain/event-period.ts';
import type { EventRecord } from '../domain/types.ts';

export type TableViewMode = 'map' | 'list';
export type TableStatusFilter = 'all' | TableOccupancyStatus;
export type TableTypeFilter = 'all' | TableType;
export type TableSortKey = 'number' | 'occupancy' | 'capacity';
export type TableSortDirection = 'asc' | 'desc';

export const TABLE_STATUS_LABELS: Record<TableOccupancyStatus, string> = {
  available: 'Disponível',
  partial: 'Parcial',
  full: 'Completa',
};

export const TABLE_TYPE_LABELS: Record<TableType, string> = {
  two: '2 lugares',
  four: '4 lugares',
  large: 'Grande',
};

export const TABLE_STATUS_FILTER_OPTIONS: { value: TableStatusFilter; label: string }[] = [
  { value: 'all', label: 'Todas' },
  { value: 'available', label: 'Disponíveis' },
  { value: 'partial', label: 'Parciais' },
  { value: 'full', label: 'Completas' },
];

export const TABLE_TYPE_FILTER_OPTIONS: { value: TableTypeFilter; label: string }[] = [
  { value: 'all', label: 'Todos os tipos' },
  { value: 'two', label: '2 lugares' },
  { value: 'four', label: '4 lugares' },
  { value: 'large', label: 'Grandes' },
];

/** Edições operacionais para Mesas: período atual, sem encerradas/arquivadas. */
export function operationalTableEvents(events: EventRecord[]): EventRecord[] {
  return currentPeriodEvents(events).filter((event) => {
    const status = event.status ?? 'open';
    return status === 'open' || status === 'planning';
  });
}

export function tableEventLabel(event: EventRecord): string {
  return eventLabel(event);
}

export type TableStatusCounts = {
  active: number;
  available: number;
  partial: number;
  full: number;
};

export function countTableStatuses(
  tables: readonly Pick<TableMapTableDTO, 'active' | 'occupancy'>[],
): TableStatusCounts {
  const counts: TableStatusCounts = { active: 0, available: 0, partial: 0, full: 0 };
  for (const table of tables) {
    if (!table.active) continue;
    counts.active += 1;
    counts[table.occupancy.status] += 1;
  }
  return counts;
}

export type TableFilterInput = {
  status: TableStatusFilter;
  type: TableTypeFilter;
  search: string;
};

export function filterTables<T extends TableMapTableDTO>(
  tables: readonly T[],
  filters: TableFilterInput,
): T[] {
  const term = filters.search.trim().toLowerCase();
  return tables.filter((table) => {
    if (filters.type !== 'all' && table.tableType !== filters.type) return false;
    if (filters.status !== 'all') {
      if (!table.active) return false;
      if (table.occupancy.status !== filters.status) return false;
    }
    if (!term) return true;
    if (String(table.tableNumber).includes(term)) return true;
    return table.assignments.some(
      (assignment) =>
        assignment.reservation.guestName.toLowerCase().includes(term) ||
        assignment.reservation.bookingCode.toLowerCase().includes(term),
    );
  });
}

function sortValue(table: TableMapTableDTO, key: TableSortKey): number {
  if (key === 'capacity') return table.capacity;
  if (key === 'occupancy') return table.occupancy.assignedPeople;
  return table.tableNumber;
}

export function sortTables<T extends TableMapTableDTO>(
  tables: readonly T[],
  key: TableSortKey,
  direction: TableSortDirection,
): T[] {
  const factor = direction === 'asc' ? 1 : -1;
  return [...tables].sort((a, b) => {
    const diff = sortValue(a, key) - sortValue(b, key);
    if (diff !== 0) return diff * factor;
    return a.tableNumber - b.tableNumber || a.id.localeCompare(b.id);
  });
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Limita a posição ao plano com margem visual para a mesa não sair da área. */
export function clampDragPosition(
  positionX: number,
  positionY: number,
  margin = 0.04,
): { positionX: number; positionY: number } {
  return {
    positionX: clamp(positionX, margin, 1 - margin),
    positionY: clamp(positionY, margin, 1 - margin),
  };
}

export type NormalizedRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export function pointerToNormalizedPosition(
  clientX: number,
  clientY: number,
  rect: NormalizedRect,
  margin = 0.04,
): { positionX: number; positionY: number } {
  if (rect.width <= 0 || rect.height <= 0) return { positionX: 0.5, positionY: 0.5 };
  const x = (clientX - rect.left) / rect.width;
  const y = (clientY - rect.top) / rect.height;
  return clampDragPosition(x, y, margin);
}

export type AutoLayoutItem = {
  tableId: string;
  tableNumber: number;
  positionX: number;
  positionY: number;
  rotation: number;
};

function roundPosition(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Distribuição automática em grade adaptada à proporção do salão.
 * Não altera números, capacidades, tipos nem atribuições; preserva rotação.
 */
export function planAutoLayout(
  tables: readonly Pick<
    TableDTO,
    'id' | 'tableNumber' | 'active' | 'rotation'
  >[],
): AutoLayoutItem[] {
  const active = [...tables]
    .filter((table) => table.active)
    .sort((a, b) => a.tableNumber - b.tableNumber || a.id.localeCompare(b.id));
  const count = active.length;
  if (count === 0) return [];

  const cols = Math.max(1, Math.ceil(Math.sqrt(count * 2)));
  const rows = Math.max(1, Math.ceil(count / cols));
  const items: AutoLayoutItem[] = [];

  for (let index = 0; index < count; index += 1) {
    const row = Math.floor(index / cols);
    const column = index % cols;
    const rowStart = row * cols;
    const rowCount = Math.min(cols, count - rowStart);
    const offset = (cols - rowCount) / 2;
    const positionX = (offset + column + 0.5) / cols;
    const positionY = (row + 0.5) / rows;
    items.push({
      tableId: active[index].id,
      tableNumber: active[index].tableNumber,
      positionX: roundPosition(positionX),
      positionY: roundPosition(positionY),
      rotation: active[index].rotation,
    });
  }
  return items;
}

/** Pré-visualização: usa a mesma regra única de ocupação do domínio. */
export function previewOccupancy(
  table: Pick<TableDTO, 'capacity' | 'occupancy'>,
  extraPeople: number,
): TableOccupancyDTO {
  return deriveTableOccupancy(table.capacity, table.occupancy.assignedPeople + extraPeople);
}

export function tableFitsPeople(
  table: Pick<TableDTO, 'active' | 'occupancy'>,
  people: number,
): boolean {
  return table.active && table.occupancy.availableSeats >= people;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type AssignableReservationOption = {
  id: string;
  eventId: string;
  guestName: string;
  bookingCode: string;
  adults: number;
  children: number;
  courtesy: number;
  totalGuests: number;
};

type ReservationForTables = Pick<
  TableReservationDTO,
  'id' | 'eventId' | 'guestName' | 'bookingCode' | 'adults' | 'children' | 'courtesy' | 'waitlist' | 'canceledAt'
>;

/**
 * Reservas que podem ser adicionadas a uma mesa: mesma edição, não canceladas,
 * fora da lista de espera, com pessoas > 0 e ainda sem atribuição.
 */
export function listAssignableReservations(
  reservations: readonly ReservationForTables[],
  options: { eventId: string; assignedReservationIds?: ReadonlySet<string>; search?: string },
): AssignableReservationOption[] {
  const term = (options.search ?? '').trim().toLowerCase();
  return reservations
    .filter((reservation) => reservation.eventId === options.eventId)
    .filter((reservation) => UUID_PATTERN.test(reservation.id))
    .filter((reservation) => isReservationAssignable(reservation))
    .filter((reservation) => !options.assignedReservationIds?.has(reservation.id))
    .filter((reservation) => {
      if (!term) return true;
      return (
        reservation.guestName.toLowerCase().includes(term) ||
        reservation.bookingCode.toLowerCase().includes(term)
      );
    })
    .map((reservation) => ({
      id: reservation.id,
      eventId: reservation.eventId,
      guestName: reservation.guestName,
      bookingCode: reservation.bookingCode,
      adults: reservation.adults,
      children: reservation.children,
      courtesy: reservation.courtesy,
      totalGuests: reservationPeople(reservation),
    }))
    .sort((a, b) => a.guestName.localeCompare(b.guestName, 'pt-BR'));
}

export type ReservationTableInfo = {
  tableId: string;
  eventId: string;
  tableNumber: number;
};

export function buildReservationTableLookup(
  maps: readonly TableMapDTO[],
): Record<string, ReservationTableInfo> {
  const lookup: Record<string, ReservationTableInfo> = {};
  for (const map of maps) {
    const tableById = new Map(map.tables.map((table) => [table.id, table]));
    for (const table of map.tables) {
      tableById.set(table.id, table);
    }
    for (const table of map.tables) {
      for (const assignment of table.assignments) {
        const record = tableById.get(assignment.tableId);
        if (!record) continue;
        lookup[assignment.reservationId] = {
          tableId: record.id,
          eventId: record.eventId,
          tableNumber: record.tableNumber,
        };
      }
    }
  }
  return lookup;
}
