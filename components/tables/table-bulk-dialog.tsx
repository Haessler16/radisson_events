'use client';

import { useMemo, useState } from 'react';
import { Loader2, Minus, Plus, Users } from 'lucide-react';
import type { TableMapTableDTO } from '@/lib/application/tables/dto';
import { MAX_TABLE_NUMBER, type TableType } from '@/lib/domain/tables';
import { planAutoLayout } from '@/lib/ui/table-view-model';
import { Modal } from '../ui/modal';
import { ErrorBanner } from '../ui/feedback';

export type BulkTableCreateInput = {
  tableNumber: number;
  tableType: TableType;
  capacity: number;
  positionX: number;
  positionY: number;
  rotation: number;
};

const BULK_ROWS = [
  { key: 'two', tableType: 'two', capacity: 2, label: '2 lugares', hint: 'Mesa compacta' },
  { key: 'four', tableType: 'four', capacity: 4, label: '4 lugares', hint: 'Mesa padrão' },
  { key: 'large6', tableType: 'large', capacity: 6, label: 'Grande · 6 lugares', hint: 'Mesa grande' },
  { key: 'large8', tableType: 'large', capacity: 8, label: 'Grande · 8 lugares', hint: 'Mesa grande' },
] as const;

type BulkRowKey = (typeof BULK_ROWS)[number]['key'];
type CountInputs = Record<BulkRowKey, string>;

const MAX_BULK_TABLES = 200;

function parseCount(value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.min(MAX_BULK_TABLES, Math.trunc(parsed)));
}

export function TableBulkDialog({
  nextNumber,
  existingNumbers,
  activeTables,
  onClose,
  onSubmit,
  onSwitchToSingle,
}: {
  nextNumber: number;
  existingNumbers: number[];
  activeTables: TableMapTableDTO[];
  onClose: () => void;
  onSubmit: (tables: BulkTableCreateInput[]) => Promise<void>;
  onSwitchToSingle: () => void;
}) {
  const [counts, setCounts] = useState<CountInputs>({
    two: '0',
    four: '0',
    large6: '0',
    large8: '0',
  });
  const [startInput, setStartInput] = useState(
    String(Math.min(MAX_TABLE_NUMBER, Math.max(1, nextNumber))),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const totalCount = BULK_ROWS.reduce((total, row) => total + parseCount(counts[row.key]), 0);

  const plan = useMemo(() => {
    if (totalCount === 0) {
      return { tables: [] as BulkTableCreateInput[], groups: [], totalSeats: 0, error: '' };
    }
    if (totalCount > MAX_BULK_TABLES) {
      return {
        tables: [] as BulkTableCreateInput[],
        groups: [],
        totalSeats: 0,
        error: `É possível criar no máximo ${MAX_BULK_TABLES} mesas por vez.`,
      };
    }
    const startNumber = Number(startInput);
    if (!Number.isInteger(startNumber) || startNumber < 1 || startNumber > MAX_TABLE_NUMBER) {
      return {
        tables: [] as BulkTableCreateInput[],
        groups: [],
        totalSeats: 0,
        error: 'Informe um número inicial inteiro entre 1 e 9999.',
      };
    }

    const usedNumbers = new Set(existingNumbers);
    const drafts: Array<{
      tableNumber: number;
      tableType: TableType;
      capacity: number;
      rotation: number;
    }> = [];
    const groups: Array<{
      key: BulkRowKey;
      label: string;
      count: number;
      firstNumber: number;
      lastNumber: number;
    }> = [];
    let cursor = startNumber;

    for (const row of BULK_ROWS) {
      const count = parseCount(counts[row.key]);
      if (count === 0) continue;
      let firstNumber = 0;
      let lastNumber = 0;
      for (let index = 0; index < count; index += 1) {
        while (usedNumbers.has(cursor)) cursor += 1;
        if (cursor > MAX_TABLE_NUMBER) {
          return {
            tables: [] as BulkTableCreateInput[],
            groups: [],
            totalSeats: 0,
            error: 'Não há números de mesa disponíveis suficientes até 9999.',
          };
        }
        usedNumbers.add(cursor);
        if (firstNumber === 0) firstNumber = cursor;
        lastNumber = cursor;
        drafts.push({
          tableNumber: cursor,
          tableType: row.tableType,
          capacity: row.capacity,
          rotation: 0,
        });
        cursor += 1;
      }
      groups.push({ key: row.key, label: row.label, count, firstNumber, lastNumber });
    }

    const pseudoTables = [
      ...activeTables.map((table) => ({
        id: table.id,
        tableNumber: table.tableNumber,
        active: true,
        rotation: table.rotation,
      })),
      ...drafts.map((draft, index) => ({
        id: `__bulk_${index}__`,
        tableNumber: draft.tableNumber,
        active: true,
        rotation: 0,
      })),
    ];
    const layout = planAutoLayout(pseudoTables);
    const layoutById = new Map(layout.map((item) => [item.tableId, item]));
    const tables: BulkTableCreateInput[] = drafts.map((draft, index) => {
      const position = layoutById.get(`__bulk_${index}__`);
      return {
        ...draft,
        positionX: position?.positionX ?? 0.5,
        positionY: position?.positionY ?? 0.5,
      };
    });
    return {
      tables,
      groups,
      totalSeats: drafts.reduce((total, draft) => total + draft.capacity, 0),
      error: '',
    };
  }, [activeTables, counts, existingNumbers, startInput, totalCount]);

  function updateCount(key: BulkRowKey, delta: number) {
    setError('');
    setCounts((current) => ({
      ...current,
      [key]: String(Math.max(0, Math.min(MAX_BULK_TABLES, parseCount(current[key]) + delta))),
    }));
  }

  function changeCount(key: BulkRowKey, value: string) {
    setError('');
    setCounts((current) => ({
      ...current,
      [key]: value.replace(/[^\d]/g, ''),
    }));
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    if (totalCount === 0) {
      setError('Informe a quantidade de pelo menos um tipo de mesa.');
      return;
    }
    if (plan.error) {
      setError(plan.error);
      return;
    }
    if (plan.tables.length === 0) {
      setError('Não foi possível montar as mesas para criação.');
      return;
    }
    setBusy(true);
    try {
      await onSubmit(plan.tables);
      onClose();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível criar as mesas.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Adicionar mesas"
      eyebrow="CRIAÇÃO EM LOTE"
      subtitle="Defina quantas mesas de cada tipo serão criadas nesta edição. Os números são sequenciais e ignoram números já usados."
      onClose={() => {
        if (!busy) onClose();
      }}
      maxWidth="max-w-[640px]"
      footer={
        <>
          {error && <ErrorBanner className="w-full" message={error} />}
          <button
            type="button"
            className="btn-quiet mr-auto"
            onClick={onSwitchToSingle}
            disabled={busy}
          >
            Adicionar uma mesa
          </button>
          <button type="button" className="btn-quiet" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button
            type="submit"
            form="table-bulk-form"
            className="btn-primary flex items-center justify-center gap-2"
            disabled={busy || totalCount === 0 || Boolean(plan.error)}
            aria-busy={busy}
          >
            {busy && <Loader2 size={16} className="animate-spin" />}
            {busy
              ? 'Criando...'
              : totalCount > 0
                ? `Criar ${totalCount} mesa(s)`
                : 'Criar mesas'}
          </button>
        </>
      }
    >
      <form id="table-bulk-form" onSubmit={submit} noValidate className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {BULK_ROWS.map((row) => {
            const count = parseCount(counts[row.key]);
            return (
              <div key={row.key} className="rounded-xl border border-line p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold">{row.label}</div>
                    <div className="mt-0.5 text-[10px] text-faint">{row.hint}</div>
                  </div>
                  <Users size={15} className="shrink-0 text-faint" aria-hidden />
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    className="btn-quiet !p-2"
                    onClick={() => updateCount(row.key, -1)}
                    disabled={busy || count <= 0}
                    aria-label={`Diminuir mesas de ${row.label}`}
                  >
                    <Minus size={14} />
                  </button>
                  <input
                    className="field !w-20 text-center"
                    type="number"
                    min={0}
                    max={MAX_BULK_TABLES}
                    inputMode="numeric"
                    value={counts[row.key]}
                    onChange={(event) => changeCount(row.key, event.target.value)}
                    disabled={busy}
                    aria-label={`Quantidade de mesas de ${row.label}`}
                  />
                  <button
                    type="button"
                    className="btn-quiet !p-2"
                    onClick={() => updateCount(row.key, 1)}
                    disabled={busy || count >= MAX_BULK_TABLES}
                    aria-label={`Aumentar mesas de ${row.label}`}
                  >
                    <Plus size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div>
          <label className="mb-2 block text-xs font-semibold" htmlFor="table-bulk-start">
            Número inicial
          </label>
          <input
            id="table-bulk-start"
            className="field !w-40"
            type="number"
            min={1}
            max={MAX_TABLE_NUMBER}
            inputMode="numeric"
            value={startInput}
            onChange={(event) => {
              setError('');
              setStartInput(event.target.value);
            }}
            disabled={busy}
          />
          <p className="mt-1 text-[10px] text-faint">
            A partir daqui as mesas recebem números consecutivos. Números já cadastrados são
            pulados automaticamente.
          </p>
        </div>

        {totalCount > 0 && !plan.error && (
          <div className="rounded-xl border border-line bg-surface-soft p-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              <span className="font-semibold">{totalCount} mesa(s)</span>
              <span className="text-muted">{plan.totalSeats} lugar(es) no total</span>
            </div>
            <ul className="mt-2 space-y-1 text-[11px] text-muted">
              {plan.groups.map((group) => (
                <li key={group.key}>
                  <span className="font-semibold text-ink-soft">{group.label}:</span>{' '}
                  {group.count === 1
                    ? `mesa ${group.firstNumber}`
                    : `mesas ${group.firstNumber}–${group.lastNumber}`}{' '}
                  ({group.count})
                </li>
              ))}
            </ul>
          </div>
        )}
      </form>
    </Modal>
  );
}
