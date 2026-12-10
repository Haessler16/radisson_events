import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildExistingImportIndex,
  parseImportSheet,
  type ImportPreview,
} from '../lib/import/parse.ts';
import { JsonStore } from '../lib/store/json-store.ts';

const EMPLOYEES = [
  'Amanda',
  'Bruna',
  'Caio',
  'Gabriel',
  'Guilherme',
  'Leandro',
  'José Maria',
].map((name) => ({ name }));

const NATAL_FILE = 'RESERVAS NATAL 2026.xlsx';
const REVEILLON_FILE = 'RESERVAS REVEILLON 2026.xlsx';

function missingFixture(fileName: string): string | false {
  if (existsSync(path.join(process.cwd(), fileName))) return false;
  return `fixture ausente: ${fileName} — adicione o arquivo na raiz do projeto para executar este teste`;
}

async function loadSheet(fileName: string): Promise<ArrayBuffer> {
  const data = await fs.readFile(path.join(process.cwd(), fileName));
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

function totals(preview: ImportPreview) {
  return preview.rows.reduce(
    (accumulator, row) => {
      accumulator.total += row.totalCents;
      accumulator.adults += row.adults;
      accumulator.children += row.children;
      accumulator.courtesy += row.courtesy;
      return accumulator;
    },
    { total: 0, adults: 0, children: 0, courtesy: 0 },
  );
}

test(
  'importa as 7 reservas reais do Natal com totais históricos',
  { skip: missingFixture(NATAL_FILE) },
  async () => {
  const fileName = NATAL_FILE;
  const preview = parseImportSheet(
    await loadSheet(fileName),
    fileName,
    buildExistingImportIndex([], EMPLOYEES),
  );

  assert.equal(preview.rows.length, 7);
  assert.deepEqual(totals(preview), {
    total: 2_608_179,
    adults: 26,
    children: 5,
    courtesy: 3,
  });
  assert.equal(
    preview.rows.reduce((sum, row) => sum + (row.paidCents ?? 0), 0),
    1_159_137,
  );
  assert.ok(preview.rows.every((row) => row.severity !== 'error'));

  const semFuncionario = preview.rows.find((row) => row.guestName === 'Jose´Maria Anson');
  assert.ok(semFuncionario);
  assert.equal(semFuncionario.employeeName, '');
  assert.ok(semFuncionario.flags.includes('funcionario_vazio'));
  assert.equal(semFuncionario.legacyDueCents, null);

  const caio = preview.rows.find((row) => row.guestName === 'ISMAR SCHMIDIT');
  assert.equal(caio?.employeeName, 'Caio');

  assert.ok(
    preview.rows.every((row) => !/lista de espera/i.test(row.guestName)),
    'cabeçalho de lista de espera não pode virar reserva',
  );
  },
);

test(
  'importa as 7 reservas reais do Réveillon e ignora cancelamento',
  { skip: missingFixture(REVEILLON_FILE) },
  async () => {
  const fileName = REVEILLON_FILE;
  const preview = parseImportSheet(
    await loadSheet(fileName),
    fileName,
    buildExistingImportIndex([], EMPLOYEES),
  );

  assert.equal(preview.rows.length, 7);
  assert.deepEqual(totals(preview), {
    total: 1_579_050,
    adults: 14,
    children: 1,
    courtesy: 1,
  });
  assert.ok(
    preview.rows.every((row) => !/cancelou/i.test(row.guestName)),
    'registro de cancelamento não pode virar reserva',
  );

  const multiplos = preview.rows.find((row) => row.guestName === 'José Maria Anson');
  assert.ok(multiplos);
  assert.equal(multiplos.bookingCode, '');
  assert.ok(multiplos.flags.includes('multiplos_codigos_reserva'));
  assert.equal(multiplos.legacyDueCents, null);
  assert.ok(multiplos.flags.includes('saldo_texto'));

  const gabriel = preview.rows.find((row) => row.guestName === 'Antonio Hamada');
  assert.equal(gabriel?.employeeName, 'Gabriel');

  const leandro = preview.rows.find((row) => row.guestName === 'Reinaldo Bento Lima');
  assert.equal(leandro?.employeeName, 'Leandro');

  const divergent = preview.rows.find((row) => row.guestName === 'Sarah Sztulman');
  assert.ok(divergent?.flags.includes('saldo_divergente'));
  assert.equal(divergent?.legacyDueCents, 108_900);
  },
);

test('importação histórica: funcionário ausente fica nulo e reexecução não duplica', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-real-'));
  process.env.DATA_FILE = path.join(directory, 'db.json');
  try {
    const store = new JsonStore();
    const snapshot = await store.snapshot();
    const natal = snapshot.events.find((event) => event.name === 'Natal');
    const actorEmployee = snapshot.employees.find((employee) => employee.name === 'Leandro');
    assert.ok(natal && actorEmployee);
    const actor = { employeeId: actorEmployee.id, label: actorEmployee.name };
    const row = {
      rowNumber: 7,
      sheetName: 'Plan1',
      guestName: 'Jose´Maria Anson',
      phone: '',
      bookingCode: '',
      employeeName: '',
      stay: true,
      adults: 4,
      children: 0,
      courtesy: 1,
      totalCents: 403425,
      paidCents: null,
      legacyDueCents: null,
      notes: '',
      waitlist: false,
      flags: ['funcionario_vazio'],
    };

    const first = await store.commitImport(
      {
        fileName: 'RESERVAS NATAL 2026.xlsx',
        eventId: natal.id,
        rows: [row],
        skippedRows: 2,
        reviewRows: 1,
        errors: [],
      },
      actor,
    );
    assert.equal(first.imported, 1);
    assert.equal(first.createdEmployees.length, 0);

    const imported = (await store.snapshot()).reservations.find(
      (reservation) => reservation.guestName === 'Jose´Maria Anson',
    );
    assert.ok(imported);
    assert.equal(imported.employeeId, null);
    assert.equal(imported.employeeName, 'Não informado');
    assert.equal(imported.paidCents, 0);

    // Mesma origem, mesmo com código/nome alterados, não pode duplicar.
    const second = await store.commitImport(
      {
        fileName: 'RESERVAS NATAL 2026.xlsx',
        eventId: natal.id,
        rows: [{ ...row, bookingCode: '99999999', guestName: 'Jose Maria Anson' }],
        skippedRows: 0,
        reviewRows: 0,
        errors: [],
      },
      actor,
    );
    assert.equal(second.imported, 0);
    assert.equal(second.duplicates.length, 1);
    const count = (await store.snapshot()).reservations.filter(
      (reservation) => reservation.sourceFile === 'RESERVAS NATAL 2026.xlsx',
    ).length;
    assert.equal(count, 1);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.DATA_FILE;
  }
});
