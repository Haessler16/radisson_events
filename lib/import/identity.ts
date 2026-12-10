import type { ImportRowPayload } from '../domain/types.ts';

/**
 * Identidade de origem compartilhada entre parser, store JSON e mapeadores.
 *
 * A chave preferida é evento + arquivo + aba + código de reserva. Quando a
 * linha não tem código, usa-se evento + arquivo + aba + fila física + nome
 * normalizado. O número da fila, sozinho, nunca identifica uma reserva.
 */

export type ImportSourceSnapshot = {
  id?: string;
  bookingCode: string;
  guestName: string;
  phone: string;
  employeeName: string;
  employeeId?: string | null;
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
  sourceFile: string;
  sourceSheet: string;
  sourceRow: number | null;
};

export type ImportComparableRow = Pick<
  ImportRowPayload,
  | 'guestName'
  | 'phone'
  | 'stay'
  | 'adults'
  | 'children'
  | 'courtesy'
  | 'totalCents'
  | 'paidCents'
  | 'legacyDueCents'
  | 'notes'
  | 'waitlist'
  | 'flags'
>;

type ReservationSnapshotInput = {
  id?: string;
  bookingCode: string;
  guestName: string;
  phone?: string | null;
  employeeName?: string | null;
  employeeId?: string | null;
  stay?: boolean;
  adults?: number | null;
  children?: number | null;
  courtesy?: number | null;
  totalCents: number;
  paidCents?: number | null;
  legacyDueCents?: number | null;
  notes?: string | null;
  waitlist?: boolean;
  dataQualityFlags?: string[] | null;
  sourceFile?: string | null;
  sourceSheet?: string | null;
  sourceRow?: number | null;
};

export function normalizeText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeName(value: string): string {
  return normalizeText(value).replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
}

export function extractBookingCodes(value: string): string[] {
  return [...new Set(value.match(/\d{7,}/g) ?? [])];
}

export function normalizeFlags(flags: readonly string[] | null | undefined): string[] {
  return [...new Set((flags ?? []).map((flag) => String(flag)))].sort();
}

function eventKey(value: string): string {
  return normalizeText(value);
}

function fileKey(value: string): string {
  return normalizeText(value);
}

function sheetKey(value: string): string {
  return normalizeText(value);
}

export function sourceBookingKey(
  event: string,
  fileName: string,
  sheetName: string,
  bookingCode: string,
): string {
  return `booking|${eventKey(event)}|${fileKey(fileName)}|${sheetKey(sheetName)}|${bookingCode.trim()}`;
}

export function sourceRowKey(
  event: string,
  fileName: string,
  sheetName: string,
  rowNumber: number,
  guestName: string,
): string {
  return `row|${eventKey(event)}|${fileKey(fileName)}|${sheetKey(sheetName)}|${rowNumber}|${normalizeName(guestName)}`;
}

/** Usada apenas para bloquear reutilização da mesma posição física, nunca como identidade. */
export function sourcePositionKey(
  event: string,
  fileName: string,
  sheetName: string,
  rowNumber: number,
): string {
  return `position|${eventKey(event)}|${fileKey(fileName)}|${sheetKey(sheetName)}|${rowNumber}`;
}

export function sourceSnapshotFromReservation(
  reservation: ReservationSnapshotInput,
): ImportSourceSnapshot {
  return {
    id: reservation.id,
    bookingCode: extractBookingCodes(reservation.bookingCode)[0] ?? '',
    guestName: reservation.guestName,
    phone: reservation.phone ?? '',
    employeeName: reservation.employeeName ?? '',
    employeeId: reservation.employeeId,
    stay: reservation.stay ?? false,
    adults: reservation.adults ?? 0,
    children: reservation.children ?? 0,
    courtesy: reservation.courtesy ?? 0,
    totalCents: reservation.totalCents,
    paidCents: reservation.paidCents ?? null,
    legacyDueCents: reservation.legacyDueCents ?? null,
    notes: reservation.notes ?? '',
    waitlist: reservation.waitlist ?? false,
    flags: normalizeFlags(reservation.dataQualityFlags),
    sourceFile: reservation.sourceFile ?? '',
    sourceSheet: reservation.sourceSheet ?? '',
    sourceRow: reservation.sourceRow ?? null,
  };
}

function cents(value: number): string {
  return `${value} centavo(s)`;
}

/**
 * Compara somente valores financeiros. Qualquer divergência impede a
 * atualização automática e exige revisão manual.
 */
export function financialConflicts(
  snapshot: ImportSourceSnapshot,
  row: ImportComparableRow,
): string[] {
  const conflicts: string[] = [];

  if (row.totalCents !== snapshot.totalCents) {
    conflicts.push(
      `Total da planilha (${cents(row.totalCents)}) difere do total atual (${cents(snapshot.totalCents)}).`,
    );
  }

  if ((row.legacyDueCents ?? null) !== (snapshot.legacyDueCents ?? null)) {
    conflicts.push(
      `Saldo herdado da planilha difere do valor atual (${snapshot.legacyDueCents ?? 'sem saldo'} centavo(s)).`,
    );
  }

  // A comparação inclui a transição desconhecido <-> numérico. Antes, um valor
  // que saía de "não informado" para um número (ou o contrário) passava sem
  // conflito e a reimportação podia alterar o significado financeiro em
  // silêncio. Qualquer mudança exige revisão manual.
  if (row.paidCents !== snapshot.paidCents) {
    const before = snapshot.paidCents === null ? 'não informado' : cents(snapshot.paidCents);
    const after = row.paidCents === null ? 'não informado' : cents(row.paidCents);
    conflicts.push(
      `Valor pago informado (${after}) difere do valor atual (${before}).`,
    );
  }

  return conflicts;
}

/**
 * Campos operacionais que podem ser atualizados sem tocar em valores, pagamentos
 * ou origem. Um responsável só é comparado/alterado quando veio validado; um
 * funcionário em branco/não cadastrado nunca apaga o vínculo existente.
 */
export function operationalChanges(
  snapshot: ImportSourceSnapshot,
  row: ImportComparableRow,
  incomingEmployee?: { id?: string | null; name?: string } | null,
): string[] {
  const changes: string[] = [];

  if (snapshot.guestName.trim() !== row.guestName.trim()) changes.push('nome');
  if (snapshot.phone.trim() !== row.phone.trim()) changes.push('telefone');
  if (snapshot.stay !== row.stay) changes.push('hospedagem');
  if (snapshot.adults !== row.adults) changes.push('adultos');
  if (snapshot.children !== row.children) changes.push('crianças');
  if (snapshot.courtesy !== row.courtesy) changes.push('cortesias');
  if (snapshot.notes.trim() !== row.notes.trim()) changes.push('observações');
  if (snapshot.waitlist !== row.waitlist) changes.push('lista de espera');
  if (normalizeFlags(snapshot.flags).join('|') !== normalizeFlags(row.flags).join('|')) {
    changes.push('flags de qualidade');
  }

  if (incomingEmployee) {
    if (
      incomingEmployee.id !== undefined &&
      snapshot.employeeId !== undefined
    ) {
      if (snapshot.employeeId !== incomingEmployee.id) changes.push('responsável');
    } else if (incomingEmployee.name !== undefined) {
      const current = normalizeName(snapshot.employeeName);
      const next = normalizeName(incomingEmployee.name);
      if (current !== next) changes.push('responsável');
    }
  }

  return changes;
}
