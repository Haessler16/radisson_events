export { EventReadError, isEventReadError, mapUpstreamError } from './errors.ts';
export type { EventReadErrorCode } from './errors.ts';
export {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  decodeCursor,
  encodeCursor,
  filterFingerprint,
  normalizePageSize,
} from './cursor.ts';
export type { CursorPage, CursorPosition, CursorScope } from './cursor.ts';
export type { Principal, PrincipalRole } from './authorization.ts';
export {
  assertCanRead,
  assertCanViewAnalytics,
  assertHasPermission,
  assertValidPrincipal,
  canViewAnalytics,
  canViewSensitiveReservation,
} from './authorization.ts';
export type * from './dto.ts';
export type * from './ports.ts';
export { EventReadService } from './event-read-service.ts';
export { ReservationReadService } from './reservation-read-service.ts';
export { MetricsService, MAX_EDITION_RESERVATIONS } from './metrics-service.ts';
export {
  FORBIDDEN_RESERVATION_LIST_KEYS,
  assertNoForbiddenReservationListFields,
} from './redaction.ts';
export {
  listEventTypesInputSchema,
  listEventEditionsInputSchema,
  getEventEditionInputSchema,
  listReservationsInputSchema,
  getReservationInputSchema,
  getEditionMetricsInputSchema,
  compareEditionsInputSchema,
} from './schemas.ts';
import { EventReadService } from './event-read-service.ts';
import { ReservationReadService } from './reservation-read-service.ts';
import { MetricsService } from './metrics-service.ts';
import { TableReadService } from '../tables/table-read-service.ts';
import type { TablesReadRepository } from '../tables/ports.ts';
import { JsonTablesReadRepository } from '../../store/json-tables-read-repository.ts';
import type { Principal } from './authorization.ts';
import type { EventReadRepository } from './ports.ts';

export type EventApplicationServices = {
  events: EventReadService;
  reservations: ReservationReadService;
  metrics: MetricsService;
  tables: TableReadService;
};

export type EventApplicationServicesOptions = {
  /** Repositório de leitura de Mesas; em produção é o Supabase com token do usuário. */
  tablesRepository?: TablesReadRepository;
};

/** Serviços por Principal/request; nunca guardar em singleton. */
export function createEventApplicationServices(
  repository: EventReadRepository,
  principal: Principal,
  options: EventApplicationServicesOptions = {},
): EventApplicationServices {
  return {
    events: new EventReadService(repository, principal),
    reservations: new ReservationReadService(repository, principal),
    metrics: new MetricsService(repository, principal),
    tables: new TableReadService(options.tablesRepository ?? new JsonTablesReadRepository(), principal),
  };
}
