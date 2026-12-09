'use client';

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  RotateCcw,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import { useApp } from '@/components/app-provider';
import { PageHeader } from '@/components/ui/page-header';
import { LoadingState } from '@/components/ui/feedback';
import {
  buildExistingImportIndex,
  MAX_IMPORT_FILE_BYTES,
  parseImportSheet,
  previewSummary,
  type ImportPreview,
  type ImportPreviewRow,
} from '@/lib/import/parse';
import { escapeCsvCell, safeDownloadFileName } from '@/lib/security/sanitize';
import type { ImportCommitResult, ImportRowAction } from '@/lib/domain/types';
import { formatMoney } from '@/lib/domain/pricing';

type RowStatus = ImportRowAction | 'error';
type Filter = 'all' | RowStatus;
type CommitResponse = { result: ImportCommitResult };

const STATUS_LABEL: Record<RowStatus, string> = {
  create: 'Nova',
  update: 'Atualizar',
  unchanged: 'Sem alterações',
  duplicate: 'Duplicado',
  conflict: 'Revisar',
  error: 'Erro',
};

const STATUS_STYLE: Record<RowStatus, string> = {
  create: 'bg-emerald-50 text-emerald-700',
  update: 'bg-blue-50 text-blue-700',
  unchanged: 'bg-surface-muted text-ink-soft',
  duplicate: 'bg-surface-muted text-ink-soft',
  conflict: 'bg-amber-50 text-amber-800',
  error: 'bg-rose-50 text-rose-700',
};

function rowStatus(row: ImportPreviewRow): RowStatus {
  if (row.severity === 'error') return 'error';
  if (row.action) return row.action;
  if (row.severity === 'duplicate') return 'duplicate';
  if (row.severity === 'review') return 'conflict';
  return 'create';
}

function isSelectable(row: ImportPreviewRow): boolean {
  const status = rowStatus(row);
  return status === 'create' || status === 'update';
}

const MAPPING_FIELDS: { key: string; label: string; required?: boolean }[] = [
  { key: 'name', label: 'Nome / hóspede', required: true },
  { key: 'adults', label: 'Adultos', required: true },
  { key: 'child', label: 'Crianças 7–12' },
  { key: 'courtesy', label: 'Crianças 0–6' },
  { key: 'stay', label: 'Com hospedagem' },
  { key: 'total', label: 'Valor total', required: true },
  { key: 'paid', label: 'Valor pago' },
  { key: 'due', label: 'Valor a cobrar' },
  { key: 'booking', label: 'Observações / reserva' },
  { key: 'contact', label: 'Contato' },
  { key: 'employee', label: 'Reserva feita por' },
];

function columnLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

function issueText(row: ImportPreviewRow): string {
  const error = row.issues.find((issue) => issue.level === 'error');
  if (error) return error.message;
  const warning = row.issues.find((issue) => issue.level === 'warning');
  if (warning) return warning.message;
  const info = row.issues.find((issue) => issue.level === 'info');
  return info?.message ?? '';
}

function downloadCsv(preview: ImportPreview, result: ImportCommitResult | null) {
  const header = [
    'linha',
    'nome',
    'evento',
    'funcionario',
    'adultos',
    'criancas_7_12',
    'cortesias',
    'total_centavos',
    'pago_centavos',
    'saldo_planilha_centavos',
    'situacao',
    'selecionado',
    'observacoes',
    'resultado_importacao',
  ];
  const lines = preview.rows.map((row) => {
    const status = rowStatus(row);
    const duplicate = result?.duplicates.find((item) => item.rowNumber === row.rowNumber);
    const conflict = result?.conflicts.find((item) => item.rowNumber === row.rowNumber);
    const outcome = duplicate
      ? `Duplicado: ${duplicate.reason}`
      : conflict
        ? `Revisar: ${conflict.reason}`
        : result
          ? row.selected
            ? status === 'update'
              ? 'Atualizado'
              : 'Importado'
            : 'Não selecionado'
          : '';
    return [
      row.rowNumber,
      row.guestName,
      preview.eventName,
      row.employeeName,
      row.adults,
      row.children,
      row.courtesy,
      row.totalCents,
      row.paidCents ?? '',
      row.legacyDueCents ?? '',
      STATUS_LABEL[status],
      row.selected ? 'sim' : 'não',
      row.issues.map((issue) => issue.message).join(' | '),
      outcome,
    ]
      // Neutraliza fórmulas (=, +, -, @) para evitar CSV/Excel Formula Injection.
      .map((cell) => escapeCsvCell(cell))
      .join(';');
  });
  const csv = `\uFEFF${header.join(';')}\n${lines.join('\n')}`;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = safeDownloadFileName(
    `relatorio-importacao-${preview.fileName.replace(/\.[^.]+$/, '')}.csv`,
    'relatorio-importacao.csv',
  );
  anchor.click();
  URL.revokeObjectURL(url);
}

export default function ImportPage() {
  const { data, mutate, notify } = useApp();
  const inputRef = useRef<HTMLInputElement>(null);
  const [buffer, setBuffer] = useState<ArrayBuffer | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [eventId, setEventId] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ImportCommitResult | null>(null);
  const [dragging, setDragging] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  // Chave de idempotência: um duplo clique/retry não importa o lote duas vezes.
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  const events = data?.events ?? [];
  const selectedEvent =
    events.find((event) => event.id === eventId) ?? events[0] ?? null;
  const summary = preview ? previewSummary(preview.rows) : null;
  const visibleRows = useMemo(() => {
    if (!preview) return [];
    if (filter === 'all') return preview.rows;
    return preview.rows.filter((row) => rowStatus(row) === filter);
  }, [preview, filter]);

  async function readFile(file: File, overrideEventName?: 'Natal' | 'Réveillon') {
    setError('');
    setResult(null);
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
      setError('Formato não suportado. Envie um arquivo .xlsx, .xls ou .csv.');
      return;
    }
    if (file.size === 0) {
      setError('O arquivo está vazio.');
      return;
    }
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      setError(
        `O arquivo excede o limite de ${Math.round(MAX_IMPORT_FILE_BYTES / 1024 / 1024)} MB.`,
      );
      return;
    }
    // O MIME é apenas uma verificação complementar à extensão e à estrutura
    // real do arquivo (validada no parser).
    const allowedMime = [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel',
      'text/csv',
      'text/plain',
      'application/octet-stream',
      '',
    ];
    if (!allowedMime.includes(file.type)) {
      setError('Tipo de arquivo não permitido. Envie .xlsx, .xls ou .csv.');
      return;
    }
    if (!data) return;
    setIdempotencyKey(crypto.randomUUID());
    try {
      const arrayBuffer = await file.arrayBuffer();
      const index = buildExistingImportIndex(data.reservations, data.employees);
      const parsed = parseImportSheet(arrayBuffer, file.name, index, {
        eventName: overrideEventName,
      });
      setBuffer(arrayBuffer);
      setPreview(parsed);
      setFilter('all');
      setOverrides({});
      const event = events.find((item) => item.name === parsed.eventName) ?? events[0];
      setEventId(event?.id ?? '');
      if (parsed.rows.length === 0) {
        setError('Nenhuma linha de reserva foi reconhecida na primeira aba do arquivo.');
      }
    } catch (readError) {
      setPreview(null);
      setError(
        readError instanceof Error
          ? `Não foi possível ler a planilha: ${readError.message}`
          : 'Não foi possível ler a planilha.',
      );
    }
  }

  async function changeEvent(nextEventId: string) {
    setEventId(nextEventId);
    if (!preview || !buffer) return;
    const event = events.find((item) => item.id === nextEventId);
    if (!event) return;
    try {
      const index = buildExistingImportIndex(data?.reservations ?? [], data?.employees ?? []);
      const parsed = parseImportSheet(buffer, preview.fileName, index, {
        eventName: event.name as 'Natal' | 'Réveillon',
        columnOverrides: overrides,
      });
      setPreview(parsed);
      setFilter('all');
    } catch {
      notify('Não foi possível reaplicar o evento à pré-visualização.', 'error');
    }
  }

  async function applyMapping(nextOverrides: Record<string, number>) {
    setOverrides(nextOverrides);
    if (!buffer || !preview) return;
    try {
      const index = buildExistingImportIndex(data?.reservations ?? [], data?.employees ?? []);
      const parsed = parseImportSheet(buffer, preview.fileName, index, {
        eventName: (selectedEvent?.name as 'Natal' | 'Réveillon') ?? preview.eventName,
        columnOverrides: nextOverrides,
      });
      setPreview(parsed);
      setFilter('all');
      setError('');
    } catch (mappingError) {
      setError(
        mappingError instanceof Error
          ? `Não foi possível aplicar o mapeamento: ${mappingError.message}`
          : 'Não foi possível aplicar o mapeamento.',
      );
    }
  }

  function toggleRow(key: string) {
    setPreview((current) =>
      current
        ? {
            ...current,
            rows: current.rows.map((row) =>
              row.key === key && isSelectable(row)
                ? { ...row, selected: !row.selected }
                : row,
            ),
          }
        : current,
    );
  }

  function selectVisible(selected: boolean) {
    const visibleKeys = new Set(visibleRows.filter(isSelectable).map((row) => row.key));
    setPreview((current) =>
      current
        ? {
            ...current,
            rows: current.rows.map((row) =>
              visibleKeys.has(row.key) ? { ...row, selected } : row,
            ),
          }
        : current,
    );
  }

  async function commit() {
    if (!preview || !selectedEvent) return;
    const rows = preview.rows.filter((row) => row.selected && isSelectable(row));
    if (rows.length === 0) {
      notify(
        'Selecione ao menos uma reserva nova ou uma atualização válida para importar.',
        'error',
      );
      return;
    }
    setBusy(true);
    setError('');
    try {
      const response = await mutate<CommitResponse>('/api/import', 'POST', {
        fileName: preview.fileName,
        eventId: selectedEvent.id,
        idempotencyKey,
        rows: rows.map((row) => ({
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
        })),
        skippedRows: preview.skippedRows + (preview.rows.length - rows.length),
        reviewRows: summary?.review ?? 0,
        errors: preview.rows
          .filter((row) => row.severity === 'error')
          .map((row) => `Linha ${row.rowNumber}: ${issueText(row)}`),
      });
      setResult(response.result);
      // Um novo lote exige nova chave; retries do mesmo lote reutilizam a atual.
      setIdempotencyKey(crypto.randomUUID());
      notify(
        `${response.result.imported} nova(s), ${response.result.updated} atualizada(s), ${
          response.result.unchanged
        } sem alterações, ${response.result.duplicates.length} duplicada(s), ${
          response.result.conflicts.length
        } para revisão.`,
        response.result.imported + response.result.updated > 0 ? 'success' : 'error',
      );
    } catch (commitError) {
      setError(
        commitError instanceof Error ? commitError.message : 'Falha ao confirmar a importação.',
      );
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setBuffer(null);
    setPreview(null);
    setResult(null);
    setError('');
    setFilter('all');
    setOverrides({});
    setIdempotencyKey(crypto.randomUUID());
    if (inputRef.current) inputRef.current.value = '';
  }

  if (!data) {
    return <LoadingState label="Carregando importador..." />;
  }

  return (
    <>
      <PageHeader
        eyebrow="MIGRAÇÃO DE PLANILHAS"
        title="Importar reservas"
        subtitle="Pré-visualização com detecção de duplicidade, validação de valores e relatório de erros antes de confirmar. Totais, pagos e saldos originais são preservados como registros históricos."
        actions={
          preview ? (
            <button className="btn-quiet flex items-center gap-2" onClick={reset}>
              <RotateCcw size={14} /> Nova importação
            </button>
          ) : undefined
        }
      />

      {error && (
        <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800 flex gap-2">
          <XCircle size={15} className="shrink-0 mt-0.5" />
          {error}
        </div>
      )}

      {!preview && (
        <>
          <div
            className={`panel p-6 md:p-10 text-center border-dashed transition ${
              dragging ? 'border-gold bg-surface-raised' : ''
            }`}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              const file = event.dataTransfer.files?.[0];
              if (file) void readFile(file);
            }}
          >
            <span className="h-14 w-14 rounded-2xl bg-surface-soft text-gold inline-flex items-center justify-center">
              <UploadCloud size={24} />
            </span>
            <h2 className="text-lg font-semibold mt-4">Arraste a planilha ou selecione um arquivo</h2>
            <p className="text-xs text-muted mt-2 max-w-xl mx-auto leading-relaxed">
              Aceita .xlsx, .xls e .csv. O evento é detectado pelo nome do arquivo (Réveillon quando
              contém “reveillon”; caso contrário, Natal) e pode ser corrigido antes de confirmar.
            </p>
            <input
              ref={inputRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void readFile(file);
              }}
            />
            <button
              className="btn-primary mt-5 inline-flex items-center gap-2"
              onClick={() => inputRef.current?.click()}
            >
              <FileSpreadsheet size={15} /> Selecionar planilha
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
            <div className="panel p-5">
              <div className="eyebrow">COMO LER A PLANILHA</div>
              <h3 className="font-semibold mt-1">Colunas reconhecidas</h3>
              <ul className="text-xs text-ink-soft mt-3 space-y-2">
                <li>C: Nome · D: Crianças 0–6 · E: Crianças 7–12 · F: Adultos</li>
                <li>G: Com hospedagem · H: Total · I: Valor pago · J: Valor a cobrar</li>
                <li>K: Observações / reserva · L: Contato · M: Reserva feita por</li>
              </ul>
              <p className="text-[10px] text-faint mt-3 leading-relaxed">
                O cabeçalho é detectado automaticamente. Se não for encontrado, usa-se o mapeamento
                padrão acima.
              </p>
            </div>
            <div className="panel p-5">
              <div className="eyebrow">TRATAMENTO DE DADOS</div>
              <h3 className="font-semibold mt-1">Nada é assumido em silêncio</h3>
              <ul className="text-xs text-ink-soft mt-3 space-y-2">
                <li>Campo de pagamento vazio ou “aguardando pgto” vira pendência de revisão.</li>
                <li>Total em branco bloqueia a importação daquela linha.</li>
                <li>Duplicidades por número de reserva ou nome + evento + valor são sinalizadas.</li>
                <li>Linhas de total e cabeçalhos de lista de espera são reconhecidos.</li>
              </ul>
            </div>
          </div>
        </>
      )}

      {preview && summary && (
        <>
          <div className="panel p-4 mb-4 grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="text-[10px] font-semibold text-muted block mb-1.5">
                Evento de destino
              </label>
              <select
                className="field"
                value={selectedEvent?.id ?? ''}
                onChange={(event) => void changeEvent(event.target.value)}
              >
                {events.map((event) => (
                  <option key={event.id} value={event.id}>
                    {event.name} · {event.slug}
                  </option>
                ))}
              </select>
              <p className="text-[10px] text-faint mt-1.5">
                Detectado no arquivo: <b>{preview.eventName}</b>
              </p>
            </div>
            <div className="text-[10px] text-faint self-end pb-1 leading-relaxed">
              Linhas sem funcionário ficam sem vínculo (não são atribuídas a ninguém por
              suposição). Nomes fora do cadastro são sinalizados para revisão manual.
            </div>
          </div>

          <details className="panel p-4 mb-4">
            <summary className="cursor-pointer text-xs font-semibold text-ink-soft flex flex-wrap items-center justify-between gap-2">
              <span>Mapeamento de colunas</span>
              <span className="text-[10px] font-normal text-faint">
                {preview.headerRow === null
                  ? 'Cabeçalho não detectado · usando colunas C–M'
                  : `Cabeçalho detectado na linha ${preview.headerRow + 1}`}
              </span>
            </summary>
            <p className="text-[10px] text-faint mt-3 leading-relaxed">
              O mapeamento foi aplicado automaticamente pelos títulos. Se a planilha tiver outro
              layout, ajuste as colunas abaixo — a pré-visualização é recalculada na hora.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mt-3">
              {MAPPING_FIELDS.map((field) => (
                <div key={field.key}>
                  <label className="text-[10px] font-semibold text-muted block mb-1">
                    {field.label} {field.required && <span className="text-rose-600">*</span>}
                  </label>
                  <select
                    className="field !py-2 text-xs"
                    value={preview.mapping[field.key] ?? -1}
                    onChange={(event) =>
                      void applyMapping({
                        ...overrides,
                        [field.key]: Number(event.target.value),
                      })
                    }
                  >
                    <option value={-1}>Não mapeada</option>
                    {(preview.headerCells.length > 0
                      ? preview.headerCells
                      : Array.from({ length: 13 }, () => '')
                    ).map((cell, index) => (
                      <option key={`${field.key}-${index}`} value={index}>
                        {columnLetter(index)} · {cell || '(vazia)'}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
            {Object.keys(overrides).length > 0 && (
              <button
                className="btn-quiet mt-3 !py-2 text-xs"
                onClick={() => void applyMapping({})}
              >
                Restaurar mapeamento automático
              </button>
            )}
          </details>

          <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3 mb-4">
            {[
              { label: 'Linhas', value: summary.total },
              { label: 'Selecionadas', value: summary.selected },
              { label: 'Novas', value: summary.create },
              { label: 'Atualizar', value: summary.update },
              { label: 'Sem alterações', value: summary.unchanged },
              { label: 'Duplicadas', value: summary.duplicate },
              { label: 'Revisar', value: summary.conflict },
              { label: 'Erros', value: summary.error },
            ].map((item) => (
              <div className="panel p-3" key={item.label}>
                <div className="text-[10px] text-muted">{item.label}</div>
                <div className="text-xl font-semibold mt-1">{item.value}</div>
              </div>
            ))}
          </div>

          {preview.warnings.length > 0 && (
            <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 space-y-1">
              {preview.warnings.map((warning) => (
                <div key={warning} className="flex gap-2">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" /> {warning}
                </div>
              ))}
            </div>
          )}

          <div className="panel overflow-hidden mb-4">
            <div className="p-4 flex flex-wrap gap-2 items-center justify-between border-b border-line">
              <div className="flex flex-wrap gap-1">
                {(
                  ['all', 'create', 'update', 'unchanged', 'duplicate', 'conflict', 'error'] as Filter[]
                ).map((value) => (
                  <button
                    key={value}
                    className={`rounded-full px-3 py-1.5 text-[11px] border ${
                      filter === value
                        ? 'bg-gold text-on-accent border-gold'
                        : 'bg-surface text-ink-soft border-line-strong'
                    }`}
                    onClick={() => setFilter(value)}
                  >
                    {value === 'all' ? 'Todas' : STATUS_LABEL[value]}
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                <button className="btn-quiet !py-2 text-xs" onClick={() => selectVisible(true)}>
                  Selecionar visíveis
                </button>
                <button className="btn-quiet !py-2 text-xs" onClick={() => selectVisible(false)}>
                  Limpar seleção
                </button>
              </div>
            </div>

            <div className="table-wrap max-h-[520px]">
              <table className="!min-w-[1040px]">
                <thead className="sticky top-0 bg-surface z-10">
                  <tr>
                    <th className="w-10"> </th>
                    <th>Linha</th>
                    <th>Hóspede</th>
                    <th>Convidados</th>
                    <th>Total</th>
                    <th>Pago</th>
                    <th>Saldo</th>
                    <th>Responsável</th>
                    <th>Situação</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="text-center text-faint py-8">
                        Nenhuma linha neste filtro.
                      </td>
                    </tr>
                  ) : (
                    visibleRows.map((row) => (
                      <tr key={row.key} className={row.selected ? '' : 'opacity-60'}>
                        <td>
                          <input
                            type="checkbox"
                            checked={row.selected}
                            disabled={!isSelectable(row)}
                            onChange={() => toggleRow(row.key)}
                            aria-label={`Selecionar linha ${row.rowNumber} — ${row.guestName}`}
                          />
                        </td>
                        <td className="text-faint">{row.rowNumber}</td>
                        <td>
                          <div className="font-semibold">{row.guestName}</div>
                          <div className="text-[10px] text-faint">
                            {row.bookingCode || row.phone || 'sem contato'} ·{' '}
                            {row.waitlist ? 'lista de espera' : preview.sheetName}
                          </div>
                        </td>
                        <td className="whitespace-nowrap">
                          {row.adults} ad. · {row.children} cr. · {row.courtesy} cort.
                        </td>
                        <td className="font-semibold whitespace-nowrap">
                          {formatMoney(row.totalCents)}
                        </td>
                        <td className="whitespace-nowrap">
                          {row.paidCents === null ? (
                            <span className="text-amber-700">em branco</span>
                          ) : (
                            formatMoney(row.paidCents)
                          )}
                        </td>
                        <td className="whitespace-nowrap">
                          {row.legacyDueCents === null ? '—' : formatMoney(row.legacyDueCents)}
                        </td>
                        <td>{row.employeeName || 'Sem responsável'}</td>
                        <td className="max-w-[280px]">
                          <span className={`pill ${STATUS_STYLE[rowStatus(row)]}`}>
                            {STATUS_LABEL[rowStatus(row)]}
                          </span>
                          {row.issues.length > 0 && (
                            <div className="text-[10px] text-muted mt-1 leading-relaxed">
                              {issueText(row)}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="p-4 border-t border-line flex flex-wrap gap-2 justify-between items-center">
              <span className="text-xs text-muted">
                {summary.selected} de {summary.total} linhas selecionadas · {preview.skippedRows}{' '}
                linha(s) ignorada(s) como total/cabeçalho
              </span>
              <button
                className="btn-primary flex items-center gap-2"
                onClick={() => void commit()}
                disabled={busy || summary.selected === 0}
              >
                {busy ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                Confirmar importação ({summary.selected})
              </button>
            </div>
          </div>

          {result && (
            <div className="panel p-5 mb-4 border-emerald-200">
              <div className="flex flex-wrap justify-between gap-3 items-start">
                <div>
                  <div className="eyebrow">RELATÓRIO DE IMPORTAÇÃO</div>
                  <h3 className="font-semibold mt-1 flex items-center gap-2">
                    <CheckCircle2 size={17} className="text-emerald-600" />
                    Importação concluída
                  </h3>
                  <p className="text-xs text-muted mt-1">
                    {result.imported} nova(s) · {result.updated} atualizada(s) ·{' '}
                    {result.unchanged} sem alterações · {result.duplicates.length} duplicada(s) ·{' '}
                    {result.conflicts.length} para revisão · lote {result.batchId.slice(0, 8)}
                  </p>
                  {result.createdEmployees.length > 0 && (
                    <p className="text-xs text-muted mt-1">
                      Funcionários criados: {result.createdEmployees.join(', ')}.
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    className="btn-quiet flex items-center gap-2"
                    onClick={() => downloadCsv(preview, result)}
                  >
                    <Download size={14} /> Baixar relatório
                  </button>
                  <Link href="/reservas" className="btn-primary flex items-center gap-2">
                    Ver reservas <ArrowRight size={14} />
                  </Link>
                </div>
              </div>
              {result.conflicts.length > 0 && (
                <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
                  <div className="font-semibold mb-1">
                    Revisão manual necessária — nenhum valor financeiro foi alterado
                  </div>
                  <ul className="space-y-1">
                    {result.conflicts.map((conflict) => (
                      <li key={`${conflict.rowNumber}-${conflict.guestName}`}>
                        Linha {conflict.rowNumber} — {conflict.guestName}: {conflict.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {result.duplicates.length > 0 && (
                <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  <div className="font-semibold mb-1">Linhas não importadas por duplicidade</div>
                  <ul className="space-y-1">
                    {result.duplicates.map((duplicate) => (
                      <li key={`${duplicate.rowNumber}-${duplicate.guestName}`}>
                        Linha {duplicate.rowNumber} — {duplicate.guestName}: {duplicate.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          <div className="panel p-5">
            <div className="flex flex-wrap justify-between gap-2 items-start">
              <div>
                <div className="eyebrow">HISTÓRICO</div>
                <h3 className="font-semibold mt-1">Últimas importações</h3>
              </div>
              <span className="text-[10px] text-faint">Lotes registrados no banco</span>
            </div>
            <div className="mt-4 space-y-2">
              {data.importBatches.slice(0, 6).map((batch) => (
                <div
                  key={batch.id}
                  className="flex flex-wrap justify-between gap-2 rounded-lg border border-line px-3 py-2.5 text-xs"
                >
                  <div>
                    <div className="font-semibold">{batch.fileName}</div>
                    <div className="text-[10px] text-faint mt-0.5">
                      {new Date(batch.createdAt).toLocaleString('pt-BR')} · {batch.importedRows}{' '}
                      importadas de {batch.totalRows}
                      {batch.reviewRows ? ` · ${batch.reviewRows} para revisar` : ''}
                    </div>
                  </div>
                  <span className="pill bg-surface-soft text-gold">
                    {batch.skippedRows} ignorada(s)
                  </span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </>
  );
}
