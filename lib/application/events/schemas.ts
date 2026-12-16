/**
 * Validação estrita dos inputs dos serviços. O SDK MCP valida novamente no
 * schema da ferramenta; esta camada protege chamadas internas e testes.
 */
import { z, type ZodTypeAny } from 'zod';
import { EventReadError } from './errors.ts';

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const ILIKE_METACHARS = /[*(),%\\]/;

const idSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 'Identificador inválido.')
  .refine((value) => !CONTROL_CHARS.test(value), 'Identificador inválido.');

const limitSchema = z.number().int().min(1).max(100).optional();
const cursorSchema = z.string().max(1_024).optional();
const yearSchema = z.number().int().min(2000).max(2100).optional();
const eventStatusSchema = z.enum(['planning', 'open', 'closed', 'archived']).optional();
const searchSchema = z
  .string()
  .trim()
  .max(80)
  .refine((value) => !CONTROL_CHARS.test(value), 'Texto inválido.')
  .refine((value) => !ILIKE_METACHARS.test(value), 'Texto inválido.')
  .optional();

export const listEventTypesInputSchema = z
  .object({ limit: limitSchema, cursor: cursorSchema })
  .strict();

export const listEventEditionsInputSchema = z
  .object({
    eventTypeId: idSchema.optional(),
    status: eventStatusSchema,
    year: yearSchema,
    limit: limitSchema,
    cursor: cursorSchema,
  })
  .strict();

export const getEventEditionInputSchema = z.object({ eventId: idSchema }).strict();

export const listReservationsInputSchema = z
  .object({
    eventId: idSchema.optional(),
    query: searchSchema,
    includeWaitlist: z.boolean().optional(),
    includeCanceled: z.boolean().optional(),
    limit: limitSchema,
    cursor: cursorSchema,
  })
  .strict();

export const getReservationInputSchema = z.object({ reservationId: idSchema }).strict();

export const getEditionMetricsInputSchema = z
  .object({
    eventId: idSchema,
    includeWaitlist: z.boolean().optional(),
  })
  .strict();

export const compareEditionsInputSchema = z
  .object({
    referenceEventId: idSchema,
    comparisonEventId: idSchema,
    includeWaitlist: z.boolean().optional(),
  })
  .strict();

export function parseInput<S extends ZodTypeAny>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    throw new EventReadError('INVALID_INPUT');
  }
  return result.data;
}
