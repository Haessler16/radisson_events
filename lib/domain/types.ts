export type ReservationStatus =
  | 'Aguardando pagamento'
  | 'Pagamento parcial'
  | 'Pago'
  | 'Cancelado'
  | 'Lista de espera';

export type AdminStatus = 'Aguardando pagamento' | 'Pagamento parcial' | 'Pago';

export type PaymentMethod = 'pix' | 'cartao' | 'dinheiro' | 'transferencia' | 'outro';

export type PaymentOrigin = 'manual' | 'imported';

export type ReservationSource = 'manual' | 'import';

/**
 * Ação calculada para uma linha importada. `unchanged` e `conflict` não são
 * enviados automaticamente ao backend; existem para diferenciar a revisão.
 */
export type ImportRowAction =
  | 'create'
  | 'update'
  | 'unchanged'
  | 'duplicate'
  | 'conflict';

export type ImportRowReport = {
  rowNumber: number;
  guestName: string;
  reason: string;
};

export type EventRecord = {
  id: string;
  slug: string;
  name: string;
  eventDate: string;
  adultPriceCents: number;
  childPriceCents: number;
  courtesyFree: boolean;
  createdAt: string;
};

export type EmployeeRecord = {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
};

export type ReservationRecord = {
  id: string;
  eventId: string;
  employeeId: string | null;
  guestName: string;
  phone: string;
  bookingCode: string;
  stay: boolean;
  adults: number;
  children: number;
  courtesy: number;
  notes: string;
  totalCents: number;
  legacyDueCents: number | null;
  isHistorical: boolean;
  source: ReservationSource;
  sourceFile: string | null;
  sourceSheet: string | null;
  sourceRow: number | null;
  statusOverride: AdminStatus | null;
  statusOverrideReason: string | null;
  waitlist: boolean;
  canceledAt: string | null;
  canceledReason: string | null;
  dataQualityFlags: string[];
  createdByEmployeeId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PaymentRecord = {
  id: string;
  reservationId: string;
  amountCents: number;
  method: PaymentMethod;
  paidAt: string;
  note: string;
  origin: PaymentOrigin;
  createdByEmployeeId: string | null;
  createdAt: string;
};

export type GuestRecord = {
  id: string;
  reservationId: string;
  name: string;
  age: number | null;
  category: 'adult' | 'child' | 'courtesy';
  notes: string;
  createdAt: string;
};

export type InfoBlockRecord = {
  id: string;
  title: string;
  subtitle: string;
  content: string;
  position: number;
  updatedAt: string;
};

export type AuditLogRecord = {
  id: string;
  entityType: string;
  entityId: string;
  action: string;
  actorEmployeeId: string | null;
  /** Identidade autenticada (auth.users.id) que executou a operação. */
  actorUserId: string | null;
  /** Funcionário selecionado para atribuição operacional (validado no servidor). */
  actorLabel: string;
  requestId: string | null;
  beforeState: unknown;
  afterState: unknown;
  metadata: Record<string, unknown>;
  createdAt: string;
};

export type ImportBatchRecord = {
  id: string;
  fileName: string;
  eventId: string;
  totalRows: number;
  importedRows: number;
  skippedRows: number;
  reviewRows: number;
  errors: unknown;
  createdByEmployeeId: string | null;
  idempotencyKey?: string | null;
  /** Resultado completo do lote, usado para replay idempotente. */
  result?: ImportCommitResult | null;
  createdAt: string;
};

export type ReservationView = ReservationRecord & {
  eventName: string;
  eventSlug: string;
  employeeName: string;
  paidCents: number;
  balanceCents: number;
  creditCents: number;
  status: ReservationStatus;
  guestsTotal: number;
  paymentCount: number;
  lastPaymentAt: string | null;
};

export type DataSnapshot = {
  events: EventRecord[];
  employees: EmployeeRecord[];
  reservations: ReservationView[];
  payments: PaymentRecord[];
  infoBlocks: InfoBlockRecord[];
  auditLogs: AuditLogRecord[];
  importBatches: ImportBatchRecord[];
  serverTime: string;
};

export type Actor = {
  /** Identidade autenticada (nunca informada pelo cliente). */
  userId?: string | null;
  /** Funcionário operacional escolhido; validado no servidor. */
  employeeId: string | null;
  label: string;
  requestId?: string;
};

export type ImportRowPayload = {
  rowNumber: number;
  sheetName: string;
  guestName: string;
  phone: string;
  bookingCode: string;
  employeeName: string;
  stay: boolean;
  adults: number;
  children: number;
  courtesy: number;
  totalCents: number;
  paidCents: number | null;
  legacyDueCents: number | null;
  notes: string;
  waitlist: boolean;
  flags: string[];
  /** Calculado na pré-visualização; não é usado como autoridade no backend. */
  action?: ImportRowAction;
};

export type ImportSyncMetadata = {
  /** SHA-256 do arquivo, calculado no servidor. */
  fileHash: string;
  sizeBytes: number;
};

export type ImportCommitInput = {
  fileName: string;
  eventId: string;
  /** Obrigatório na API; opcional em chamadas internas/testes. */
  idempotencyKey?: string;
  rows: ImportRowPayload[];
  skippedRows: number;
  reviewRows: number;
  errors: string[];
  /** Presente apenas na sincronização automática (rastreabilidade do arquivo). */
  sync?: ImportSyncMetadata;
};

export type ImportCommitResult = {
  batchId: string;
  imported: number;
  updated: number;
  unchanged: number;
  skipped: number;
  createdEmployees: string[];
  duplicates: ImportRowReport[];
  conflicts: ImportRowReport[];
  /** true quando a mesma chave de idempotência já havia sido processada. */
  replayed?: boolean;
};
