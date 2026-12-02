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
  employeeId: string;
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
  actorLabel: string;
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
  employeeId: string | null;
  label: string;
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
};

export type ImportCommitInput = {
  fileName: string;
  eventId: string;
  defaultEmployeeId: string;
  rows: ImportRowPayload[];
  skippedRows: number;
  reviewRows: number;
  errors: string[];
};

export type ImportCommitResult = {
  batchId: string;
  imported: number;
  skipped: number;
  createdEmployees: string[];
  duplicates: { rowNumber: number; guestName: string; reason: string }[];
};
