import type {
  AuditLogRecord,
  EmployeeRecord,
  EventMetricSnapshotRecord,
  EventRecord,
  EventTypeRecord,
  ImportBatchRecord,
  ImportSourceRaw,
  InfoBlockRecord,
  LegacyFinancialRecord,
  PaymentRecord,
  ReservationRecord,
} from '../domain/types.ts';

type Row = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === 'string' ? value : value == null ? '' : String(value));
const num = (value: unknown): number => (typeof value === 'number' ? value : Number(value) || 0);
const bool = (value: unknown): boolean => value === true || value === 'true';
const nullableStr = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;
const nullableNum = (value: unknown): number | null =>
  value === null || value === undefined || value === '' ? null : Number(value);

/** Reconstrói a linha original da planilha a partir do JSONB gravado. */
export function toSourceRaw(value: unknown): ImportSourceRaw | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const strings = (input: unknown): string[] =>
    Array.isArray(input) ? input.map((item) => String(item ?? '')) : [];
  const extra: Record<string, string> = {};
  if (raw.extra && typeof raw.extra === 'object' && !Array.isArray(raw.extra)) {
    for (const [key, item] of Object.entries(raw.extra as Record<string, unknown>)) {
      extra[String(key)] = String(item ?? '');
    }
  }
  return {
    headers: strings(raw.headers),
    row: strings(raw.row),
    extra,
    stayRaw: typeof raw.stayRaw === 'string' ? raw.stayRaw : '',
  };
}

export function toEvent(row: Row): EventRecord {
  return {
    id: str(row.id),
    slug: str(row.slug),
    name: str(row.name),
    eventDate: str(row.event_date),
    adultPriceCents: num(row.adult_price_cents),
    childPriceCents: num(row.child_price_cents),
    courtesyFree: bool(row.courtesy_free),
    createdAt: str(row.created_at),
    eventTypeId: nullableStr(row.event_type_id),
    editionYear: nullableNum(row.edition_year),
    status: (nullableStr(row.status) as EventRecord['status']) ?? 'open',
    description: nullableStr(row.description),
    isCurrentPeriod: bool(row.is_current_period),
  };
}

export function toEventType(row: Row): EventTypeRecord {
  return {
    id: str(row.id),
    slug: str(row.slug),
    name: str(row.name),
    description: nullableStr(row.description),
    active: bool(row.active),
    createdAt: str(row.created_at),
  };
}

export function toLegacyFinancial(row: Row): LegacyFinancialRecord {
  return {
    reservationId: str(row.reservation_id),
    totalCents: nullableNum(row.total_cents),
    paidCents: nullableNum(row.paid_cents),
    dueCents: nullableNum(row.due_cents),
    quality: (nullableStr(row.financial_status) as LegacyFinancialRecord['quality']) ?? 'unknown',
    sourceFile: nullableStr(row.source_file),
    sourceSheet: nullableStr(row.source_sheet),
    sourceRow: nullableNum(row.source_row),
    note: str(row.note),
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

export function toMetricSnapshot(row: Row): EventMetricSnapshotRecord {
  return {
    id: str(row.id),
    eventId: str(row.event_id),
    snapshotDate: str(row.snapshot_date),
    reservationsCount: num(row.reservations_count),
    adultsCount: num(row.adults_count),
    childrenCount: num(row.children_count),
    courtesyCount: num(row.courtesy_count),
    guestsCount: num(row.guests_count),
    soldCents: num(row.sold_cents),
    receivedCents: nullableNum(row.received_cents),
    pendingCents: nullableNum(row.pending_cents),
    financialQuality:
      (nullableStr(row.financial_quality) as EventMetricSnapshotRecord['financialQuality']) ??
      'unknown',
    createdAt: str(row.created_at),
  };
}

export function metricSnapshotToRow(record: EventMetricSnapshotRecord): Row {
  return {
    id: record.id,
    event_id: record.eventId,
    snapshot_date: record.snapshotDate,
    reservations_count: record.reservationsCount,
    adults_count: record.adultsCount,
    children_count: record.childrenCount,
    courtesy_count: record.courtesyCount,
    guests_count: record.guestsCount,
    sold_cents: record.soldCents,
    received_cents: record.receivedCents,
    pending_cents: record.pendingCents,
    financial_quality: record.financialQuality,
    created_at: record.createdAt,
  };
}

export function toEmployee(row: Row): EmployeeRecord {
  return {
    id: str(row.id),
    name: str(row.name),
    active: bool(row.active),
    createdAt: str(row.created_at),
  };
}

export function toReservation(row: Row): ReservationRecord {
  return {
    id: str(row.id),
    eventId: str(row.event_id),
    employeeId: nullableStr(row.employee_id),
    guestName: str(row.guest_name),
    phone: str(row.phone),
    bookingCode: str(row.booking_code),
    stay: bool(row.stay),
    adults: num(row.adults_count),
    children: num(row.children_count),
    courtesy: num(row.courtesy_count),
    notes: str(row.notes),
    totalCents: num(row.total_cents),
    legacyDueCents: nullableNum(row.legacy_due_cents),
    isHistorical: bool(row.is_historical),
    source: row.source === 'import' ? 'import' : 'manual',
    sourceFile: nullableStr(row.source_file),
    sourceSheet: nullableStr(row.source_sheet),
    sourceRow: nullableNum(row.source_row),
    statusOverride: (nullableStr(row.status_override) as ReservationRecord['statusOverride']) ?? null,
    statusOverrideReason: nullableStr(row.status_override_reason),
    waitlist: bool(row.waitlist),
    canceledAt: nullableStr(row.canceled_at),
    canceledReason: nullableStr(row.canceled_reason),
    dataQualityFlags: Array.isArray(row.data_quality_flags)
      ? (row.data_quality_flags as string[])
      : [],
    sourceRaw: toSourceRaw(row.source_raw),
    createdByEmployeeId: nullableStr(row.created_by_employee_id),
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

export function reservationToRow(reservation: ReservationRecord): Row {
  return {
    id: reservation.id,
    event_id: reservation.eventId,
    employee_id: reservation.employeeId,
    guest_name: reservation.guestName,
    phone: reservation.phone,
    booking_code: reservation.bookingCode,
    stay: reservation.stay,
    adults_count: reservation.adults,
    children_count: reservation.children,
    courtesy_count: reservation.courtesy,
    notes: reservation.notes,
    total_cents: reservation.totalCents,
    legacy_due_cents: reservation.legacyDueCents,
    is_historical: reservation.isHistorical,
    source: reservation.source,
    source_file: reservation.sourceFile,
    source_sheet: reservation.sourceSheet,
    source_row: reservation.sourceRow,
    status_override: reservation.statusOverride,
    status_override_reason: reservation.statusOverrideReason,
    waitlist: reservation.waitlist,
    canceled_at: reservation.canceledAt,
    canceled_reason: reservation.canceledReason,
    data_quality_flags: reservation.dataQualityFlags,
    source_raw: reservation.sourceRaw ?? null,
    created_by_employee_id: reservation.createdByEmployeeId,
    created_at: reservation.createdAt,
    updated_at: reservation.updatedAt,
  };
}

export function toPayment(row: Row): PaymentRecord {
  return {
    id: str(row.id),
    reservationId: str(row.reservation_id),
    amountCents: num(row.amount_cents),
    method: (str(row.method) || 'outro') as PaymentRecord['method'],
    paidAt: str(row.paid_at),
    note: str(row.note),
    origin: row.origin === 'imported' ? 'imported' : 'manual',
    createdByEmployeeId: nullableStr(row.created_by_employee_id),
    createdAt: str(row.created_at),
  };
}

export function paymentToRow(payment: PaymentRecord): Row {
  return {
    id: payment.id,
    reservation_id: payment.reservationId,
    amount_cents: payment.amountCents,
    method: payment.method,
    paid_at: payment.paidAt,
    note: payment.note,
    origin: payment.origin,
    created_by_employee_id: payment.createdByEmployeeId,
    created_at: payment.createdAt,
  };
}

export function toInfoBlock(row: Row): InfoBlockRecord {
  return {
    id: str(row.id),
    title: str(row.title),
    subtitle: str(row.subtitle),
    content: str(row.content),
    position: num(row.position),
    updatedAt: str(row.updated_at),
  };
}

export function infoBlockToRow(block: InfoBlockRecord): Row {
  return {
    id: block.id,
    title: block.title,
    subtitle: block.subtitle,
    content: block.content,
    position: block.position,
    updated_at: block.updatedAt,
  };
}

export function toAuditLog(row: Row): AuditLogRecord {
  return {
    id: str(row.id),
    entityType: str(row.entity_type),
    entityId: str(row.entity_id),
    action: str(row.action),
    actorEmployeeId: nullableStr(row.actor_employee_id),
    actorUserId: nullableStr(row.actor_user_id),
    actorLabel: str(row.actor_label),
    requestId: nullableStr(row.request_id),
    beforeState: row.before_state ?? null,
    afterState: row.after_state ?? null,
    metadata: (row.metadata as Record<string, unknown>) ?? {},
    createdAt: str(row.created_at),
  };
}

export function auditToRow(log: AuditLogRecord): Row {
  return {
    id: log.id,
    entity_type: log.entityType,
    entity_id: log.entityId,
    action: log.action,
    actor_employee_id: log.actorEmployeeId,
    actor_user_id: log.actorUserId,
    actor_label: log.actorLabel,
    request_id: log.requestId,
    before_state: log.beforeState,
    after_state: log.afterState,
    metadata: log.metadata,
    created_at: log.createdAt,
  };
}

export function toImportBatch(row: Row): ImportBatchRecord {
  return {
    id: str(row.id),
    fileName: str(row.file_name),
    eventId: str(row.event_id),
    totalRows: num(row.total_rows),
    importedRows: num(row.imported_rows),
    skippedRows: num(row.skipped_rows),
    reviewRows: num(row.review_rows),
    errors: row.errors ?? [],
    createdByEmployeeId: nullableStr(row.created_by_employee_id),
    idempotencyKey: nullableStr(row.idempotency_key),
    createdAt: str(row.created_at),
  };
}

export function importBatchToRow(batch: ImportBatchRecord): Row {
  return {
    id: batch.id,
    file_name: batch.fileName,
    event_id: batch.eventId,
    total_rows: batch.totalRows,
    imported_rows: batch.importedRows,
    skipped_rows: batch.skippedRows,
    review_rows: batch.reviewRows,
    errors: batch.errors,
    created_by_employee_id: batch.createdByEmployeeId,
    idempotency_key: batch.idempotencyKey,
    created_at: batch.createdAt,
  };
}

export function employeeToRow(employee: EmployeeRecord): Row {
  return {
    id: employee.id,
    name: employee.name,
    active: employee.active,
    created_at: employee.createdAt,
  };
}
