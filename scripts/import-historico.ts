/**
 * Importa os resultados históricos de Natal 2025 e Réveillon 2025.
 *
 * Uso:
 *   npm run import:historico            # simulação (não grava)
 *   npm run import:historico -- --apply # grava no store configurado
 *
 * Store:
 *   - `--local` ou `DATA_FILE` definido  -> JSON local
 *   - `SUPABASE_SERVICE_ROLE_KEY`        -> Supabase (papel de sistema)
 *   - nenhum dos dois                    -> JSON local
 *
 * O script nunca executa importação parcial: se uma linha estiver bloqueada
 * por conflito financeiro, ela é reportada e o restante segue o mesmo contrato
 * do commitImport (conflitos não são gravados).
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { buildExistingImportIndex, parseImportSheet, toImportRowPayload } from '../lib/import/parse.ts';
import { getServiceRoleConfig } from '../lib/supabase/rest.ts';
import { SupabaseStore } from '../lib/supabase/store.ts';
import { JsonStore } from '../lib/store/json-store.ts';
import type { DataStore } from '../lib/store/types.ts';
import type { Actor, ImportCommitResult } from '../lib/domain/types.ts';

const FILES = [
  {
    slug: 'natal-2025',
    file: 'docs/radisson_events_historico_opencode/docs/RESERVAS NATAL 2025-RHC-RECEPCAO10.xlsx',
  },
  {
    slug: 'reveillon-2025',
    file: 'docs/radisson_events_historico_opencode/docs/RESERVAS REVEILLON 2025.xlsx',
  },
];

const apply = process.argv.includes('--apply');
const useLocal = process.argv.includes('--local') || Boolean(process.env.DATA_FILE);

function createStore(): DataStore {
  if (useLocal) return new JsonStore();
  const serviceRole = getServiceRoleConfig();
  if (serviceRole) return new SupabaseStore(serviceRole);
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (supabaseUrl) {
    throw new Error(
      'Supabase configurado, mas SUPABASE_SERVICE_ROLE_KEY não está definida. Recusando usar credencial de usuário no script.',
    );
  }
  return new JsonStore();
}

/** UUID estável a partir do evento + hash do arquivo (replay idempotente). */
function deterministicUuid(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex').slice(0, 32).split('');
  hex[12] = '4';
  hex[16] = '8';
  const value = hex.join('');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

function money(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function printResult(name: string, result: ImportCommitResult) {
  console.log(`  importadas: ${result.imported}`);
  console.log(`  atualizadas: ${result.updated}`);
  console.log(`  sem alterações: ${result.unchanged}`);
  console.log(`  duplicadas: ${result.duplicates.length}`);
  console.log(`  conflitos: ${result.conflicts.length}`);
  for (const conflict of result.conflicts.slice(0, 20)) {
    console.log(`    conflito linha ${conflict.rowNumber}: ${conflict.reason}`);
  }
  console.log(`  lote: ${result.batchId}${result.replayed ? ' (replay)' : ''} — ${name}`);
}

async function main() {
  const store = createStore();
  const snapshot = await store.snapshot();
  const actorEmployee = snapshot.employees.find((employee) => employee.active);
  const actor: Actor = {
    userId: null,
    employeeId: actorEmployee?.id ?? null,
    label: actorEmployee?.name ?? 'Importação histórica',
  };

  console.log(apply ? 'Modo: GRAVAR' : 'Modo: simulação (use --apply para gravar)');
  console.log(`Store: ${useLocal ? 'JSON local' : store.kind}`);
  console.log(`Operador: ${actor.label}`);
  console.log('');

  const index = buildExistingImportIndex(
    snapshot.reservations,
    snapshot.employees,
    snapshot.legacyFinancials,
  );

  for (const target of FILES) {
    const fileName = path.basename(target.file);
    const absolute = path.join(process.cwd(), target.file);
    console.log(`== ${fileName}`);

    const data = await fs.readFile(absolute);
    const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    const fileHash = createHash('sha256').update(data).digest('hex');

    const event = snapshot.events.find((item) => item.slug === target.slug);
    if (!event) {
      throw new Error(
        `Edição ${target.slug} não encontrada. Aplique as migrations 0005+ antes de importar.`,
      );
    }
    if (event.status !== 'archived') {
      throw new Error(
        `Edição ${target.slug} está com status "${event.status}". A importação histórica exige "archived".`,
      );
    }

    const preview = parseImportSheet(bytes, fileName, index, {
      eventName: event.name,
      eventId: event.id,
      adultPriceCents: event.adultPriceCents,
      childPriceCents: event.childPriceCents,
      isHistoricalImport: true,
    });

    const rows = preview.rows.filter(
      (row) => row.selected && (row.action === 'create' || row.action === 'update'),
    );
    const totals = preview.rows.reduce(
      (accumulator, row) => {
        accumulator.total += row.totalCents;
        accumulator.adults += row.adults;
        accumulator.children += row.children;
        accumulator.courtesy += row.courtesy;
        accumulator.paid += row.paidCents ?? 0;
        accumulator.due += row.legacyDueCents ?? 0;
        return accumulator;
      },
      { total: 0, adults: 0, children: 0, courtesy: 0, paid: 0, due: 0 },
    );

    console.log(
      `  linhas: ${preview.rows.length} (selecionáveis: ${rows.length}, ignoradas: ${preview.skippedRows})`,
    );
    console.log(
      `  hóspedes: ${totals.adults} adultos, ${totals.children} crianças pagantes, ${totals.courtesy} cortesias`,
    );
    console.log(
      `  financeiro da planilha: total ${money(totals.total)}, pago ${money(
        totals.paid,
      )}, a cobrar ${money(totals.due)}`,
    );
    const flagged = preview.rows.filter((row) => row.flags.length > 0);
    console.log(`  linhas com flags de qualidade: ${flagged.length}`);
    for (const row of flagged.slice(0, 8)) {
      console.log(`    linha ${row.rowNumber} ${row.guestName || '(sem nome)'}: ${row.flags.join(', ')}`);
    }
    if (flagged.length > 8) console.log(`    ... e ${flagged.length - 8} outra(s)`);

    const idempotencyKey = deterministicUuid(`${event.id}|${fileHash}`);
    const payload = {
      fileName,
      eventId: event.id,
      isHistoricalImport: true,
      idempotencyKey,
      rows: rows.map(toImportRowPayload),
      skippedRows: preview.skippedRows + (preview.rows.length - rows.length),
      reviewRows: preview.rows.filter((row) => row.severity === 'review').length,
      errors: preview.rows
        .filter((row) => row.severity === 'error')
        .map((row) => `Linha ${row.rowNumber}: ${row.issues.map((issue) => issue.message).join(' ')}`),
    };

    if (!apply) {
      console.log('  simulação concluída (nada gravado)\n');
      continue;
    }

    const result = await store.commitImport(payload, actor);
    printResult(fileName, result);
    console.log('');
  }

  if (!apply) {
    console.log('Nenhum dado foi gravado. Rode com --apply para confirmar.');
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
