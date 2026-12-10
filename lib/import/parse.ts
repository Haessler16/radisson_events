import * as XLSX from 'xlsx';
import type { ImportRowAction, ImportRowPayload, ImportSourceRaw } from '../domain/types.ts';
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
  /** Nome da edição de destino (pode ser qualquer tipo de evento). */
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
  courtesy: /(crianc|chd|child)/,
  child: /(crianc|chd|child)/,
  adults: /(adulto|adult)/,
  stay: /hospedagem/,
  total: /total/,
  paid: /(valor\s*pago|pago|pagamento)/,
  // "Valor a ser cobrado" é o título usado nas planilhas históricas.
  due: /(a\s*ser\s*cobrado|a\s*cobrar|cobrar|saldo|pendente)/,
  booking: /(observa|reserva|protocolo|rsv|rsva)/,
  contact: /(contato|telefone|whatsapp|celular|e-?mail)/,
  employee: /(feita\s*por|funcionario|vendedor|corretor)/,
};

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function rawText(value: unknown): string {
  // Preserva o conteúdo original para auditoria, com teto de tamanho para não
  // permitir que uma célula enorme infle o corpo da importação.
  const text = cellText(value);
  return text.length > 300 ? `${text.slice(0, 297)}...` : text;
}

function columnName(index: number): string {
  let value = index + 1;
  let name = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function buildSourceRaw(
  row: unknown[],
  headerCells: string[],
  mappedColumns: Set<number>,
  stayRaw: string,
): ImportSourceRaw {
  const cells = row.map(rawText);
  const extra: Record<string, string> = {};
  cells.forEach((value, index) => {
    if (!value || mappedColumns.has(index)) return;
    const key = headerCells[index] || columnName(index);
    extra[key.slice(0, 200)] = value;
  });
  return {
    headers: headerCells.map((cell) => cell.slice(0, 200)),
    row: cells,
    extra,
    stayRaw: stayRaw.slice(0, 40),
  };
}

function nonEmptyCount(row: unknown[]): number {
  return row.filter((cell) => cellText(cell) !== '').length;
}

/**
 * Nome sugerido pelo arquivo. A edição de destino continua sendo escolhida
 * pelo usuário; este valor serve apenas como contexto/fallback.
 */
export function detectEventName(fileName: string): string {
  if (/(reveillon|réveillon|ano novo)/i.test(fileName)) return 'Réveillon';
  if (/natal/i.test(fileName)) return 'Natal';
  return 'Evento';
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
    // "CHD FREE 0 A 6 ANOS" (histórico) e "Crianças 0–6" (atual).
    return /(crianc|chd|child)/.test(normalized) && /(0\D*6|free|cortesia)/.test(normalized);
  });
  const child = header.findIndex((cell, index) => {
    const normalized = normalizeText(cell);
    // "CHD 7 A 12 ANOS" (histórico) e "Crianças 7–12" (atual).
    return (
      index !== courtesy &&
      /(crianc|chd|child)/.test(normalized) &&
      /(7\D*12|meia|pagante|50)/.test(normalized)
    );
  });

  mapping.courtesy = courtesy;
  mapping.child = child;
  mapping.adults = findColumn(header, HEADER_LABELS.adults);
  mapping.stay = findColumn(header, HEADER_LABELS.stay);
  mapping.total = findColumn(header, /total/, /confirmado|geral|adulto|crianc|chd/);
  mapping.paid = findColumn(header, /(valor\s*pago|pago|pagamento)/, /a pagar/);
  mapping.due = findColumn(header, /(a\s*ser\s*cobrado|a\s*cobrar|cobrar|saldo|pendente)/);
  mapping.booking = findColumn(header, /(observa|reserva|protocolo|rsv|rsva)/, /feita/);
  mapping.contact = findColumn(header, /(contato|telefone|whatsapp|celular|e-?mail)/);
  mapping.employee = findColumn(header, /(feita\s*por|funcionario|vendedor|corretor)/);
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
    eventName?: string;
    /**
     * Identificador único da edição de destino. Usado para escopar a identidade
     * de importação. Sem ele, cai para `eventName` (compatibilidade), mas em um
     * app com várias edições do mesmo tipo os callers DEVEM passar o id.
     */
    eventId?: string;
    columnOverrides?: Record<string, number>;
    /** Preços da edição de destino, escolhida antes de processar o arquivo. */
    adultPriceCents?: number;
    childPriceCents?: number;
    isHistoricalImport?: boolean;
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
  // A identidade de importação precisa ser escopada por EDIÇÃO, não pelo nome
  // do tipo: "Natal 2025" e "Natal 2026" compartilham o nome "Natal" e não
  // podem colidir em códigos/nomes+valores. O id é a chave estável.
  const identityScope = options.eventId ?? eventName;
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

  const headerCells = headerRow === null ? [] : rows[headerRow].map((cell) => cellText(cell));
  const mappedColumns = new Set(Object.values(columns).filter((index) => index >= 0));

  const previewRows: ImportPreviewRow[] = [];
  const warnings: string[] = [];
  let skippedRows = 0;
  let waitlistMode = false;
  const seenBookings = new Set<string>();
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
    const adults = Math.max(0, Math.trunc(Number(row[columns.adults]) || 0));
    const children = Math.max(0, Math.trunc(Number(row[columns.child]) || 0));
    const courtesy = Math.max(0, Math.trunc(Number(row[columns.courtesy]) || 0));

    if (occupancy === 0) continue;

    const totalCell = parseMoneyCell(row[columns.total]);
    const paidCell = columns.paid >= 0 ? parseMoneyCell(row[columns.paid]) : parseMoneyCell(null);
    const dueCell = columns.due >= 0 ? parseMoneyCell(row[columns.due]) : parseMoneyCell(null);
    const stayRaw = cellText(row[columns.stay]);
    const stay = /^(sim|s|yes|true|1|x)$/i.test(stayRaw);
    const bookingRaw = cellText(row[columns.booking]);
    const bookingCodes = extractBookingCodes(bookingRaw);
    const bookingCode = bookingCodes.length === 1 ? bookingCodes[0] : '';
    const phone = cellText(row[columns.contact]);
    const rawEmployeeName = cellText(row[columns.employee]);

    if (!name) {
      // Linha sem nome só é reserva pendente quando traz um identificador
      // operacional real: código de reserva extraído, contato ou funcionário.
      // A mera presença de texto em observações (ex.: "VENDER ATÉ 100 PESSOAS"
      // na linha de total) não transforma um totalizador em reserva.
      const hasIdentifier = Boolean(bookingCodes.length > 0 || phone || rawEmployeeName);
      const hasReservationValues =
        adults + children + courtesy > 0 ||
        (totalCell.cents ?? 0) > 0 ||
        (paidCell.cents ?? 0) > 0 ||
        (dueCell.cents ?? 0) > 0;
      if (!hasIdentifier || !hasReservationValues) {
        warnings.push(
          `Linha ${rowNumber} ignorada: sem nome e sem identificador operacional (linha de total/artefato).`,
        );
        skippedRows += 1;
        continue;
      }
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

    if (!stayRaw) {
      issues.push({
        level: 'info',
        message: '“Com hospedagem” em branco: tratado como desconhecido, não como “não”.',
      });
      flags.push('hospedagem_desconhecida');
    }

    if (!name) {
      issues.push({
        level: 'warning',
        message:
          'Linha sem nome do hóspede. Importada como pendente de identificação; nenhum nome foi inventado.',
      });
      flags.push('nome_ausente');
      severity = worstSeverity(severity, 'review');
    }

    if (!phone) {
      issues.push({
        level: 'info',
        message: 'Contato não informado na planilha (registro preservado sem contato).',
      });
      flags.push('telefone_vazio');
    }
    if (!bookingCode) {
      flags.push('reserva_sem_codigo');
    }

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
      // O valor informado é preservado. A divergência vira aviso: nenhum valor
      // é corrigido automaticamente e nenhum saldo é derivado como confiável.
      issues.push({
        level: 'warning',
        message: `Saldo informado (${dueCell.raw}) difere de total menos pago. O valor original foi preservado e está sinalizado para revisão financeira.`,
      });
      flags.push('saldo_divergente');
      severity = worstSeverity(severity, 'review');
    }

    if (
      totalCell.cents !== null &&
      paidCell.cents !== null &&
      paidCell.cents > totalCell.cents
    ) {
      issues.push({
        level: 'warning',
        message: `Valor pago (${paidCell.raw}) é maior que o total (${totalCell.raw}). O valor foi preservado e precisa de revisão financeira.`,
      });
      flags.push('pagamento_acima_total');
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
      // Preços vêm da edição escolhida; a tabela fixa é apenas fallback.
      const expectedAdult =
        options.adultPriceCents ?? (eventName === 'Réveillon' ? 108900 : 89650);
      const expectedChild =
        options.childPriceCents ?? (eventName === 'Réveillon' ? 54450 : 44825);
      const expected = adults * expectedAdult + children * expectedChild;
      if (expected !== totalCell.cents) {
        issues.push({
          level: 'info',
          message: `${options.isHistoricalImport ? 'Valor histórico' : 'Valor'} difere do preço da edição (${(expected / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}). O valor original da planilha será preservado${options.isHistoricalImport ? ' e nenhum valor será recalculado' : ''}.`,
        });
        flags.push('historical_price_differs_from_current');
      }
    }

    // Identidade de origem: código dentro do mesmo evento/arquivo/aba é a
    // chave preferida; sem código, usa-se a fila física + nome normalizado.
    // A fila física isolada serve apenas para bloquear reutilização indevida.
    const bookingKey = bookingCode
      ? sourceBookingKey(identityScope, fileName, sheetName, bookingCode)
      : '';
    const rowKey = sourceRowKey(identityScope, fileName, sheetName, rowNumber, name);
    const positionKey = sourcePositionKey(identityScope, fileName, sheetName, rowNumber);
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
      const key = `${identityScope}|${bookingCode}`;
      if (seenBookings.has(key) || (!sourceMatch && existing.bookingCodes.has(key))) {
        duplicateReason = `Número de reserva ${bookingCode} já existe${
          existing.bookingCodes.has(key) ? ' no sistema' : ' em outra linha do arquivo'
        }.`;
      }
      seenBookings.add(key);
    }
    // Nomes repetidos no MESMO arquivo são permitidos: famílias/hóspedes
    // distintos podem ter o mesmo nome e o mesmo valor. A deduplicação por
    // nome + valor só é aplicada contra reservas que já existiam antes deste
    // lote (ex.: arquivo renomeado), nunca dentro do próprio arquivo.
    const nameKey = `${identityScope}|${normalizeName(name)}|${totalCell.cents ?? 0}`;
    if (!duplicateReason && !sourceMatch && existing.nameEventTotals.has(nameKey)) {
      duplicateReason = 'Mesmo nome, evento e valor já existe no sistema.';
    }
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
    const sourceRaw = buildSourceRaw(row, headerCells, mappedColumns, stayRaw);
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
      sourceRaw,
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

  if (headerCells.length > 0) {
    const extraColumns = headerCells.filter(
      (cell, index) => cell !== '' && !mappedColumns.has(index),
    );
    if (extraColumns.length > 0) {
      warnings.push(
        `Colunas não reconhecidas preservadas apenas para conferência: ${extraColumns.join(', ')}.`,
      );
    }
  }

  return {
    fileName,
    sheetName,
    eventName,
    rows: previewRows,
    skippedRows,
    headerRow,
    headerCells,
    mapping: columns,
    warnings,
  };
}

/**
 * Converte uma linha da pré-visualização no payload aceito pela importação.
 * Centraliza o contrato para que a UI, a sincronização e o script histórico
 * enviem exatamente os mesmos campos (incluindo a proveniência bruta).
 */
export function toImportRowPayload(row: ImportPreviewRow): ImportRowPayload {
  return {
    rowNumber: row.rowNumber,
    sheetName: row.sheetName,
    guestName: row.guestName,
    phone: row.phone,
    bookingCode: row.bookingCode,
    employeeName: row.employeeName,
    stay: row.stay,
    adults: row.adults,
    children: row.children,
    courtesy: row.courtesy,
    totalCents: row.totalCents,
    paidCents: row.paidCents,
    legacyDueCents: row.legacyDueCents,
    notes: row.notes,
    waitlist: row.waitlist,
    flags: row.flags,
    sourceRaw: row.sourceRaw ?? null,
  };
}

export function buildExistingImportIndex(
  reservations: {
    id?: string;
    bookingCode: string;
    guestName: string;
    /** Nome do tipo de evento (ex.: "Natal"). Usado como fallback de escopo. */
    eventName: string;
    /** Id da edição; quando presente, é o escopo correto da identidade. */
    eventId?: string;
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
  /**
   * Valores pagos legados. A planilha não cria pagamentos transacionais, então
   * a comparação financeira usa este mapa (quando existir) no lugar de
   * `reservation.paidCents`, que reflete apenas `payments`.
   */
  legacyFinancials: { reservationId: string; paidCents: number | null }[] = [],
): ExistingImportIndex {
  const legacyPaid = new Map(
    legacyFinancials.map((record) => [record.reservationId, record.paidCents]),
  );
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
    const scope = reservation.eventId ?? reservation.eventName;
    const booking = extractBookingCodes(reservation.bookingCode)[0] ?? '';
    if (booking) index.bookingCodes.add(`${scope}|${booking}`);
    index.nameEventTotals.add(
      `${scope}|${normalizeName(reservation.guestName)}|${reservation.totalCents}`,
    );

    if (
      reservation.source !== 'import' ||
      !reservation.sourceFile ||
      !reservation.sourceSheet
    ) {
      continue;
    }

    const legacyKey = reservation.id ?? '';
    const snapshot = sourceSnapshotFromReservation({
      ...reservation,
      sourceFile: reservation.sourceFile,
      sourceSheet: reservation.sourceSheet,
      paidCents: legacyPaid.has(legacyKey)
        ? legacyPaid.get(legacyKey) ?? null
        : reservation.paidCents ?? null,
    });

    if (booking) {
      const key = sourceBookingKey(
        scope,
        reservation.sourceFile,
        reservation.sourceSheet,
        booking,
      );
      index.sourceBookingCodes.add(key);
      index.sourceReservations.set(key, snapshot);
    }

    if (reservation.sourceRow !== null && reservation.sourceRow !== undefined) {
      const rowKey = sourceRowKey(
        scope,
        reservation.sourceFile,
        reservation.sourceSheet,
        reservation.sourceRow,
        reservation.guestName,
      );
      index.sourceRows.add(rowKey);
      index.sourceReservations.set(rowKey, snapshot);
      index.sourceRowPositions.set(
        sourcePositionKey(
          scope,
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
