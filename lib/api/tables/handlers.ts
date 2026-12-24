/**
 * Handlers das rotas `/api/tables/*`.
 *
 * Todos usam `handleTablesRoute` (sessão, CSRF, rate limit, permissão),
 * validam entrada com Zod, delegam ao `TableService` de Ficha 03 e devolvem
 * somente DTOs. Nenhum aceita `userId`/`role` do cliente nem usa service_role.
 */
import { json, readJson, type RouteContext } from '../../api.ts';
import type { TableDTO } from '../../application/tables/dto.ts';
import { TableError } from '../../application/tables/errors.ts';
import {
  assignReservationInputSchema,
  checkInReservationInputSchema,
  checkOutReservationInputSchema,
  createTableInputSchema,
  createTablesBulkInputSchema,
  deleteTablesInputSchema,
  reopenCheckoutInputSchema,
  saveLayoutInputSchema,
  unassignReservationInputSchema,
} from '../../application/tables/schemas.ts';
import type { TableService } from '../../application/tables/index.ts';
import { handleTablesRoute } from './http.ts';
import {
  tablesManageOptions,
  tablesReadOptions,
} from './options.ts';
import {
  getTableMapQuerySchema,
  isFullTableUpdate,
  listTablesQuerySchema,
  parseRouteInput,
  tableDetailQuerySchema,
  tableIdSchema,
  updateTableBodySchema,
} from './schemas.ts';
import { resolveTablesService } from './service.ts';

async function serviceFor(context: RouteContext, request: Request): Promise<TableService> {
  if (!context.identity) throw new TableError('FORBIDDEN');
  return resolveTablesService(request, {
    userId: context.identity.userId,
    role: context.identity.role,
    permissions: context.identity.permissions,
    employeeId: context.actor.employeeId,
    sessionId: context.identity.sessionId,
  });
}

function queryObject(request: Request): Record<string, string | undefined> {
  const url = new URL(request.url);
  const result: Record<string, string | undefined> = {};
  const eventId = url.searchParams.get('eventId');
  if (eventId !== null) result.eventId = eventId;
  const includeInactive = url.searchParams.get('includeInactive');
  if (includeInactive !== null) result.includeInactive = includeInactive;
  return result;
}

export async function listTablesRoute(request: Request): Promise<Response> {
  return handleTablesRoute(
    request,
    tablesReadOptions('tables:list', 300),
    async (context) => {
      const query = parseRouteInput(listTablesQuerySchema, queryObject(request));
      const service = await serviceFor(context, request);
      const tables = await service.listTables({
        eventId: query.eventId,
        includeInactive: query.includeInactive === 'true',
      });
      const active = tables.filter((table) => table.active);
      const summary = {
        activeTableCount: active.length,
        availableTableCount: active.filter((table) => table.occupancy.status === 'available').length,
        partialTableCount: active.filter((table) => table.occupancy.status === 'partial').length,
        fullTableCount: active.filter((table) => table.occupancy.status === 'full').length,
        assignedPeople: active.reduce((total, table) => total + table.occupancy.assignedPeople, 0),
        availableSeats: active.reduce((total, table) => total + table.occupancy.availableSeats, 0),
      };
      return json({ eventId: query.eventId, tables, summary });
    },
  );
}

export async function getTableMapRoute(request: Request): Promise<Response> {
  return handleTablesRoute(
    request,
    tablesReadOptions('tables:map', 300),
    async (context) => {
      const query = parseRouteInput(getTableMapQuerySchema, queryObject(request));
      const service = await serviceFor(context, request);
      const map = await service.getTableMap({ eventId: query.eventId });
      return json(map);
    },
  );
}

export async function getTableDetailRoute(request: Request, id: string): Promise<Response> {
  return handleTablesRoute(
    request,
    tablesReadOptions('tables:detail', 300),
    async (context) => {
      const tableId = parseRouteInput(tableIdSchema, id);
      const query = parseRouteInput(tableDetailQuerySchema, queryObject(request));
      const service = await serviceFor(context, request);
      const map = await service.getTableMap({ eventId: query.eventId });
      const table = map.tables.find((item) => item.id === tableId);
      if (!table) throw new TableError('TABLE_NOT_FOUND');
      return json({ table });
    },
  );
}

export async function createTableRoute(request: Request): Promise<Response> {
  return handleTablesRoute(
    request,
    tablesManageOptions('tables:create', 60),
    async (context) => {
      const payload = await readJson(request, createTableInputSchema);
      const service = await serviceFor(context, request);
      const table: TableDTO = await service.createTable({
        ...payload,
        requestId: context.requestId,
      });
      return json({ table }, { status: 201 });
    },
  );
}

export async function createTablesBulkRoute(request: Request): Promise<Response> {
  return handleTablesRoute(
    request,
    tablesManageOptions('tables:bulk-create', 30),
    async (context) => {
      const payload = await readJson(request, createTablesBulkInputSchema);
      const service = await serviceFor(context, request);
      const tables: TableDTO[] = await service.createTablesBulk({
        ...payload,
        requestId: context.requestId,
      });
      return json(
        {
          eventId: payload.eventId,
          tables,
          createdCount: tables.length,
        },
        { status: 201 },
      );
    },
  );
}

export async function deleteTablesRoute(request: Request): Promise<Response> {
  return handleTablesRoute(
    request,
    tablesManageOptions('tables:delete', 60),
    async (context) => {
      const payload = await readJson(request, deleteTablesInputSchema);
      const service = await serviceFor(context, request);
      const result = await service.deleteTables({
        ...payload,
        requestId: context.requestId,
      });
      return json(result);
    },
  );
}

export async function updateTableRoute(request: Request, id: string): Promise<Response> {
  return handleTablesRoute(
    request,
    tablesManageOptions('tables:update', 120),
    async (context) => {
      const tableId = parseRouteInput(tableIdSchema, id);
      const body = await readJson(request, updateTableBodySchema);
      const service = await serviceFor(context, request);
      if (isFullTableUpdate(body)) {
        const table = await service.updateTable({
          eventId: body.eventId,
          tableId,
          tableNumber: body.tableNumber,
          tableType: body.tableType,
          capacity: body.capacity,
          active: body.active,
          requestId: context.requestId,
        });
        return json({ table });
      }
      const table = await service.setTableActive({
        eventId: body.eventId,
        tableId,
        active: body.active,
        requestId: context.requestId,
      });
      return json({ table });
    },
  );
}

export async function saveTableLayoutRoute(request: Request): Promise<Response> {
  return handleTablesRoute(
    request,
    tablesManageOptions('tables:layout', 120),
    async (context) => {
      const payload = await readJson(request, saveLayoutInputSchema);
      const service = await serviceFor(context, request);
      const result = await service.saveLayout({
        ...payload,
        requestId: context.requestId,
      });
      return json(result);
    },
  );
}

export async function assignReservationRoute(request: Request): Promise<Response> {
  return handleTablesRoute(
    request,
    tablesManageOptions('tables:assign', 120),
    async (context) => {
      const payload = await readJson(request, assignReservationInputSchema);
      const service = await serviceFor(context, request);
      const result = await service.assignReservation({
        ...payload,
        requestId: context.requestId,
      });
      return json(result);
    },
  );
}

export async function unassignReservationRoute(request: Request): Promise<Response> {
  return handleTablesRoute(
    request,
    tablesManageOptions('tables:unassign', 120),
    async (context) => {
      const payload = await readJson(request, unassignReservationInputSchema);
      const service = await serviceFor(context, request);
      const result = await service.unassignReservation({
        ...payload,
        requestId: context.requestId,
      });
      return json(result);
    },
  );
}

export async function checkInReservationRoute(request: Request): Promise<Response> {
  return handleTablesRoute(
    request,
    tablesManageOptions('tables:check-in', 120),
    async (context) => {
      const payload = await readJson(request, checkInReservationInputSchema);
      const service = await serviceFor(context, request);
      const result = await service.checkInReservation({
        ...payload,
        requestId: context.requestId,
      });
      return json(result);
    },
  );
}

export async function checkOutReservationRoute(request: Request): Promise<Response> {
  return handleTablesRoute(
    request,
    tablesManageOptions('tables:check-out', 120),
    async (context) => {
      const payload = await readJson(request, checkOutReservationInputSchema);
      const service = await serviceFor(context, request);
      const result = await service.checkOutReservation({
        ...payload,
        requestId: context.requestId,
      });
      return json(result);
    },
  );
}

export async function reopenCheckoutRoute(request: Request): Promise<Response> {
  return handleTablesRoute(
    request,
    tablesManageOptions('tables:reopen', 60),
    async (context) => {
      const payload = await readJson(request, reopenCheckoutInputSchema);
      const service = await serviceFor(context, request);
      const result = await service.reopenCheckout({
        ...payload,
        requestId: context.requestId,
      });
      return json(result);
    },
  );
}
