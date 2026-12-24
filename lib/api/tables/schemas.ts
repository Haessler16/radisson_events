/**
 * Schemas HTTP específicos das rotas de Mesas (query e corpo do PATCH).
 * Os payloads de domínio continuam validados pelos schemas de Ficha 03.
 */
import { z } from 'zod';
import { TableError } from '../../application/tables/errors.ts';
import {
  MAX_TABLE_NUMBER,
  MAX_TABLE_ROTATION,
  MIN_TABLE_NUMBER,
  isValidCapacityForType,
  type TableType,
} from '../../domain/tables.ts';

const uuid = z.string().uuid();
const tableNumber = z.number().int().min(MIN_TABLE_NUMBER).max(MAX_TABLE_NUMBER);
const tableType = z.enum(['two', 'four', 'large']);
const capacity = z
  .number()
  .int()
  .refine((value) => value === 2 || value === 4 || value === 6 || value === 8 || value === 10, {
    message: 'Capacidade deve ser 2, 4, 6, 8 ou 10.',
  });

export const listTablesQuerySchema = z
  .object({
    eventId: uuid,
    includeInactive: z.enum(['true', 'false']).optional(),
  })
  .strict();

export const getTableMapQuerySchema = z.object({ eventId: uuid }).strict();

export const tableDetailQuerySchema = z.object({ eventId: uuid }).strict();

export const tableIdSchema = uuid;

export const updateTableBodySchema = z.union([
  z.object({ eventId: uuid, active: z.boolean() }).strict(),
  z
    .object({
      eventId: uuid,
      tableNumber,
      tableType,
      capacity,
      active: z.boolean(),
    })
    .strict()
    .refine(
      (value) => isValidCapacityForType(value.tableType as TableType, value.capacity),
      { message: 'Capacidade incompatível com o tipo de mesa.', path: ['capacity'] },
    ),
]);

export type UpdateTableBody = z.output<typeof updateTableBodySchema>;

export function parseRouteInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    throw new TableError('INVALID_INPUT');
  }
  return result.data;
}

export function isFullTableUpdate(
  value: UpdateTableBody,
): value is Extract<UpdateTableBody, { tableNumber: number }> {
  return 'tableNumber' in value;
}

export const rotationSchema = z.number().int().min(0).max(MAX_TABLE_ROTATION);
