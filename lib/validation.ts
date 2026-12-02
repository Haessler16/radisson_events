import { z } from 'zod';

const count = z.number().int().min(0).max(200);
const optionalText = (max: number) => z.string().trim().max(max).optional().default('');
const nullableText = (max: number) => z.string().trim().max(max).nullable().optional().default(null);
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar no formato AAAA-MM-DD');

const adminStatus = z.enum(['Aguardando pagamento', 'Pagamento parcial', 'Pago']);

export const paymentMethodSchema = z.enum([
  'pix',
  'cartao',
  'dinheiro',
  'transferencia',
  'outro',
]);

const guestCounts = {
  adults: count,
  children: count,
  courtesy: count,
};

const atLeastOneGuest = <T extends z.ZodRawShape>(schema: z.ZodObject<T>) =>
  schema.refine(
    (value) => {
      const data = value as unknown as { adults: number; children: number; courtesy: number };
      return data.adults + data.children + data.courtesy >= 1;
    },
    { message: 'Informe ao menos um convidado (adulto, criança ou cortesia).', path: ['adults'] },
  );

export const createReservationSchema = atLeastOneGuest(
  z.object({
    eventId: z.string().uuid(),
    employeeId: z.string().uuid(),
    guestName: z.string().trim().min(2, 'Informe o nome do responsável.').max(160),
    phone: optionalText(40),
    bookingCode: optionalText(60),
    stay: z.boolean().default(false),
    ...guestCounts,
    notes: optionalText(2000),
    initialPaymentCents: z.number().int().min(0).max(100_000_000).default(0),
    paymentMethod: paymentMethodSchema.default('pix'),
    paidAt: isoDate,
    statusOverride: adminStatus.nullable().optional().default(null),
    statusOverrideReason: nullableText(500),
  }),
);

export const updateReservationSchema = atLeastOneGuest(
  z.object({
    eventId: z.string().uuid(),
    employeeId: z.string().uuid(),
    guestName: z.string().trim().min(2, 'Informe o nome do responsável.').max(160),
    phone: optionalText(40),
    bookingCode: optionalText(60),
    stay: z.boolean().default(false),
    ...guestCounts,
    notes: optionalText(2000),
    statusOverride: adminStatus.nullable().optional().default(null),
    statusOverrideReason: nullableText(500),
    recalculateHistorical: z.boolean().default(false),
  }),
);

export const reservationStateSchema = z.object({
  waitlist: z.boolean().optional(),
  canceled: z.boolean().optional(),
  canceledReason: nullableText(500),
  statusOverride: adminStatus.nullable().optional(),
  statusOverrideReason: nullableText(500),
  reason: z.string().trim().min(5, 'Informe um motivo com pelo menos 5 caracteres.').max(500),
});

export const paymentSchema = z.object({
  amountCents: z.number().int().positive().max(100_000_000),
  method: paymentMethodSchema.default('pix'),
  paidAt: isoDate,
  note: optionalText(500),
});

export const employeeCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
});

export const employeeUpdateSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  active: z.boolean().optional(),
});

export const infoBlocksSchema = z.object({
  blocks: z
    .array(
      z.object({
        id: z.string().uuid().optional(),
        title: z.string().trim().min(1).max(120),
        subtitle: z.string().trim().max(160).default(''),
        content: z.string().trim().min(1, 'O conteúdo não pode ficar vazio.').max(20_000),
        position: z.number().int().min(1).max(100),
      }),
    )
    .max(60),
});

export const importRowSchema = z
  .object({
    rowNumber: z.number().int().positive(),
    sheetName: z.string().max(120),
    guestName: z.string().trim().min(2).max(160),
    phone: z.string().max(60).default(''),
    bookingCode: z.string().max(80).default(''),
    employeeName: z.string().max(120).default(''),
    stay: z.boolean().default(false),
    adults: count,
    children: count,
    courtesy: count,
    totalCents: z.number().int().min(0).max(100_000_000),
    paidCents: z.number().int().min(0).max(100_000_000).nullable(),
    legacyDueCents: z.number().int().min(0).max(100_000_000).nullable(),
    notes: z.string().max(2000).default(''),
    waitlist: z.boolean().default(false),
    flags: z.array(z.string().max(80)).max(30).default([]),
  })
  .refine((row) => row.adults + row.children + row.courtesy >= 1, {
    message: 'Linha sem convidados não pode ser importada.',
    path: ['adults'],
  });

export const importCommitSchema = z.object({
  fileName: z.string().trim().min(1).max(240),
  eventId: z.string().uuid(),
  defaultEmployeeId: z.string().uuid(),
  rows: z.array(importRowSchema).min(1, 'Selecione ao menos uma linha para importar.').max(2000),
  skippedRows: z.number().int().min(0).max(100_000).default(0),
  reviewRows: z.number().int().min(0).max(100_000).default(0),
  errors: z.array(z.string().max(500)).max(500).default([]),
});

export const pinSchema = z.object({
  pin: z.string().min(1).max(120),
});

export type CreateReservationPayload = z.infer<typeof createReservationSchema>;
export type UpdateReservationPayload = z.infer<typeof updateReservationSchema>;
export type ReservationStatePayload = z.infer<typeof reservationStateSchema>;
export type PaymentPayload = z.infer<typeof paymentSchema>;
export type ImportCommitPayload = z.infer<typeof importCommitSchema>;
