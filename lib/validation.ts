import { z } from 'zod';
import {
  ALL_PERMISSIONS,
  APP_ROLES,
  MANAGED_ROLES,
  isPermission,
  type AppRole,
} from './security/permissions.ts';

/**
 * Todos os schemas são `strict()`: campos desconhecidos são rejeitados (nada de
 * mass assignment). Textos rejeitam caracteres de controle e têm limite de
 * tamanho; números têm faixa explícita.
 */
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const safeString = (max: number, min = 0) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((value) => !CONTROL_CHARS.test(value), 'Texto contém caracteres inválidos.');

const count = z.number().int().min(0).max(200);
const optionalText = (max: number) => safeString(max).optional().default('');
const nullableText = (max: number) => safeString(max).nullable().optional().default(null);
/** Em atualizações, campo omitido não pode virar `null` e apagar o valor atual. */
const optionalNullableText = (max: number) => safeString(max).nullable().optional();

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar no formato AAAA-MM-DD')
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'Data inválida.');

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
  z
    .object({
      eventId: z.string().uuid(),
      employeeId: z.string().uuid(),
      guestName: safeString(160, 2),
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
    })
    .strict(),
);

export const updateReservationSchema = atLeastOneGuest(
  z
    .object({
      eventId: z.string().uuid(),
      employeeId: z.string().uuid(),
      guestName: safeString(160, 2),
      phone: optionalText(40),
      bookingCode: optionalText(60),
      stay: z.boolean().default(false),
      ...guestCounts,
      notes: optionalText(2000),
      statusOverride: adminStatus.nullable().optional().default(null),
      statusOverrideReason: nullableText(500),
      recalculateHistorical: z.boolean().default(false),
    })
    .strict(),
);

export const reservationStateSchema = z
  .object({
    waitlist: z.boolean().optional(),
    canceled: z.boolean().optional(),
    canceledReason: nullableText(500),
    statusOverride: adminStatus.nullable().optional(),
    statusOverrideReason: nullableText(500),
    reason: safeString(500, 5),
  })
  .strict();

export const paymentSchema = z
  .object({
    amountCents: z.number().int().positive().max(100_000_000),
    method: paymentMethodSchema.default('pix'),
    paidAt: isoDate,
    note: optionalText(500),
  })
  .strict();

export const currentPeriodSchema = z
  .object({
    /** Lista completa: substitui a seleção anterior. Várias edições são válidas. */
    eventIds: z.array(z.string().uuid()).min(1).max(50),
  })
  .strict();

const eventStatus = z.enum(['planning', 'open', 'closed', 'archived']);

/** Data opcional: string vazia é normalizada para `null`, nunca para "hoje". */
const optionalEventDate = z.preprocess(
  (value) => (value === '' || value === undefined ? null : value),
  isoDate.nullable(),
);

export const eventTypeCreateSchema = z
  .object({
    name: safeString(120, 2),
    description: nullableText(2000),
  })
  .strict();

export const eventTypeUpdateSchema = z
  .object({
    name: safeString(120, 2).optional(),
    description: optionalNullableText(2000),
    active: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.name !== undefined ||
      value.description !== undefined ||
      value.active !== undefined,
    'Informe ao menos um campo para atualizar.',
  );

export const eventEditionCreateSchema = z
  .object({
    eventTypeId: z.string().uuid(),
    editionYear: z.number().int().min(1900).max(2200),
    /** Nome visível sem o ano; a interface exibe "Nome 2027". */
    name: safeString(160, 2),
    eventDate: optionalEventDate,
    description: nullableText(2000),
    adultPriceCents: z.number().int().min(0).max(100_000_000),
    childPriceCents: z.number().int().min(0).max(100_000_000),
    status: eventStatus.default('planning'),
    /** Decisão explícita; nunca automática. */
    includeInCurrentPeriod: z.boolean().default(false),
  })
  .strict();

export const eventEditionUpdateSchema = z
  .object({
    eventTypeId: z.string().uuid().optional(),
    editionYear: z.number().int().min(1900).max(2200).optional(),
    name: safeString(160, 2).optional(),
    eventDate: optionalEventDate.optional(),
    description: optionalNullableText(2000),
    adultPriceCents: z.number().int().min(0).max(100_000_000).optional(),
    childPriceCents: z.number().int().min(0).max(100_000_000).optional(),
    status: eventStatus.optional(),
  })
  .strict()
  .refine(
    (value) => Object.values(value).some((item) => item !== undefined),
    'Informe ao menos um campo para atualizar.',
  );

export const employeeCreateSchema = z
  .object({
    name: safeString(120, 2),
  })
  .strict();

export const employeeUpdateSchema = z
  .object({
    name: safeString(120, 2).optional(),
    active: z.boolean().optional(),
  })
  .strict();

export const infoBlocksSchema = z
  .object({
    blocks: z
      .array(
        z
          .object({
            id: z.string().uuid().optional(),
            title: safeString(120, 1),
            subtitle: safeString(160).default(''),
            content: safeString(20_000, 1),
            position: z.number().int().min(1).max(100),
          })
          .strict(),
      )
      .max(60),
  })
  .strict();

const sourceRawSchema = z
  .object({
    headers: z.array(safeString(200)).max(64).default([]),
    row: z.array(safeString(300)).max(64).default([]),
    extra: z
      .record(z.string(), safeString(300))
      .default({})
      .refine((value) => Object.keys(value).length <= 64, 'Colunas extras demais.'),
    stayRaw: safeString(40).default(''),
  })
  .strict();

export const importRowSchema = z
  .object({
    rowNumber: z.number().int().positive().max(100_000),
    sheetName: safeString(120),
    // Nome pode faltar na planilha (linha pendente de identificação). Nesse
    // caso a linha precisa vir marcada com a flag `nome_ausente`.
    guestName: safeString(160).default(''),
    phone: safeString(60).default(''),
    bookingCode: safeString(80).default(''),
    employeeName: safeString(120).default(''),
    stay: z.boolean().default(false),
    adults: count,
    children: count,
    courtesy: count,
    totalCents: z.number().int().min(0).max(100_000_000),
    paidCents: z.number().int().min(0).max(100_000_000).nullable(),
    legacyDueCents: z.number().int().min(0).max(100_000_000).nullable(),
    notes: safeString(2000).default(''),
    waitlist: z.boolean().default(false),
    flags: z.array(safeString(80)).max(30).default([]),
    sourceRaw: sourceRawSchema.nullable().optional().default(null),
  })
  .strict()
  .refine((row) => row.adults + row.children + row.courtesy >= 1, {
    message: 'Linha sem convidados não pode ser importada.',
    path: ['adults'],
  })
  .refine((row) => row.guestName.length > 0 || row.flags.includes('nome_ausente'), {
    message: 'Linha sem nome exige a marcação nome_ausente.',
    path: ['guestName'],
  });

export const IMPORT_MAX_ROWS = 2000;

export const importCommitSchema = z
  .object({
    fileName: safeString(240, 1).refine(
      (value) => !/[\\/:*?"<>|]/.test(value),
      'Nome de arquivo inválido.',
    ),
    eventId: z.string().uuid(),
    /** Permissão explícita para importar em edição arquivada. */
    isHistoricalImport: z.boolean().default(false),
    /** Impede que o mesmo lote seja importado duas vezes por duplo clique/retry. */
    idempotencyKey: z.string().uuid(),
    rows: z
      .array(importRowSchema)
      .min(1, 'Selecione ao menos uma linha para importar.')
      .max(IMPORT_MAX_ROWS),
    skippedRows: z.number().int().min(0).max(100_000).default(0),
    reviewRows: z.number().int().min(0).max(100_000).default(0),
    errors: z.array(safeString(500)).max(200).default([]),
  })
  .strict();

export const pinSchema = z
  .object({
    pin: safeString(120, 1),
  })
  .strict();

/**
 * Papéis centralizados (Ficha 02). Não há rota HTTP de administração de
 * usuários nesta ficha; o schema valida payloads de RPC/back-office e é
 * reutilizado por testes e futuras integrações.
 */
export const appRoleSchema = z.enum(APP_ROLES as unknown as [AppRole, ...AppRole[]]);

/** Papéis administráveis pela tela de usuários (owner é fixo e nunca atribuível). */
export const managedRoleSchema = z.enum(
  MANAGED_ROLES as unknown as [typeof MANAGED_ROLES[number], ...typeof MANAGED_ROLES[number][]],
);

const emailSchema = safeString(254, 3)
  .transform((value) => value.toLowerCase())
  .refine(
    (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
    'E-mail inválido.',
  );

const passwordSchema = safeString(200, 8).refine(
  (value) => value.length >= 8,
  'A senha deve ter ao menos 8 caracteres.',
);

export const userCreateSchema = z
  .object({
    email: emailSchema,
    temporaryPassword: passwordSchema,
    role: managedRoleSchema,
  })
  .strict();

export const userRoleUpdateSchema = z
  .object({
    role: managedRoleSchema,
  })
  .strict();

export const userActiveUpdateSchema = z
  .object({
    active: z.boolean(),
  })
  .strict();

export const userPasswordChangeSchema = z
  .object({
    currentPassword: safeString(200, 1),
    newPassword: passwordSchema,
  })
  .strict()
  .refine((value) => value.currentPassword !== value.newPassword, {
    message: 'A nova senha deve ser diferente da atual.',
    path: ['newPassword'],
  });

export const rolePermissionsSchema = z
  .object({
    role: managedRoleSchema,
    permissions: z
      .record(z.string(), z.boolean())
      .refine(
        (value) =>
          Object.keys(value).length === ALL_PERMISSIONS.length &&
          Object.keys(value).every((key) => isPermission(key)),
        'A matriz deve conter exatamente as permissões do catálogo.',
      ),
  })
  .strict();

export const adminSetUserRoleSchema = z
  .object({
    userId: z.string().uuid(),
    role: appRoleSchema,
    requestId: safeString(120).nullable().optional().default(null),
  })
  .strict();

export type CreateReservationPayload = z.infer<typeof createReservationSchema>;
export type UpdateReservationPayload = z.infer<typeof updateReservationSchema>;
export type ReservationStatePayload = z.infer<typeof reservationStateSchema>;
export type PaymentPayload = z.infer<typeof paymentSchema>;
export type ImportCommitPayload = z.infer<typeof importCommitSchema>;
export type EventTypeCreatePayload = z.infer<typeof eventTypeCreateSchema>;
export type EventTypeUpdatePayload = z.infer<typeof eventTypeUpdateSchema>;
export type EventEditionCreatePayload = z.infer<typeof eventEditionCreateSchema>;
export type EventEditionUpdatePayload = z.infer<typeof eventEditionUpdateSchema>;
export type AppRolePayload = z.infer<typeof appRoleSchema>;
export type AdminSetUserRolePayload = z.infer<typeof adminSetUserRoleSchema>;
export type UserCreatePayload = z.infer<typeof userCreateSchema>;
export type UserRoleUpdatePayload = z.infer<typeof userRoleUpdateSchema>;
export type UserActiveUpdatePayload = z.infer<typeof userActiveUpdateSchema>;
export type UserPasswordChangePayload = z.infer<typeof userPasswordChangeSchema>;
export type RolePermissionsPayload = z.infer<typeof rolePermissionsSchema>;
