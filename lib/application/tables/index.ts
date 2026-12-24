export {
  TableError,
  isTableError,
  mapTableUpstreamError,
  tableErrorFromCode,
} from './errors.ts';
export type { TableErrorCode } from './errors.ts';
export type * from './dto.ts';
export type * from './read-dto.ts';
export type * from './ports.ts';
export {
  TableService,
  assertCanManageTables,
  assertCanViewTables,
} from './table-service.ts';
export { TableReadService } from './table-read-service.ts';
export {
  assignReservationInputSchema,
  checkInReservationInputSchema,
  checkOutReservationInputSchema,
  createTableInputSchema,
  createTablesBulkInputSchema,
  deleteTablesInputSchema,
  getReservationAssignmentInputSchema,
  getTableMapInputSchema,
  listAssignmentsInputSchema,
  listTableAssignmentsInputSchema,
  listTablesInputSchema,
  parseInput,
  reopenCheckoutInputSchema,
  renumberTablesInputSchema,
  saveLayoutInputSchema,
  setTableActiveInputSchema,
  unassignReservationInputSchema,
  updateTableInputSchema,
} from './schemas.ts';

import { TableService } from './table-service.ts';
import type { Principal } from '../access/principal.ts';
import type { TablesRepository } from './ports.ts';

/** Serviços por Principal/repositório; nunca guardar em singleton. */
export function createTablesService(
  repository: TablesRepository,
  principal: Principal,
): TableService {
  return new TableService(repository, principal);
}
