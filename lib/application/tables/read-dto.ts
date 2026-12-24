/**
 * DTOs públicos de leitura de Mesas para MCP.
 *
 * Não expõem ids de atribuição, usuários/empregados responsáveis, telefone,
 * notas, dados financeiros, pagamentos, proveniência ou auditoria.
 */
import type {
  TableArrivalStatus,
  TableOccupancyStatus,
  TableType,
} from '../../domain/tables.ts';

export type TableReadDTO = {
  id: string;
  eventId: string;
  tableNumber: number;
  tableType: TableType;
  capacity: number;
  positionX: number;
  positionY: number;
  rotation: number;
  active: boolean;
  occupancy: {
    assignedPeople: number;
    availableSeats: number;
    status: TableOccupancyStatus;
  };
};

export type TableAssignmentReadDTO = {
  reservationId: string;
  tableId: string;
  eventId: string;
  assignedAt: string;
  checkedInAt: string | null;
  checkedOutAt: string | null;
  arrivalStatus: TableArrivalStatus;
  reservation: {
    guestName: string;
    bookingCode: string;
    adults: number;
    children: number;
    courtesy: number;
    totalGuests: number;
  };
};

export type TableMapReadDTO = {
  eventId: string;
  tables: Array<
    TableReadDTO & {
      assignments: TableAssignmentReadDTO[];
    }
  >;
  summary: {
    tableCount: number;
    activeTableCount: number;
    totalCapacity: number;
    assignedPeople: number;
    availableSeats: number;
  };
};

export type ReservationTableAssignmentReadDTO = {
  assignment: TableAssignmentReadDTO;
  table: TableReadDTO;
};
