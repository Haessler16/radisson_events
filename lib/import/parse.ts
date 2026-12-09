import * as XLSX from 'xlsx';
import type { ImportRowAction, ImportRowPayload } from '../domain/types.ts';
import { findEmployeeByImportName } from '../domain/employees.ts';
import {
  extractBookingCodes,
  financialConflicts,
  normalizeName,
  normalizeText,
  operationalChanges,
  sourceBookingKey,
  sourcePositionKey,
  sourceRowKey,
  sourceSnapshotFromReservation,
  type ImportSourceSnapshot,
} from './identity.ts';

export { extractBookingCodes, normalizeName, normalizeText };

/** Limites de segurança aplicados antes/durante o parsing da planilha. */
export const MAX_IMPORT_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_SHEETS = 3;

export type ImportSeverity = 'ok' | 'review' | 'duplicate' | 'error';

export type ImportIssue = {
  level: 'info' | 'warning' | 'error';
  message: string;
};

export type ImportPreviewRow = ImportRowPayload & {
  key: string;
  selected: boolean;
  severity: ImportSeverity;
  issues: ImportIssue[];
  duplicateReason: string | null;
  rawTotal: string;
  rawPaid: string;
  rawDue: string;
};

export type ImportPreview = {
  fileName: string;
  sheetName: string;
  eventName: string;
  rows: ImportPreviewRow[];
  skippedRows: number;
  headerRow: number | null;
  headerCells: string[];
  mapping: Record<string, number>;
  warnings: string[];
};

export type ExistingImportIndex = {
  bookingCodes: Set<string>;
  nameEventTotals: Set<string>;
  employeeNames: Set<string>;

  /** Reservas importadas anteriormente desde o mesmo evento + arquivo + aba. */
  sourceBookingCodes: Set<string>;
  sourceRows: Set<string>;
  sourceRowPositions: Map<string, ImportSourceSnapshot>;
  sourceReservations: Map<string, ImportSourceSnapshot>;
};

export type MoneyCell = {
  cents: number | null;
  raw: string;
  empty: boolean;
  hasText: boolean;
};

const HEADER_LABELS = {
  name: /(nome|hospede|cliente|responsavel da reserva)/,
  courtesy: /crianc/,
  child: /crianc/,
  adults: /adulto/,
  stay: /hospedagem/,
  total: /total/,
  paid: /(valor\s*pago|pago|pagamento)/,
  due: /(a\s*cobrar|cobrar|saldo|pendente)/,
  booking: /(observa|reserva|protocolo)/,
  contact: /(contato|telefone|whatsapp|celular)/,
  employee: /(feita\s*por|funcionario|vendedor|corretor)/,
};

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function nonEmptyCount(row: unknown[]): number {
  return row.filter((cell) => cellText(cell) !== '').length;
}

export function detectEventName(fileName: string): 'Natal' | 'Réveillon' {
  return /(reveillon|réveillon|ano novo)/i.test(fileName) ? 'Réveillon' : 'Natal';
}

export function parseMoneyCell(value: unknown): MoneyCell {
  const raw = cellText(value);
  if (!raw) return { cents: null, raw, empty: true, hasText: false };
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { cents: Math.round(value * 100), raw, empty: false, hasText: false };
  }

  const cleaned = raw
    .replace(/\s/g, '')
    .replace(/R\$/gi, '')
    .replace(/[^\d,.\-()]/g, '');
  if (!cleaned || /[a-zA-Z]/.test(raw.replace(/R\$/gi, ''))) {
    return { cents: null, raw, empty: false, hasText: true };
  }

  let normalized = cleaned.replace(/[()]/g, '');
  const negative = cleaned.includes('(') || cleaned.startsWith('-');
  normalized = normalized.replace(/-/g, '');

  if (normalized.includes(',')) {
    normalized = normalized.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(normalized)) {
    normalized = normalized.replace(/\./g, '');
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return { cents: null, raw, empty: false, hasText: true };
  return {
    cents: Math.round((negative ? -parsed : parsed) * 100),
    raw,
    empty: false,
    hasText: false,
  };
}

function findColumn(header: string[], label: RegExp, exclude?: RegExp): number {
  return header.findIndex((cell) => {
    const normalized = normalizeText(cell);
    if (!normalized || !label.test(normalized)) return false;
    if (exclude && exclude.test(normalized)) return false;
    return true;
  });
}

function buildMapping(header: string[]): Record<string, number> {
  const mapping: Record<string, number> = {};
  mapping.name = findColumn(header, HEADER_LABELS.name, /funcionario|responsavel financeiro/);

  const courtesy = header.findIndex((cell) => {
    const normalized = normalizeText(cell);
    return /crianc/.test(normalized) && /(0|06|0 a 6|0 6|free|cortesia)/.test(normalized);
  });
  const child = header.findIndex((cell, index) => {
    const normalized = normalizeText(cell);
    return (
      index !== courtesy &&
      /crianc/.test(normalized) &&
      /(7|12|meia|pagante|50)/.test(normalized)
    );
  });

  mapping.courtesy = courtesy;
  mapping.child = child;
  mapping.adults = findColumn(header, HEADER_LABELS.adults);
  mapping.stay = findColumn(header, HEADER_LABELS.stay);
  mapping.total = findColumn(header, /total/, /confirmado|geral|adulto|crianc/);
  mapping.paid = findColumn(header, /(pago|pagamento)/, /a pagar/);
  mapping.due = findColumn(header, /(a cobrar|cobrar|saldo|pendente)/);
  mapping.booking = findColumn(header, /(observa|reserva|protocolo)/, /feita/);
  mapping.contact = findColumn(header, /(contato|telefone|whatsapp|celular)/);
  mapping.employee = findColumn(header, /(feita por|funcionario|vendedor|corretor)/);
  return mapping;
}

const FALLBACK_MAPPING: Record<string, number> = {
  name: 2,
  courtesy: 3,
  child: 4,
  adults: 5,
  stay: 6,
  total: 7,
  paid: 8,
  due: 9,
  booking: 10,
  contact: 11,
  employee: 12,
};

function resolveColumn(
  mapping: Record<string, number>,
  key: string,
  overrides: Record<string, number> = {},
): number {
  const override = overrides[key];
  if (typeof override === 'number') return override;
  const detected = mapping[key];
  if (typeof detected === 'number' && detected >= 0) return detected;
  return FALLBACK_MAPPING[key] ?? -1;
}

function severityRank(severity: ImportSeverity): number {
  return { ok: 0, review: 1, duplicate: 2, error: 3 }[severity];
}

function worstSeverity(current: ImportSeverity, next: ImportSeverity): ImportSeverity {
  return severityRank(next) > severityRank(current) ? next : current;
}

export function parseImportSheet(
  buffer: ArrayBuffer,
  fileName: string,
  existing: ExistingImportIndex,
  options: {
    eventName?: 'Natal' | 'Réveillon';
    columnOverrides?: Record<string, number>;
  } = {},
): ImportPreview {
  if (buffer.byteLength === 0) throw new Error('O arquivo está vazio.');
  if (buffer.byteLength > MAX_IMPORT_FILE_BYTES) {
    throw new Error('O arquivo excede o tamanho máximo permitido (8 MB).');
  }

  // `cellFormula: false` mantém apenas os valores em cache: fórmulas nunca são
  // avaliadas pela aplicação. `sheetRows` limita o trabalho de parsing antes
  // mesmo de materializar a planilha.
  const workbook = XLSX.read(buffer, {
    type: 'array',
    cellDates: false,
    cellFormula: false,
    cellHTML: false,
    cellNF: false,
    bookVBA: false,
    sheetRows: MAX_IMPORT_ROWS + 1,
  });

  if (workbook.SheetNames.length > MAX_IMPORT_SHEETS) {
    throw new Error(`A planilha possui abas demais (máximo ${MAX_IMPORT_SHEETS}).`);
  }

  const sheetName = workbook.SheetNames[0];
  if (!sheetName) throw new Error('A planilha não possui abas.');
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) throw new Error('Não foi possível ler a primeira aba da planilha.');
  // `blankrows: true` e um intervalo explícito desde A1 preservam a posição
  // física do Excel (inclusive linhas vazias no início/entre reservas). O
  // parser nunca compacta linhas, pois `rowNumber` é usado na identidade.
  const usedRange = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']) : null;
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: null,
    blankrows: true,
    ...(usedRange
      ? {
          range: {
            s: { r: 0, c: 0 },
            e: { r: usedRange.e.r, c: usedRange.e.c },
          },
        }
      : {}),
  });

  if (rows.length > MAX_IMPORT_ROWS) {
    throw new Error(`A planilha excede o limite de ${MAX_IMPORT_ROWS} linhas.`);
  }

  const eventName = options.eventName ?? detectEventName(fileName);
  let headerRow: number | null = null;
  let mapping: Record<string, number> = {};

  for (let index = 0; index < Math.min(rows.length, 25); index += 1) {
    const candidate = rows[index].map((cell) => cellText(cell));
    const detected = buildMapping(candidate);
    if (detected.name >= 0 && detected.adults >= 0 && detected.total >= 0) {
      headerRow = index;
      mapping = detected;
      break;
    }
  }

  const startRow = headerRow === null ? 4 : headerRow + 1;
  const columns = {
    name: resolveColumn(mapping, 'name', options.columnOverrides),
    courtesy: resolveColumn(mapping, 'courtesy', options.columnOverrides),
    child: resolveColumn(mapping, 'child', options.columnOverrides),
    adults: resolveColumn(mapping, 'adults', options.columnOverrides),
    stay: resolveColumn(mapping, 'stay', options.columnOverrides),
    total: resolveColumn(mapping, 'total', options.columnOverrides),
    paid: resolveColumn(mapping, 'paid', options.columnOverrides),
    due: resolveColumn(mapping, 'due', options.columnOverrides),
    booking: resolveColumn(mapping, 'booking', options.columnOverrides),
    contact: resolveColumn(mapping, 'contact', options.columnOverrides),
    employee: resolveColumn(mapping, 'employee', options.columnOverrides),
  };

  const previewRows: ImportPreviewRow[] = [];
  const warnings: string[] = [];
  let skippedRows = 0;
  let waitlistMode = false;
  const seenBookings = new Set<string>();
  const seenNames = new Set<string>();
  const knownEmployees = [...existing.employeeNames];

  if (headerRow === null) {
    warnings.push(
      'Cabeçalho não reconhecido. Foi usado o mapeamento padrão documentado (colunas C a M). Confira a pré-visualização.',
    );
  }

  for (let index = startRow; index < rows.length; index += 1) {
    const row = rows[index];
    const rowNumber = index + 1;
    const name = cellText(row[columns.name]);
    const occupancy = nonEmptyCount(row);
    const normalizedName = normalizeText(name);

    if (occupancy === 0) continue;
    if (!name) {
      skippedRows += 1;
      continue;
    }
    if (/^(total|totais|total confirmado|subtotal)\b/.test(normalizedName)) {
      waitlistMode = false;
      skippedRows += 1;
      continue;
    }
    if (/^lista de espera\b/.test(normalizedName) && occupancy <= 2) {
      waitlistMode = true;
      skippedRows += 1;
      continue;
    }
    if (/^(natal|reveillon|réveillon|reservas|relatorio|relatório)\b/.test(normalizedName) && occupancy <= 2) {
      skippedRows += 1;
      continue;
    }
    if (/^(nome|hospede|hóspede)\b/.test(normalizedName) && occupancy > 4) {
      skippedRows += 1;
      continue;
    }
    if (/(cancelou|cancelad[oa]|cancelamento)/.test(normalizedName) && occupancy <= 2) {
      warnings.push(
        `Linha ${rowNumber} ignorada: registro informativo de cancelamento, não é uma reserva.`,
      );
      skippedRows += 1;
      continue;
    }

    const totalCell = parseMoneyCell(row[columns.total]);
    const paidCell = columns.paid >= 0 ? parseMoneyCell(row[columns.paid]) : parseMoneyCell(null);
    const dueCell = columns.due >= 0 ? parseMoneyCell(row[columns.due]) : parseMoneyCell(null);
    const adults = Math.max(0, Math.trunc(Number(row[columns.adults]) || 0));
    const children = Math.max(0, Math.trunc(Number(row[columns.child]) || 0));
    const courtesy = Math.max(0, Math.trunc(Number(row[columns.courtesy]) || 0));
    const stay = /^(sim|s|yes|true|1|x)$/i.test(cellText(row[columns.stay]));
    const bookingRaw = cellText(row[columns.booking]);
    const bookingCodes = extractBookingCodes(bookingRaw);
    const bookingCode = bookingCodes.length === 1 ? bookingCodes[0] : '';
    const phone = cellText(row[columns.contact]);
    const rawEmployeeName = cellText(row[columns.employee]);
    const matchedEmployee = rawEmployeeName
      ? findEmployeeByImportName(
          rawEmployeeName,
          knownEmployees.map((employeeName) => ({ name: employeeName })),
        )
      : undefined;
    const employeeName = matchedEmployee?.name ?? rawEmployeeName;
    const notes = bookingRaw;
    const issues: ImportIssue[] = [];
    const flags: string[] = [];
    let severity: ImportSeverity = 'ok';
    let duplicateReason: string | null = null;
    let action: ImportRowAction = 'create';

    if (totalCell.hasText) {
      issues.push({
        level: 'error',
        message: `Valor total não numérico: "${totalCell.raw}". Corrija na planilha ou importe com valor revisado.`,
      });
      flags.push('total_texto');
      severity = worstSeverity(severity, 'error');
    } else if (totalCell.cents === null) {
      issues.push({
        level: 'error',
        message: 'Valor total em branco. Não é seguro assumir zero sem conferência.',
      });
      flags.push('total_vazio');
      severity = worstSeverity(severity, 'error');
    }

    if (paidCell.hasText) {
      issues.push({
        level: 'warning',
        message: `Pagamento em texto: "${paidCell.raw}". O valor pago ficará em revisão (sem lançamento automático).`,
      });
      flags.push('pagamento_texto');
      severity = worstSeverity(severity, 'review');
    } else if (paidCell.cents === null) {
      issues.push({
        level: 'warning',
        message: 'Valor pago em branco. Não foi assumido pagamento zero; o registro ficará sinalizado para revisão.',
      });
      flags.push('pagamento_vazio');
      severity = worstSeverity(severity, 'review');
    } else if (paidCell.cents < 0) {
      issues.push({ level: 'error', message: 'Valor pago negativo na planilha.' });
      flags.push('pagamento_negativo');
      severity = worstSeverity(severity, 'error');
    }

    if (totalCell.cents !== null && totalCell.cents < 0) {
      issues.push({ level: 'error', message: 'Valor total negativo na planilha.' });
      flags.push('total_negativo');
      severity = worstSeverity(severity, 'error');
    }

    if (
      totalCell.cents === 0 &&
      adults + children > 0 &&
      courtesy === 0
    ) {
      issues.push({
        level: 'error',
        message: 'Total zero com adultos/crianças pagantes. Revise o valor antes de importar.',
      });
      flags.push('total_zero_pagantes');
      severity = worstSeverity(severity, 'error');
    }

    if (adults + children + courtesy === 0) {
      issues.push({
        level: 'error',
        message: 'Nenhum convidado informado. Corrija a linha na planilha antes de importar.',
      });
      flags.push('sem_convidados');
      severity = worstSeverity(severity, 'error');
    }

    let legacyDueCents = dueCell.cents;
    if (dueCell.hasText) {
      issues.push({
        level: 'warning',
        message: `Saldo informado em texto: "${dueCell.raw}". Não será gravado como valor; revise manualmente.`,
      });
      flags.push('saldo_texto');
      legacyDueCents = null;
      severity = worstSeverity(severity, 'review');
    } else if (dueCell.cents !== null && dueCell.cents < 0) {
      issues.push({ level: 'warning', message: 'Saldo informado negativo na planilha.' });
      flags.push('saldo_negativo');
      legacyDueCents = null;
      severity = worstSeverity(severity, 'review');
    } else if (
      totalCell.cents !== null &&
      paidCell.cents !== null &&
      dueCell.cents !== null &&
      Math.abs(totalCell.cents - paidCell.cents - dueCell.cents) > 1
    ) {
      issues.push({
        level: 'warning',
        message: `Saldo informado (${dueCell.raw}) difere de total menos pago. O valor contraditório não será gravado como saldo legado; revise antes de importar.`,
      });
      flags.push('saldo_divergente');
      legacyDueCents = null;
      severity = worstSeverity(severity, 'review');
    }

    if (waitlistMode) {
      issues.push({
        level: 'warning',
        message: 'Linha importada como lista de espera (não entra no ranking por padrão).',
      });
      flags.push('lista_espera');
      severity = worstSeverity(severity, 'review');
    }

    if (!employeeName) {
      issues.push({
        level: 'warning',
        message:
          'Funcionário em branco. A reserva será importada sem responsável (vínculo nulo), sem atribuição por suposição.',
      });
      flags.push('funcionario_vazio');
      severity = worstSeverity(severity, 'review');
    } else if (!matchedEmployee) {
      issues.push({
        level: 'warning',
        message: `Funcionário "${rawEmployeeName}" não encontrado no cadastro. A reserva ficará sem vínculo até revisão.`,
      });
      flags.push('funcionario_nao_vinculado');
      severity = worstSeverity(severity, 'review');
    }

    if (bookingCodes.length > 1) {
      issues.push({
        level: 'warning',
        message: `A célula de observações contém ${bookingCodes.length} códigos de reserva. Nenhum foi concatenado; revise e preserve o texto original.`,
      });
      flags.push('multiplos_codigos_reserva');
      severity = worstSeverity(severity, 'review');
    }

    // A divergência de preço histórico é derivada dos dados atuais e precisa
    // entrar em `flags` ANTES da comparação de alterações. Caso contrário, uma
    // reimportação sem mudanças seria classificada como atualização apenas
    // porque a flag já está gravada na reserva.
    if (
      totalCell.cents !== null &&
      totalCell.cents > 0 &&
      adults + children > 0 &&
      !waitlistMode
    ) {
      const expectedAdult = eventName === 'Réveillon' ? 108900 : 89650;
      const expectedChild =
        eventName === 'Réveillon' ? 54450 : 44825;
      const expected = adults * expectedAdult + children * expectedChild;
      if (expected !== totalCell.cents) {
        issues.push({
          level: 'info',
          message: `Valor histórico difere da tabela atual (${(expected / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}). O valor original será preservado.`,
        });
        flags.push('historical_price_differs_from_current');
      }
    }

    // Identidade de origem: código dentro do mesmo evento/arquivo/aba é a
    // chave preferida; sem código, usa-se a fila física + nome normalizado.
    // A fila física isolada serve apenas para bloquear reutilização indevida.
    const bookingKey = bookingCode
      ? sourceBookingKey(eventName, fileName, sheetName, bookingCode)
      : '';
    const rowKey = sourceRowKey(eventName, fileName, sheetName, rowNumber, name);
    const positionKey = sourcePositionKey(eventName, fileName, sheetName, rowNumber);
    const codeMatch = bookingKey
      ? existing.sourceReservations.get(bookingKey)
      : undefined;
    const rowMatch = existing.sourceReservations.get(rowKey);
    const positionMatch = existing.sourceRowPositions.get(positionKey);
    let sourceMatch = codeMatch ?? (bookingCode ? undefined : rowMatch);
    let sourceConflictReason = '';

    if (bookingCode && codeMatch && rowMatch && codeMatch !== rowMatch) {
      sourceConflictReason =
        'A fila física e o código de reserva apontam para reservas diferentes. Revise manualmente antes de importar.';
    }

    if (bookingCode) {
      const key = `${eventName}|${bookingCode}`;
      if (seenBookings.has(key) || (!sourceMatch && existing.bookingCodes.has(key))) {
        duplicateReason = `Número de reserva ${bookingCode} já existe${
          existing.bookingCodes.has(key) ? ' no sistema' : ' em outra linha do arquivo'
        }.`;
      }
      seenBookings.add(key);
    }
    const nameKey = `${eventName}|${normalizeName(name)}|${totalCell.cents ?? 0}`;
    if (!duplicateReason && (seenNames.has(nameKey) || (!sourceMatch && existing.nameEventTotals.has(nameKey)))) {
      duplicateReason = `Mesmo nome, evento e valor já existe${
        existing.nameEventTotals.has(nameKey) ? ' no sistema' : ' em outra linha do arquivo'
      }.`;
    }
    seenNames.add(nameKey);
    if (!duplicateReason && !sourceMatch && positionMatch) {
      duplicateReason = `A fila física ${rowNumber} já está associada a outra reserva deste arquivo/aba.`;
    }
    if (duplicateReason) {
      issues.push({ level: 'warning', message: duplicateReason });
      flags.push('duplicado');
      severity = worstSeverity(severity, 'duplicate');
    }

    if (sourceConflictReason) {
      issues.push({ level: 'warning', message: sourceConflictReason });
      flags.push('conflito_origem');
      severity = worstSeverity(severity, 'review');
    }

    if (sourceMatch && !duplicateReason) {
      const financial = financialConflicts(sourceMatch, {
        guestName: name,
        phone,
        stay,
        adults,
        children,
        courtesy,
        totalCents: totalCell.cents ?? 0,
        paidCents: paidCell.cents,
        legacyDueCents,
        notes,
        waitlist: waitlistMode,
        flags,
      });
      for (const conflict of financial) {
        issues.push({ level: 'warning', message: conflict });
        flags.push('conflito_financeiro');
        severity = worstSeverity(severity, 'review');
      }
      if (financial.length > 0) {
        sourceConflictReason = financial.join(' ');
      }
    }

    if (sourceConflictReason) {
      action = 'conflict';
    } else if (duplicateReason) {
      action = 'duplicate';
    } else if (sourceMatch) {
      const changes = operationalChanges(
        sourceMatch,
        {
          guestName: name,
          phone,
          stay,
          adults,
          children,
          courtesy,
          totalCents: totalCell.cents ?? 0,
          paidCents: paidCell.cents,
          legacyDueCents,
          notes,
          waitlist: waitlistMode,
          flags,
        },
        matchedEmployee ? { name: matchedEmployee.name } : null,
      );
      if (changes.length === 0) {
        action = 'unchanged';
        issues.push({
          level: 'info',
          message: 'Sem alterações em relação à reserva já importada deste arquivo/aba.',
        });
      } else {
        action = 'update';
      }
    } else {
      action = 'create';
    }

    const hasBlockingError = severity === 'error';
    const selectable = action === 'create' || action === 'update';
    previewRows.push({
      key: `${fileName}-${rowNumber}`,
      rowNumber,
      sheetName,
      guestName: name,
      phone,
      bookingCode,
      employeeName,
      stay,
      adults,
      children,
      courtesy,
      totalCents: totalCell.cents ?? 0,
      paidCents: paidCell.cents,
      legacyDueCents,
      notes,
      waitlist: waitlistMode,
      flags,
      action,
      issues,
      severity,
      selected: !hasBlockingError && selectable,
      duplicateReason,
      rawTotal: totalCell.raw,
      rawPaid: paidCell.raw,
      rawDue: dueCell.raw,
    });
  }

  return {
    fileName,
    sheetName,
    eventName,
    rows: previewRows,
    skippedRows,
    headerRow,
    headerCells:
      headerRow === null
        ? []
        : rows[headerRow].map((cell) => cellText(cell)),
    mapping: columns,
    warnings,
  };
}

export function buildExistingImportIndex(
  reservations: {
    id?: string;
    bookingCode: string;
    guestName: string;
    eventName: string;
    totalCents: number;
    phone?: string | null;
    employeeName?: string | null;
    employeeId?: string | null;
    stay?: boolean;
    adults?: number | null;
    children?: number | null;
    courtesy?: number | null;
    paidCents?: number | null;
    legacyDueCents?: number | null;
    notes?: string | null;
    waitlist?: boolean;
    dataQualityFlags?: string[] | null;
    sourceFile?: string | null;
    sourceSheet?: string | null;
    sourceRow?: number | null;
    source?: string;
  }[],
  employees: { name: string }[],
): ExistingImportIndex {
  const index: ExistingImportIndex = {
    bookingCodes: new Set(),
    nameEventTotals: new Set(),
    employeeNames: new Set(employees.map((employee) => employee.name)),
    sourceBookingCodes: new Set(),
    sourceRows: new Set(),
    sourceRowPositions: new Map(),
    sourceReservations: new Map(),
  };

  for (const reservation of reservations) {
    const booking = extractBookingCodes(reservation.bookingCode)[0] ?? '';
    if (booking) index.bookingCodes.add(`${reservation.eventName}|${booking}`);
    index.nameEventTotals.add(
      `${reservation.eventName}|${normalizeName(reservation.guestName)}|${reservation.totalCents}`,
    );

    if (
      reservation.source !== 'import' ||
      !reservation.sourceFile ||
      !reservation.sourceSheet
    ) {
      continue;
    }

    const snapshot = sourceSnapshotFromReservation({
      ...reservation,
      sourceFile: reservation.sourceFile,
      sourceSheet: reservation.sourceSheet,
    });

    if (booking) {
      const key = sourceBookingKey(
        reservation.eventName,
        reservation.sourceFile,
        reservation.sourceSheet,
        booking,
      );
      index.sourceBookingCodes.add(key);
      index.sourceReservations.set(key, snapshot);
    }

    if (reservation.sourceRow !== null && reservation.sourceRow !== undefined) {
      const rowKey = sourceRowKey(
        reservation.eventName,
        reservation.sourceFile,
        reservation.sourceSheet,
        reservation.sourceRow,
        reservation.guestName,
      );
      index.sourceRows.add(rowKey);
      index.sourceReservations.set(rowKey, snapshot);
      index.sourceRowPositions.set(
        sourcePositionKey(
          reservation.eventName,
          reservation.sourceFile,
          reservation.sourceSheet,
          reservation.sourceRow,
        ),
        snapshot,
      );
    }
  }

  return index;
}

export function previewSummary(rows: ImportPreviewRow[]) {
  const countAction = (action: ImportRowAction) =>
    rows.filter((row) => row.action === action).length;

  return {
    total: rows.length,
    selected: rows.filter((row) => row.selected).length,
    ready: rows.filter((row) => row.severity === 'ok').length,
    review: rows.filter((row) => row.severity === 'review').length,
    duplicate: rows.filter((row) => row.severity === 'duplicate').length,
    error: rows.filter((row) => row.severity === 'error').length,
    create: countAction('create'),
    update: countAction('update'),
    unchanged: countAction('unchanged'),
    conflict: countAction('conflict'),
  };
}
