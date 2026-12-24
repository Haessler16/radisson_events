/**
 * Regras puras de Mesas.
 *
 * Fonte única para ocupação derivada e validação de capacidade. O PostgreSQL
 * repete a mesma regra dentro das RPCs/constraints porque é a fronteira
 * transacional definitiva; nenhuma outra camada deve reimplementá-la.
 */
export type TableType = 'two' | 'four' | 'large';
export type TableOccupancyStatus = 'available' | 'partial' | 'full';
export type TableArrivalStatus = 'not_arrived' | 'in_room' | 'checked_out';

export type EventTableRecord = {
  id: string;
  eventId: string;
  tableNumber: number;
  tableType: TableType;
  capacity: number;
  positionX: number;
  positionY: number;
  rotation: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
};

export type TableAssignmentRecord = {
  id: string;
  eventId: string;
  eventTableId: string;
  reservationId: string;
  assignedAt: string;
  assignedByEmployeeId: string | null;
  assignedByUserId: string | null;
  checkedInAt: string | null;
  checkedInByEmployeeId: string | null;
  checkedInByUserId: string | null;
  checkedOutAt: string | null;
  checkedOutByEmployeeId: string | null;
  checkedOutByUserId: string | null;
};

/** Dados mínimos da reserva necessários para operar Mesas. */
export type TableReservationOccupancy = {
  id: string;
  eventId: string;
  guestName: string;
  bookingCode: string;
  adults: number;
  children: number;
  courtesy: number;
  waitlist: boolean;
  canceledAt: string | null;
};

export type TableOccupancy = {
  capacity: number;
  assignedPeople: number;
  availableSeats: number;
  status: TableOccupancyStatus;
};

export const TABLE_TYPES: readonly TableType[] = ['two', 'four', 'large'];

export const TABLE_CAPACITIES_BY_TYPE: Readonly<Record<TableType, readonly number[]>> =
  Object.freeze({
    two: Object.freeze([2]),
    four: Object.freeze([4]),
    large: Object.freeze([6, 8, 10]),
  });

export const MIN_TABLE_NUMBER = 1;
export const MAX_TABLE_NUMBER = 9999;
export const MAX_TABLE_ROTATION = 359;

export function isTableType(value: unknown): value is TableType {
  return typeof value === 'string' && (TABLE_TYPES as readonly string[]).includes(value);
}

export function isValidCapacityForType(type: TableType, capacity: number): boolean {
  if (!Number.isInteger(capacity)) return false;
  return TABLE_CAPACITIES_BY_TYPE[type]?.includes(capacity) ?? false;
}

/**
 * Estado operacional de chegada derivado da atribuição. É independente do
 * estado de ocupação da mesa (`available/partial/full`).
 */
export function tableArrivalStatus(
  assignment: Pick<TableAssignmentRecord, 'checkedInAt' | 'checkedOutAt'>,
): TableArrivalStatus {
  if (assignment.checkedOutAt !== null && assignment.checkedOutAt !== undefined) {
    return 'checked_out';
  }
  if (assignment.checkedInAt !== null && assignment.checkedInAt !== undefined) {
    return 'in_room';
  }
  return 'not_arrived';
}

/** Adultos + crianças + cortesias. Cortesias ocupam lugares físicos. */
export function reservationPeople(
  reservation: Pick<TableReservationOccupancy, 'adults' | 'children' | 'courtesy'>,
): number {
  return Math.max(0, reservation.adults) + Math.max(0, reservation.children) + Math.max(0, reservation.courtesy);
}

/**
 * Canceladas e lista de espera não entram na ocupação. Pagamentos pendentes
 * NUNCA removem lugares: a ocupação é física, não financeira.
 */
export function reservationCountsForOccupancy(
  reservation: Pick<TableReservationOccupancy, 'canceledAt' | 'waitlist'>,
): boolean {
  return reservation.canceledAt === null && !reservation.waitlist;
}

export function isReservationAssignable(
  reservation: Pick<TableReservationOccupancy, 'canceledAt' | 'waitlist'> &
    Partial<Pick<TableReservationOccupancy, 'adults' | 'children' | 'courtesy'>>,
): boolean {
  if (!reservationCountsForOccupancy(reservation)) return false;
  if (
    reservation.adults !== undefined ||
    reservation.children !== undefined ||
    reservation.courtesy !== undefined
  ) {
    return (
      reservationPeople({
        adults: reservation.adults ?? 0,
        children: reservation.children ?? 0,
        courtesy: reservation.courtesy ?? 0,
      }) > 0
    );
  }
  return true;
}

export function deriveTableOccupancy(capacity: number, assignedPeople: number): TableOccupancy {
  const safeCapacity = Math.max(0, Math.trunc(capacity));
  const safeAssigned = Math.max(0, Math.trunc(assignedPeople));
  const status: TableOccupancyStatus =
    safeAssigned <= 0 ? 'available' : safeAssigned >= safeCapacity ? 'full' : 'partial';
  return {
    capacity: safeCapacity,
    assignedPeople: safeAssigned,
    availableSeats: Math.max(0, safeCapacity - safeAssigned),
    status,
  };
}

export function tableOccupancy(
  table: Pick<EventTableRecord, 'id' | 'capacity'>,
  assignments: readonly {
    eventTableId: string;
    checkedOutAt?: string | null;
    reservation: TableReservationOccupancy;
  }[],
): TableOccupancy {
  const assignedPeople = assignments
    .filter(
      (assignment) =>
        assignment.eventTableId === table.id &&
        (assignment.checkedOutAt === null || assignment.checkedOutAt === undefined) &&
        reservationCountsForOccupancy(assignment.reservation),
    )
    .reduce((total, assignment) => total + reservationPeople(assignment.reservation), 0);
  return deriveTableOccupancy(table.capacity, assignedPeople);
}
