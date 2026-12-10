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

/**
 * Células originais da linha da planilha. Preservadas para auditoria mesmo
 * quando a coluna não é reconhecida ou o valor é normalizado (p. ex. SIM/NÃO).
 */
export type ImportSourceRaw = {
  /** Colunas do cabeçalho detectado (ou vazio quando não houve cabeçalho). */
  headers: string[];
  /** Todas as células da linha, na ordem física da planilha. */
  row: string[];
  /** Colunas não mapeadas, indexadas pelo título ou pela letra da coluna. */
  extra: Record<string, string>;
  /** Texto original de "Com Hospedagem" (ex.: "SIM", "NÃO", vazio). */
  stayRaw: string;
};

export type ImportRowReport = {
  rowNumber: number;
  guestName: string;
  reason: string;
};

export type EventStatus = 'planning' | 'open' | 'closed' | 'archived';

/**
 * Tipo comercial de evento (Natal, Réveillon, Dia das Mães...).
 * A edição concreta continua em `events`; o tipo não carrega preço nem data.
 */
export type EventTypeRecord = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  active: boolean;
  createdAt: string;
};

/**
 * `events` representa uma edição concreta. `eventTypeId`, `editionYear`,
 * `status` e `description` são opcionais apenas para compatibilidade com
 * dados/mocks antigos; os stores e mappers sempre os preenchem.
 * `editionYear` é explícito e nunca derivado de `eventDate`.
 */
export type EventRecord = {
  id: string;
  slug: string;
  name: string;
  eventDate: string;
  adultPriceCents: number;
  childPriceCents: number;
  courtesyFree: boolean;
  createdAt: string;
  eventTypeId?: string | null;
  editionYear?: number | null;
  status?: EventStatus;
  description?: string | null;
  /**
   * Faz parte do período operacional atual. Não é derivado do ano: várias
   * edições (Natal 2026, Réveillon 2026) podem estar no mesmo período.
   */
  isCurrentPeriod?: boolean;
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
  /** Linha original da planilha (proveniência), quando veio de importação. */
  sourceRaw?: ImportSourceRaw | null;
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

export type LegacyFinancialQuality = 'complete' | 'partial' | 'unknown' | 'review';

/**
 * Valores financeiros herdados da planilha, guardados separadamente de
 * `payments`. Não são transações: são o agregado informado pela fonte, com a
 * sua proveniência. Nunca devem ser somados de novo aos pagamentos reais.
 */
export type LegacyFinancialRecord = {
  reservationId: string;
  totalCents: number | null;
  paidCents: number | null;
  dueCents: number | null;
  quality: LegacyFinancialQuality;
  sourceFile: string | null;
  sourceSheet: string | null;
  sourceRow: number | null;
  note: string;
  createdAt: string;
  updatedAt: string;
};

export type EventMetricSnapshotRecord = {
  id: string;
  eventId: string;
  /** Data local (AAAA-MM-DD) do snapshot. */
  snapshotDate: string;
  reservationsCount: number;
  adultsCount: number;
  childrenCount: number;
  courtesyCount: number;
  guestsCount: number;
  soldCents: number;
  receivedCents: number | null;
  pendingCents: number | null;
  financialQuality: LegacyFinancialQuality;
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
  /** Valores informados na planilha histórica. Não são recebimentos. */
  legacyTotalCents: number | null;
  legacyPaidCents: number | null;
  legacyDueCents: number | null;
  legacyQuality: LegacyFinancialQuality | null;
};

export type DataSnapshot = {
  events: EventRecord[];
  eventTypes: EventTypeRecord[];
  legacyFinancials: LegacyFinancialRecord[];
  metricSnapshots: EventMetricSnapshotRecord[];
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
  /** Células originais da planilha, preservadas para auditoria. */
  sourceRaw?: ImportSourceRaw | null;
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
  /**
   * Permissão explícita para importar resultados históricos. O servidor só
   * aceita `true` quando a edição de destino está `archived`.
   */
  isHistoricalImport?: boolean;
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
