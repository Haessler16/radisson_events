/**
 * Validação estrita dos inputs de Mesas. UUIDs, faixas de posição/rotação e
 * coerência tipo/capacidade são verificados antes de chamar o repositório.
 */
import { z } from 'zod';
import {
  MAX_TABLE_NUMBER,
  MAX_TABLE_ROTATION,
  MIN_TABLE_NUMBER,
  isValidCapacityForType,
} from '../../domain/tables.ts';
import { TableError } from './errors.ts';

const uuidSchema = z.string().uuid();
const tableNumberSchema = z.number().int().min(MIN_TABLE_NUMBER).max(MAX_TABLE_NUMBER);
const tableTypeSchema = z.enum(['two', 'four', 'large']);
const capacitySchema = z
  .number()
  .int()
  .refine((value) => value === 2 || value === 4 || value === 6 || value === 8 || value === 10, {
    message: 'Capacidade deve ser 2, 4, 6, 8 ou 10.',
  });
const positionSchema = z.number().finite().min(0).max(1);
const rotationSchema = z.number().int().min(0).max(MAX_TABLE_ROTATION);
const requestIdSchema = z.string().uuid().optional();

function capacityMatchesType(value: { tableType?: unknown; capacity?: unknown }): boolean {
  if (typeof value.tableType !== 'string' || typeof value.capacity !== 'number') return true;
  if (!['two', 'four', 'large'].includes(value.tableType)) return true;
  return isValidCapacityForType(value.tableType as 'two' | 'four' | 'large', value.capacity);
}

const capacityRefine = {
  message: 'Capacidade incompatível com o tipo de mesa.',
  path: ['capacity'],
};

export const listTablesInputSchema = z
  .object({
    eventId: uuidSchema,
    includeInactive: z.boolean().optional(),
  })
  .strict();

export const getTableMapInputSchema = z.object({ eventId: uuidSchema }).strict();

export const listAssignmentsInputSchema = z
  .object({
    eventId: uuidSchema,
    tableId: uuidSchema.optional(),
    checkedIn: z.boolean().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  })
  .strict();

export const getReservationAssignmentInputSchema = z
  .object({ reservationId: uuidSchema })
  .strict();

/** Entrada da ferramenta MCP `list_table_assignments` (limite 1..100). */
export const listTableAssignmentsInputSchema = z
  .object({
    eventId: uuidSchema,
    tableId: uuidSchema.optional(),
    checkedIn: z.boolean().optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();

export const createTableInputSchema = z
  .object({
    eventId: uuidSchema,
    tableNumber: tableNumberSchema,
    tableType: tableTypeSchema,
    capacity: capacitySchema,
    positionX: positionSchema.optional().default(0.5),
    positionY: positionSchema.optional().default(0.5),
    rotation: rotationSchema.optional().default(0),
    requestId: requestIdSchema,
  })
  .strict()
  .refine(capacityMatchesType, capacityRefine);

export const MAX_BULK_CREATE_TABLES = 200;

const createTableItemSchema = z
  .object({
    tableNumber: tableNumberSchema,
    tableType: tableTypeSchema,
    capacity: capacitySchema,
    positionX: positionSchema.optional().default(0.5),
    positionY: positionSchema.optional().default(0.5),
    rotation: rotationSchema.optional().default(0),
  })
  .strict()
  .refine(capacityMatchesType, capacityRefine);

export const createTablesBulkInputSchema = z
  .object({
    eventId: uuidSchema,
    tables: z
      .array(createTableItemSchema)
      .min(1)
      .max(MAX_BULK_CREATE_TABLES),
    requestId: requestIdSchema,
  })
  .strict()
  .refine(
    (value) => new Set(value.tables.map((item) => item.tableNumber)).size === value.tables.length,
    {
      message: 'Os números de mesa não podem se repetir.',
      path: ['tables'],
    },
  );

export const deleteTablesInputSchema = z
  .object({
    eventId: uuidSchema,
    tableIds: z.array(uuidSchema).min(1).max(500),
    requestId: requestIdSchema,
  })
  .strict()
  .refine((value) => new Set(value.tableIds).size === value.tableIds.length, {
    message: 'Cada mesa pode aparecer apenas uma vez na exclusão.',
    path: ['tableIds'],
  });

export const updateTableInputSchema = z
  .object({
    eventId: uuidSchema,
    tableId: uuidSchema,
    tableNumber: tableNumberSchema,
    tableType: tableTypeSchema,
    capacity: capacitySchema,
    active: z.boolean(),
    requestId: requestIdSchema,
  })
  .strict()
  .refine(capacityMatchesType, capacityRefine);

export const setTableActiveInputSchema = z
  .object({
    eventId: uuidSchema,
    tableId: uuidSchema,
    active: z.boolean(),
    requestId: requestIdSchema,
  })
  .strict();

export const renumberTablesInputSchema = z
  .object({
    eventId: uuidSchema,
    items: z
      .array(
        z
          .object({
            tableId: uuidSchema,
            tableNumber: tableNumberSchema,
          })
          .strict(),
      )
      .min(1)
      .max(500),
    requestId: requestIdSchema,
  })
  .strict()
  .refine((value) => new Set(value.items.map((item) => item.tableId)).size === value.items.length, {
    message: 'Cada mesa pode aparecer apenas uma vez na renumeração.',
    path: ['items'],
  })
  .refine(
    (value) => new Set(value.items.map((item) => item.tableNumber)).size === value.items.length,
    {
      message: 'Os números de mesa não podem se repetir.',
      path: ['items'],
    },
  );

export const saveLayoutInputSchema = z
  .object({
    eventId: uuidSchema,
    items: z
      .array(
        z
          .object({
            tableId: uuidSchema,
            positionX: positionSchema,
            positionY: positionSchema,
            rotation: rotationSchema,
          })
          .strict(),
      )
      .min(1)
      .max(500),
    requestId: requestIdSchema,
  })
  .strict()
  .refine((value) => new Set(value.items.map((item) => item.tableId)).size === value.items.length, {
    message: 'Cada mesa pode aparecer apenas uma vez no layout.',
    path: ['items'],
  });

export const assignReservationInputSchema = z
  .object({
    reservationId: uuidSchema,
    tableId: uuidSchema,
    requestId: requestIdSchema,
  })
  .strict();

export const unassignReservationInputSchema = z
  .object({
    reservationId: uuidSchema,
    eventId: uuidSchema,
    requestId: requestIdSchema,
  })
  .strict();

export const checkInReservationInputSchema = z
  .object({
    reservationId: uuidSchema,
    eventId: uuidSchema,
    requestId: requestIdSchema,
  })
  .strict();

export const checkOutReservationInputSchema = checkInReservationInputSchema;

export const reopenCheckoutInputSchema = z
  .object({
    reservationId: uuidSchema,
    eventId: uuidSchema,
    reason: z.string().trim().min(5).max(500),
    requestId: requestIdSchema,
  })
  .strict();

export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    throw new TableError('INVALID_INPUT');
  }
  return result.data;
}
