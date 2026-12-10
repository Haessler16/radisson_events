import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildExistingImportIndex,
  parseImportSheet,
  toImportRowPayload,
  type ImportPreview,
} from '../lib/import/parse.ts';
import { JsonStore } from '../lib/store/json-store.ts';
import type { ImportRowPayload } from '../lib/domain/types.ts';

const DIR = 'docs/radisson_events_historico_opencode/docs';
const NATAL_FILE = 'RESERVAS NATAL 2025-RHC-RECEPCAO10.xlsx';
const REVEILLON_FILE = 'RESERVAS REVEILLON 2025.xlsx';

function fixturePath(fileName: string): string {
  return path.join(process.cwd(), DIR, fileName);
}

async function loadSheet(fileName: string): Promise<ArrayBuffer> {
  const data = await fs.readFile(fixturePath(fileName));
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

function totals(preview: ImportPreview) {
  return preview.rows.reduce(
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
}

test(
  'Natal 2025: preserva 27 reservas, a linha sem nome e os homônimos',
  { skip: !existsSync(fixturePath(NATAL_FILE)) && `fixture ausente: ${NATAL_FILE}` },
  async () => {
    const preview = parseImportSheet(
      await loadSheet(NATAL_FILE),
      NATAL_FILE,
      buildExistingImportIndex([], []),
      { eventName: 'Natal', adultPriceCents: 89650, childPriceCents: 44825, isHistoricalImport: true },
    );

    // A linha de total (84/12/8 e "VENDER ATÉ 100 PESSOAS") não vira reserva.
    assert.equal(preview.rows.length, 27);
    assert.equal(
      preview.rows.some((row) => row.adults === 84 && row.children === 12 && row.courtesy === 8),
      false,
    );
    assert.deepEqual(
      { adults: totals(preview).adults, children: totals(preview).children, courtesy: totals(preview).courtesy },
      { adults: 84, children: 12, courtesy: 8 },
    );
    // Valores por linha preservados (Raphael tem célula de texto "1.276,50.").
    assert.equal(totals(preview).due, 773_300);

    const nameless = preview.rows.find((row) => row.guestName === '');
    assert.ok(nameless, 'linha sem nome do Natal 2025 deve ser preservada');
    assert.equal(nameless.rowNumber, 13);
    assert.ok(nameless.flags.includes('nome_ausente'));
    assert.equal(nameless.totalCents, 203_500);
    assert.equal(nameless.paidCents, 203_500);
    assert.equal(nameless.employeeName, 'NYCOLAS');
    assert.ok(nameless.sourceRaw);

    // Homônimos com o mesmo total são linhas distintas e não podem ser deduplicados.
    const ricardo = preview.rows.filter((row) => row.guestName === 'Ricardo Spekla');
    assert.equal(ricardo.length, 2);
    assert.deepEqual(
      ricardo.map((row) => row.rowNumber),
      [15, 16],
    );
    assert.ok(ricardo.every((row) => row.totalCents === 407_000));

    // Valor pago vazio continua desconhecido (não vira zero pago).
    const simone = preview.rows.find((row) => row.guestName === 'Simone Kovalczuk');
    assert.ok(simone);
    assert.equal(simone.paidCents, null);
    assert.equal(simone.legacyDueCents, 244_200);
    assert.ok(simone.flags.includes('pagamento_vazio'));

    // Divergência financeira visível, sem correção automática.
    const maria = preview.rows.find((row) => row.guestName === 'MARIA TICIANAC. DE ARAUJO');
    assert.ok(maria);
    assert.equal(maria.totalCents, 325_600);
    assert.equal(maria.paidCents, 325_600);
    assert.equal(maria.legacyDueCents, 325_600);
    assert.ok(maria.flags.includes('saldo_divergente'));

    // Proveniência preservada.
    const eude = preview.rows.find((row) => row.guestName === 'EUDE CAMPOS');
    assert.ok(eude?.sourceRaw);
    assert.ok(eude.sourceRaw.row.length > 0);
    assert.equal(eude.sourceRaw.stayRaw, 'SIM');
    assert.ok(eude.sourceRaw.headers.includes('N° mesa'));
  },
);

test(
  'Réveillon 2025: valores e divergências da planilha são preservados',
  { skip: !existsSync(fixturePath(REVEILLON_FILE)) && `fixture ausente: ${REVEILLON_FILE}` },
  async () => {
    const preview = parseImportSheet(
      await loadSheet(REVEILLON_FILE),
      REVEILLON_FILE,
      buildExistingImportIndex([], []),
      {
        eventName: 'Réveillon',
        adultPriceCents: 108900,
        childPriceCents: 54450,
        isHistoricalImport: true,
      },
    );

    assert.equal(preview.rows.length, 36);
    assert.deepEqual(totals(preview), {
      total: 11_322_300,
      adults: 107,
      children: 7,
      courtesy: 3,
      paid: 10_240_010,
      due: 930_600,
    });
    assert.equal(
      preview.rows.some((row) => row.adults === 107 && row.children === 7),
      false,
      'linha totalizadora não pode virar reserva',
    );

    for (const name of ['DINEIA HYPOLITO', 'Andre Forbellone', 'LUCIANA CINI']) {
      const row = preview.rows.find((item) => item.guestName === name);
      assert.ok(row, name);
      assert.ok(row.flags.includes('pagamento_acima_total'), `${name} deve sinalizar pagamento acima do total`);
    }
    const dineia = preview.rows.find((row) => row.guestName === 'DINEIA HYPOLITO');
    assert.equal(dineia?.paidCents, 578_020);
    assert.equal(dineia?.totalCents, 206_800);
  },
);

async function historicalStore() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-historico-'));
  process.env.DATA_FILE = path.join(directory, 'db.json');
  const store = new JsonStore();
  const snapshot = await store.snapshot();
  const actorEmployee = snapshot.employees.find((employee) => employee.active);
  assert.ok(actorEmployee);
  const actor = { employeeId: actorEmployee.id, label: actorEmployee.name };
  return { store, directory, snapshot, actor };
}

async function commitSheet(
  store: JsonStore,
  actor: { employeeId: string | null; label: string },
  slug: string,
  fileName: string,
  rows: ImportRowPayload[],
  skippedRows: number,
  reviewRows: number,
  isHistoricalImport: boolean,
) {
  const snapshot = await store.snapshot();
  const event = snapshot.events.find((item) => item.slug === slug);
  assert.ok(event, slug);
  return {
    event,
    result: await store.commitImport(
      {
        fileName,
        eventId: event.id,
        isHistoricalImport,
        idempotencyKey: crypto.randomUUID(),
        rows,
        skippedRows,
        reviewRows,
        errors: [],
      },
      actor,
    ),
  };
}

test('importa as edições históricas de 2025 sem fabricar pagamentos', async () => {
  if (!existsSync(fixturePath(NATAL_FILE)) || !existsSync(fixturePath(REVEILLON_FILE))) {
    return;
  }
  const { store, directory, snapshot, actor } = await historicalStore();
  try {
    const index = buildExistingImportIndex(
      snapshot.reservations,
      snapshot.employees,
      snapshot.legacyFinancials,
    );

    const natalEvent = snapshot.events.find((item) => item.slug === 'natal-2025');
    const reveillonEvent = snapshot.events.find((item) => item.slug === 'reveillon-2025');
    assert.ok(natalEvent && reveillonEvent);

    const natalPreview = parseImportSheet(await loadSheet(NATAL_FILE), NATAL_FILE, index, {
      eventName: natalEvent.name,
      eventId: natalEvent.id,
      adultPriceCents: natalEvent.adultPriceCents,
      childPriceCents: natalEvent.childPriceCents,
      isHistoricalImport: true,
    });
    const natalRows = natalPreview.rows
      .filter((row) => row.selected && (row.action === 'create' || row.action === 'update'))
      .map(toImportRowPayload);

    const natal = await commitSheet(
      store,
      actor,
      'natal-2025',
      NATAL_FILE,
      natalRows,
      natalPreview.skippedRows,
      natalPreview.rows.filter((row) => row.severity === 'review').length,
      true,
    );
    assert.equal(natal.result.imported, 27);
    assert.equal(natal.result.conflicts.length, 0);

    const reveillonPreview = parseImportSheet(
      await loadSheet(REVEILLON_FILE),
      REVEILLON_FILE,
      buildExistingImportIndex(
        (await store.snapshot()).reservations,
        snapshot.employees,
        snapshot.legacyFinancials,
      ),
      {
        eventName: reveillonEvent.name,
        eventId: reveillonEvent.id,
        adultPriceCents: reveillonEvent.adultPriceCents,
        childPriceCents: reveillonEvent.childPriceCents,
        isHistoricalImport: true,
      },
    );
    const reveillonRows = reveillonPreview.rows
      .filter((row) => row.selected && (row.action === 'create' || row.action === 'update'))
      .map(toImportRowPayload);

    const reveillon = await commitSheet(
      store,
      actor,
      'reveillon-2025',
      REVEILLON_FILE,
      reveillonRows,
      reveillonPreview.skippedRows,
      reveillonPreview.rows.filter((row) => row.severity === 'review').length,
      true,
    );
    assert.equal(reveillon.result.imported, 36);
    assert.equal(reveillon.result.conflicts.length, 0);

    const saved = await store.snapshot();
    const natalReservations = saved.reservations.filter(
      (item) => item.eventId === natalEvent.id,
    );
    const reveillonReservations = saved.reservations.filter(
      (item) => item.eventId === reveillonEvent.id,
    );
    assert.equal(natalReservations.length, 27);
    assert.equal(reveillonReservations.length, 36);
    assert.ok(natalReservations.every((item) => item.isHistorical));
    assert.ok(reveillonReservations.every((item) => item.isHistorical));
    assert.equal(
      natalReservations.filter((item) => item.guestName === 'Ricardo Spekla').length,
      2,
    );

    // Nenhum pagamento é fabricado: o agregado da planilha fica no legado.
    assert.equal(
      saved.payments.filter((payment) =>
        [...natalReservations, ...reveillonReservations].some(
          (reservation) => reservation.id === payment.reservationId,
        ),
      ).length,
      0,
    );
    const legacyCount = saved.legacyFinancials.filter((record) =>
      [...natalReservations, ...reveillonReservations].some(
        (reservation) => reservation.id === record.reservationId,
      ),
    ).length;
    assert.equal(legacyCount, 27 + 36);

    // Proveniência bruta persistida.
    assert.ok(natalReservations.every((item) => item.sourceRaw));

    // Reexecução idempotente: sem novas reservas.
    const reimport = await commitSheet(
      store,
      actor,
      'natal-2025',
      NATAL_FILE,
      natalRows,
      natalPreview.skippedRows,
      0,
      true,
    );
    assert.equal(reimport.result.imported, 0);
    assert.equal(reimport.result.updated, 0);
    assert.equal(reimport.result.unchanged, 27);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.DATA_FILE;
  }
});

test('status da edição bloqueia importação histórica fora do fluxo', async () => {
  const { store, directory, snapshot, actor } = await historicalStore();
  try {
    const openEvent = snapshot.events.find((item) => item.status === 'open');
    const archivedEvent = snapshot.events.find((item) => item.status === 'archived');
    assert.ok(openEvent && archivedEvent);

    const row = {
      rowNumber: 6,
      sheetName: 'Plan1',
      guestName: 'Teste de status',
      phone: '',
      bookingCode: '',
      employeeName: '',
      stay: true,
      adults: 1,
      children: 0,
      courtesy: 0,
      totalCents: 100_000,
      paidCents: null,
      legacyDueCents: null,
      notes: '',
      waitlist: false,
      flags: [],
    };

    await assert.rejects(
      store.commitImport(
        {
          fileName: 'teste.xlsx',
          eventId: archivedEvent.id,
          rows: [row],
          skippedRows: 0,
          reviewRows: 0,
          errors: [],
        },
        actor,
      ),
      /arquivada.*histórica/i,
    );

    await assert.rejects(
      store.commitImport(
        {
          fileName: 'teste.xlsx',
          eventId: openEvent.id,
          isHistoricalImport: true,
          rows: [row],
          skippedRows: 0,
          reviewRows: 0,
          errors: [],
        },
        actor,
      ),
      /histórica só é permitida/i,
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.DATA_FILE;
  }
});

test(
  'identidade é escopada por edição: Natal 2026 não bloqueia linha homônima de 2025',
  { skip: !existsSync(fixturePath(NATAL_FILE)) && `fixture ausente: ${NATAL_FILE}` },
  async () => {
    const { store, directory, snapshot, actor } = await historicalStore();
    try {
      const natal2026 = snapshot.events.find((item) => item.slug === 'natal-2026');
      const natal2025 = snapshot.events.find((item) => item.slug === 'natal-2025');
      assert.ok(natal2026 && natal2025);

      // Mesmo nome e mesmo total de uma reserva real de Natal 2025, mas em
      // Natal 2026. Sem escopo por edição, a linha de 2025 viraria duplicada.
      await store.commitImport(
        {
          fileName: 'RESERVAS NATAL 2026.xlsx',
          eventId: natal2026.id,
          idempotencyKey: crypto.randomUUID(),
          rows: [
            {
              rowNumber: 99,
              sheetName: 'Natal',
              guestName: 'EUDE CAMPOS',
              phone: '',
              bookingCode: '',
              employeeName: '',
              stay: true,
              adults: 2,
              children: 0,
              courtesy: 1,
              totalCents: 162_800,
              paidCents: 162_800,
              legacyDueCents: null,
              notes: '',
              waitlist: false,
              flags: [],
            },
          ],
          skippedRows: 0,
          reviewRows: 0,
          errors: [],
        },
        actor,
      );

      const after = await store.snapshot();
      const index = buildExistingImportIndex(
        after.reservations,
        after.employees,
        after.legacyFinancials,
      );
      const preview = parseImportSheet(await loadSheet(NATAL_FILE), NATAL_FILE, index, {
        eventName: natal2025.name,
        eventId: natal2025.id,
        adultPriceCents: natal2025.adultPriceCents,
        childPriceCents: natal2025.childPriceCents,
        isHistoricalImport: true,
      });

      const eude = preview.rows.find((row) => row.guestName === 'EUDE CAMPOS');
      assert.ok(eude);
      assert.notEqual(eude.action, 'duplicate');
      assert.equal(eude.duplicateReason, null);
      assert.ok(preview.rows.every((row) => row.action !== 'duplicate'));
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
      delete process.env.DATA_FILE;
    }
  },
);
