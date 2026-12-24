/**
 * DTOs explícitos de Mesas. Não expõem linhas completas de banco nem dados
 * sensíveis da reserva (telefone, notas, valores financeiros).
 */
import type {
  TableArrivalStatus,
  TableOccupancy,
  TableOccupancyStatus,
  TableType,
} from '../../domain/tables.ts';

export type {
  ReservationTableAssignmentReadDTO,
  TableAssignmentReadDTO,
  TableMapReadDTO,
  TableReadDTO,
} from './read-dto.ts';

export type TableOccupancyDTO = TableOccupancy & {
  status: TableOccupancyStatus;
};

export type TableReservationDTO = {
  id: string;
  eventId: string;
  guestName: string;
  bookingCode: string;
  adults: number;
  children: number;
  courtesy: number;
  totalGuests: number;
  waitlist: boolean;
  canceledAt: string | null;
  assignable: boolean;
};

export type TableDTO = {
  id: string;
  eventId: string;
  tableNumber: number;
  tableType: TableType;
  capacity: number;
  positionX: number;
  positionY: number;
  rotation: number;
  active: boolean;
  occupancy: TableOccupancyDTO;
  createdAt: string;
  updatedAt: string;
};

export type TableAssignmentDTO = {
  id: string;
  eventId: string;
  tableId: string;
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
  arrivalStatus: TableArrivalStatus;
  reservation: TableReservationDTO;
};

export type TableMapTableDTO = TableDTO & {
  assignments: TableAssignmentDTO[];
};

export type TableMapDTO = {
  eventId: string;
  tables: TableMapTableDTO[];
  summary: {
    tableCount: number;
    activeTableCount: number;
    totalCapacity: number;
    assignedPeople: number;
    availableSeats: number;
  };
};

export type AssignReservationResultDTO = {
  assignment: TableAssignmentDTO;
  table: TableDTO;
  previousTableId: string | null;
};

export type UnassignReservationResultDTO = {
  reservationId: string;
  eventId: string;
  previousTableId: string;
  removed: boolean;
};

export type CheckInReservationResultDTO = {
  assignment: TableAssignmentDTO;
  alreadyCheckedIn: boolean;
};

export type CheckOutReservationResultDTO = {
  assignment: TableAssignmentDTO;
  alreadyCheckedOut: boolean;
};

export type ReopenCheckoutResultDTO = {
  assignment: TableAssignmentDTO;
  reopened: boolean;
};

export type TableMutationCountDTO = {
  eventId: string;
  updatedCount: number;
};

export type TableBulkCreateResultDTO = {
  eventId: string;
  tables: TableDTO[];
  createdCount: number;
};

export type TableDeleteResultDTO = {
  eventId: string;
  deletedCount: number;
};
