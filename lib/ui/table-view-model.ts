/**
 * Funções puras da interface de Mesas.
 *
 * Não recalculam ocupação: os estados e lugares vêm dos DTOs do backend
 * (`TableOccupancyDTO`). Aqui ficam apenas filtros, ordenação, distribuição
 * automática, pré-visualização de capacidade e mapeamentos de exibição.
 */
import type {
  TableAssignmentDTO,
  TableDTO,
  TableMapDTO,
  TableMapTableDTO,
  TableOccupancyDTO,
  TableReservationDTO,
} from '../application/tables/dto.ts';
import {
  MAX_TABLE_NUMBER,
  deriveTableOccupancy,
  isReservationAssignable,
  reservationPeople,
  tableArrivalStatus,
  type TableArrivalStatus,
  type TableOccupancyStatus,
  type TableType,
} from '../domain/tables.ts';
import { currentPeriodEvents, eventLabel } from '../domain/event-period.ts';
import type { EventRecord } from '../domain/types.ts';

export type TableViewMode = 'map' | 'list';
export type TableStatusFilter = 'all' | TableOccupancyStatus;
export type TableTypeFilter = 'all' | TableType;
export type TableArrivalFilter = 'all' | TableArrivalStatus;
export type TableSortKey = 'number' | 'occupancy' | 'capacity';
export type TableSortDirection = 'asc' | 'desc';

export const TABLE_STATUS_LABELS: Record<TableOccupancyStatus, string> = {
  available: 'Disponível',
  partial: 'Parcial',
  full: 'Completa',
};

export const TABLE_ARRIVAL_LABELS: Record<TableArrivalStatus, string> = {
  not_arrived: 'Não chegou',
  in_room: 'No salão',
  checked_out: 'Checkout concluído',
};

export const TABLE_ARRIVAL_FILTER_OPTIONS: { value: TableArrivalFilter; label: string }[] = [
  { value: 'all', label: 'Todos' },
  { value: 'not_arrived', label: 'Não chegaram' },
  { value: 'in_room', label: 'No salão' },
  { value: 'checked_out', label: 'Checkout concluído' },
];

export const TABLE_OPERATIONAL_COLUMNS = [
  'Mesa',
  'Nome',
  'Disponíveis',
  'Estado da mesa',
  'Estado de chegada',
  'Ações',
] as const;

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

export const MAX_BULK_CREATE_TABLES = 200;

export type BulkTableRowKey = 'two' | 'four' | 'large6' | 'large8' | 'large10';

export type BulkTableTypeRow = {
  key: BulkTableRowKey;
  tableType: TableType;
  capacity: number;
  label: string;
  hint: string;
};

export const BULK_TABLE_ROWS: readonly BulkTableTypeRow[] = [
  { key: 'two', tableType: 'two', capacity: 2, label: '2 lugares', hint: 'Mesa compacta' },
  { key: 'four', tableType: 'four', capacity: 4, label: '4 lugares', hint: 'Mesa padrão' },
  { key: 'large6', tableType: 'large', capacity: 6, label: 'Grande · 6 lugares', hint: 'Mesa grande' },
  { key: 'large8', tableType: 'large', capacity: 8, label: 'Grande · 8 lugares', hint: 'Mesa grande' },
  { key: 'large10', tableType: 'large', capacity: 10, label: 'Grande · 10 lugares', hint: 'Mesa grande' },
];

export type BulkTableDraft = {
  tableNumber: number;
  tableType: TableType;
  capacity: number;
  positionX: number;
  positionY: number;
  rotation: number;
};

export type BulkTableGroupPreview = {
  key: BulkTableRowKey;
  label: string;
  count: number;
  numbers: number[];
};

export type BulkTablePlan = {
  tables: BulkTableDraft[];
  groups: BulkTableGroupPreview[];
  totalCount: number;
  totalSeats: number;
  error: string;
};

/**
 * Compacta uma lista de números em faixas contíguas reais.
 * Ex.: [1, 3, 4] -> "1, 3–4" (nunca inclui números omitidos no intervalo).
 */
export function formatTableNumberRanges(numbers: readonly number[]): string {
  const sorted = [...new Set(numbers)]
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (sorted.length === 0) return '';
  const parts: string[] = [];
  let runStart = sorted[0];
  let runEnd = sorted[0];
  for (let index = 1; index < sorted.length; index += 1) {
    const value = sorted[index];
    if (value === runEnd + 1) {
      runEnd = value;
      continue;
    }
    parts.push(runStart === runEnd ? String(runStart) : `${runStart}–${runEnd}`);
    runStart = value;
    runEnd = value;
  }
  parts.push(runStart === runEnd ? String(runStart) : `${runStart}–${runEnd}`);
  return parts.join(', ');
}

/** Planeja a criação em lote (números, tipos, lugares e posição inicial). */
export function planBulkTableCreation(input: {
  counts: Record<BulkTableRowKey, number>;
  startNumber: number;
  existingNumbers: readonly number[];
  activeTables: readonly Pick<
    TableMapTableDTO,
    'id' | 'tableNumber' | 'active' | 'rotation'
  >[];
  maxTables?: number;
}): BulkTablePlan {
  const maxTables = input.maxTables ?? MAX_BULK_CREATE_TABLES;
  const normalizedCounts = {} as Record<BulkTableRowKey, number>;
  let totalCount = 0;
  for (const row of BULK_TABLE_ROWS) {
    const raw = Number(input.counts[row.key]);
    const count = Number.isFinite(raw) ? Math.max(0, Math.trunc(raw)) : 0;
    normalizedCounts[row.key] = count;
    totalCount += count;
  }
  const empty = (error: string): BulkTablePlan => ({
    tables: [],
    groups: [],
    totalCount,
    totalSeats: 0,
    error,
  });

  if (totalCount === 0) return empty('');
  if (totalCount > maxTables) {
    return empty(`É possível criar no máximo ${maxTables} mesas por vez.`);
  }
  if (
    !Number.isInteger(input.startNumber) ||
    input.startNumber < 1 ||
    input.startNumber > MAX_TABLE_NUMBER
  ) {
    return empty('Informe um número inicial inteiro entre 1 e 9999.');
  }

  const usedNumbers = new Set(input.existingNumbers);
  const drafts: BulkTableDraft[] = [];
  const groups: BulkTableGroupPreview[] = [];
  let cursor = input.startNumber;

  for (const row of BULK_TABLE_ROWS) {
    const count = normalizedCounts[row.key];
    if (count === 0) continue;
    const numbers: number[] = [];
    for (let index = 0; index < count; index += 1) {
      while (usedNumbers.has(cursor)) cursor += 1;
      if (cursor > MAX_TABLE_NUMBER) {
        return empty('Não há números de mesa disponíveis suficientes até 9999.');
      }
      usedNumbers.add(cursor);
      numbers.push(cursor);
      drafts.push({
        tableNumber: cursor,
        tableType: row.tableType,
        capacity: row.capacity,
        rotation: 0,
        positionX: 0.5,
        positionY: 0.5,
      });
      cursor += 1;
    }
    groups.push({ key: row.key, label: row.label, count, numbers });
  }

  const pseudoTables = [
    ...input.activeTables.map((table) => ({
      id: table.id,
      tableNumber: table.tableNumber,
      active: true,
      rotation: table.rotation,
    })),
    ...drafts.map((draft, index) => ({
      id: `__bulk_${index}__`,
      tableNumber: draft.tableNumber,
      active: true,
      rotation: 0,
    })),
  ];
  const layout = planAutoLayout(pseudoTables);
  const layoutById = new Map(layout.map((item) => [item.tableId, item]));
  const tables: BulkTableDraft[] = drafts.map((draft, index) => {
    const position = layoutById.get(`__bulk_${index}__`);
    return {
      ...draft,
      positionX: position?.positionX ?? 0.5,
      positionY: position?.positionY ?? 0.5,
    };
  });

  return {
    tables,
    groups,
    totalCount,
    totalSeats: drafts.reduce((total, draft) => total + draft.capacity, 0),
    error: '',
  };
}

/** Mesa só pode ser excluída em lote se não possuir reservas atribuídas. */
export function isTableDeletable(
  table: Pick<TableMapTableDTO, 'assignments' | 'occupancy'>,
): boolean {
  return table.assignments.length === 0 && table.occupancy.assignedPeople === 0;
}

/** Mantém apenas IDs ainda elegíveis após atualizar as mesas. */
export function pruneTableSelection(
  selectedIds: Iterable<string>,
  tables: readonly TableMapTableDTO[],
): Set<string> {
  const eligible = new Set(
    tables.filter((table) => isTableDeletable(table)).map((table) => table.id),
  );
  const next = new Set<string>();
  for (const id of selectedIds) {
    if (eligible.has(id)) next.add(id);
  }
  return next;
}

export const BULK_DELETE_CONFLICT_MESSAGE =
  'Uma ou mais mesas receberam reservas enquanto o diálogo estava aberto. Nenhuma mesa foi excluída; a seleção foi atualizada.';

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

/**
 * Normaliza texto de busca: remove acentos, ignora maiúsculas/minúsculas,
 * espaços nas pontas e espaços repetidos. Assim "  JOÃO   SILVA " encontra
 * "Joao Silva" e buscas parciais funcionam de forma previsível.
 */
export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function filterTables<T extends TableMapTableDTO>(
  tables: readonly T[],
  filters: TableFilterInput,
): T[] {
  const term = normalizeSearchText(filters.search);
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
        normalizeSearchText(assignment.reservation.guestName).includes(term) ||
        normalizeSearchText(assignment.reservation.bookingCode).includes(term),
    );
  });
}

export type TableListRow = {
  key: string;
  table: TableMapTableDTO;
  assignment: TableAssignmentDTO | null;
  arrivalStatus: TableArrivalStatus | null;
  guestName: string | null;
  bookingCode: string | null;
};

/**
 * Linhas operacionais da lista: uma por reserva atribuída; mesa sem reservas
 * aparece uma vez com `Sem reserva` e sem estado de chegada/check-in.
 */
export function buildTableListRows(
  tables: readonly TableMapTableDTO[],
): TableListRow[] {
  const rows: TableListRow[] = [];
  for (const table of tables) {
    if (table.assignments.length === 0) {
      rows.push({
        key: `${table.id}:empty`,
        table,
        assignment: null,
        arrivalStatus: null,
        guestName: null,
        bookingCode: null,
      });
      continue;
    }
    const assignments = [...table.assignments].sort(
      (a, b) => a.assignedAt.localeCompare(b.assignedAt) || a.id.localeCompare(b.id),
    );
    for (const assignment of assignments) {
      rows.push({
        key: `${table.id}:${assignment.id}`,
        table,
        assignment,
        arrivalStatus: assignment.arrivalStatus ?? tableArrivalStatus(assignment),
        guestName: assignment.reservation.guestName,
        bookingCode: assignment.reservation.bookingCode,
      });
    }
  }
  return rows;
}

export function filterTableListRows(
  rows: readonly TableListRow[],
  filters: { arrival: TableArrivalFilter; search: string },
): TableListRow[] {
  const term = normalizeSearchText(filters.search);
  return rows.filter((row) => {
    if (filters.arrival !== 'all') {
      if (row.assignment === null || row.arrivalStatus !== filters.arrival) return false;
    }
    if (!term) return true;
    if (String(row.table.tableNumber).includes(term)) return true;
    if (normalizeSearchText(row.guestName ?? '').includes(term)) return true;
    return normalizeSearchText(row.bookingCode ?? '').includes(term);
  });
}

export type TableArrivalCounts = Record<TableArrivalFilter, number>;

export function countTableListRowsByArrival(
  rows: readonly TableListRow[],
): TableArrivalCounts {
  const counts: TableArrivalCounts = {
    all: rows.length,
    not_arrived: 0,
    in_room: 0,
    checked_out: 0,
  };
  for (const row of rows) {
    if (row.arrivalStatus) counts[row.arrivalStatus] += 1;
  }
  return counts;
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
