/**
 * Pipeline HTTP de Mesas sobre `handleRoute`.
 *
 * Converte erros de domínio (`TableError`) em respostas seguras com status,
 * código e mensagem pública, sem vazar detalhes do banco.
 */
import { handleRoute, json, type RouteContext, type RouteOptions } from '../../api.ts';
import { isTableError, type TableErrorCode } from '../../application/tables/errors.ts';

const STATUS_BY_CODE: Record<TableErrorCode, number> = {
  FORBIDDEN: 403,
  INVALID_INPUT: 400,
  TABLE_NOT_FOUND: 404,
  RESERVATION_NOT_FOUND: 404,
  EVENT_NOT_FOUND: 404,
  RESERVATION_NOT_ASSIGNED: 404,
  TABLE_CAPACITY_EXCEEDED: 409,
  TABLE_INACTIVE: 409,
  RESERVATION_NOT_ASSIGNABLE: 409,
  EVENT_MISMATCH: 409,
  TABLE_ASSIGNMENT_CONFLICT: 409,
  TABLE_NUMBER_CONFLICT: 409,
  TABLE_CAPACITY_BELOW_OCCUPANCY: 409,
  TABLE_HAS_ASSIGNMENTS: 409,
  CHECKOUT_REQUIRES_CHECK_IN: 409,
  RESERVATION_ALREADY_CHECKED_OUT: 409,
  RESERVATION_NOT_CHECKED_OUT: 409,
  UPSTREAM_UNAVAILABLE: 503,
};

export function tableErrorStatus(code: TableErrorCode): number {
  return STATUS_BY_CODE[code] ?? 500;
}

export async function handleTablesRoute(
  request: Request,
  options: RouteOptions,
  handler: (context: RouteContext) => Promise<Response>,
): Promise<Response> {
  return handleRoute(request, options, async (context) => {
    try {
      return await handler(context);
    } catch (error) {
      if (isTableError(error)) {
        return json(
          {
            error: error.safeMessage,
            code: error.code,
            requestId: context.requestId,
          },
          { status: tableErrorStatus(error.code) },
        );
      }
      throw error;
    }
  });
}
