import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as XLSX from 'xlsx';
import {
  buildExistingImportIndex,
  parseImportSheet,
} from '../lib/import/parse.ts';
import type { ImportRowPayload } from '../lib/domain/types.ts';
import { JsonStore } from '../lib/store/json-store.ts';

const HEADER = [
  'Nº',
  'Data',
  'Nome',
  'Crianças 0–6',
  'Crianças 7–12',
  'Adultos',
  'Com hospedagem',
  'Total',
  'Valor pago',
  'Valor a cobrar',
  'Observações',
  'Contato',
  'Reserva feita por',
];

function workbookBuffer(rows: unknown[][], sheetName = 'Natal'): ArrayBuffer {
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, sheetName);
  return XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

/** Cabeçalho físico na linha 5 e primeira reserva na linha 6. */
function workbookWithData(dataRows: unknown[][], sheetName = 'Natal'): ArrayBuffer {
  return workbookBuffer(
    [[], ['RESERVAS NATAL'], [], [], HEADER, ...dataRows],
    sheetName,
  );
}

function importRow(overrides: Partial<ImportRowPayload> = {}): ImportRowPayload {
  return {
    rowNumber: 6,
    sheetName: 'Natal',
    guestName: 'Cliente Importação Um',
    phone: '(43) 8416-6734',
    bookingCode: '900000001',
    employeeName: 'Leandro',
    stay: true,
    adults: 2,
    children: 1,
    courtesy: 0,
    totalCents: 224125,
    paidCents: 100000,
    legacyDueCents: 124125,
    notes: '900000001',
    waitlist: false,
    flags: [],
    ...overrides,
  };
}

async function withStore(
  run: (context: {
    store: JsonStore;
    eventId: string;
    actor: { employeeId: string | null; label: string };
  }) => Promise<void>,
) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-updates-'));
  process.env.DATA_FILE = path.join(directory, 'db.json');
  try {
    const store = new JsonStore();
    const snapshot = await store.snapshot();
    const event = snapshot.events.find((item) => item.name === 'Natal');
    const actorEmployee = snapshot.employees.find((item) => item.name === 'Leandro');
    assert.ok(event && actorEmployee);
    await run({
      store,
      eventId: event.id,
      actor: { employeeId: actorEmployee.id, label: actorEmployee.name },
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.DATA_FILE;
  }
}

async function commit(
  store: JsonStore,
  eventId: string,
  actor: { employeeId: string | null; label: string },
  rows: ImportRowPayload[],
  fileName = 'RESERVAS NATAL 2026.xlsx',
  idempotencyKey = crypto.randomUUID(),
) {
  return store.commitImport(
    {
      fileName,
      eventId,
      idempotencyKey,
      skippedRows: 0,
      reviewRows: 0,
      errors: [],
      rows,
    },
    actor,
  );
}

test('1-2. primeira importação cria; reimportar o mesmo Excel fica sem alterações e sem novo pagamento', async () => {
  await withStore(async ({ store, eventId, actor }) => {
    const first = await commit(store, eventId, actor, [importRow()]);
    assert.equal(first.imported, 1);
    assert.equal(first.updated, 0);
    assert.equal(first.unchanged, 0);

    let snapshot = await store.snapshot();
    const reservation = snapshot.reservations.find(
      (item) => item.guestName === 'Cliente Importação Um',
    );
    assert.ok(reservation);
    assert.equal(reservation.totalCents, 224125);
    // Nenhum pagamento é fabricado a partir do agregado da planilha.
    assert.equal(reservation.paidCents, 0);
    assert.equal(snapshot.payments.filter((p) => p.reservationId === reservation.id).length, 0);

    const legacy = snapshot.legacyFinancials.find(
      (record) => record.reservationId === reservation.id,
    );
    assert.ok(legacy);
    assert.equal(legacy.totalCents, 224125);
    assert.equal(legacy.paidCents, 100000);
    assert.equal(legacy.dueCents, 124125);
    assert.equal(legacy.quality, 'complete');
    assert.equal(legacy.sourceFile, 'RESERVAS NATAL 2026.xlsx');

    const second = await commit(store, eventId, actor, [importRow()]);
    assert.equal(second.imported, 0);
    assert.equal(second.updated, 0);
    assert.equal(second.unchanged, 1);
    assert.equal(second.duplicates.length, 0);

    snapshot = await store.snapshot();
    assert.equal(
      snapshot.reservations.filter((item) => item.guestName === 'Cliente Importação Um').length,
      1,
    );
    assert.equal(
      snapshot.payments.filter((p) => p.reservationId === reservation.id).length,
      0,
    );
    assert.equal(
      snapshot.legacyFinancials.filter((record) => record.reservationId === reservation.id)
        .length,
      1,
    );
  });
});

test('preço histórico já sinalizado não vira atualização falsa ao reimportar', async () => {
  await withStore(async ({ store, eventId, actor }) => {
    // Total abaixo da tabela atual: a importação grava a flag derivada
    // `historical_price_differs_from_current` junto com a reserva.
    const historical = importRow({
      children: 0,
      totalCents: 200000,
      paidCents: 80000,
      legacyDueCents: 120000,
      flags: ['historical_price_differs_from_current'],
    });
    await commit(store, eventId, actor, [historical]);

    const snapshot = await store.snapshot();
    const index = buildExistingImportIndex(
      snapshot.reservations,
      snapshot.employees,
      snapshot.legacyFinancials,
    );
    const event = snapshot.events.find((item) => item.id === eventId);
    assert.ok(event);
    const preview = parseImportSheet(
      workbookWithData([
        [1, '', 'Cliente Importação Um', 0, 0, 2, 'SIM', 2000, 800, 1200, '900000001', '(43) 8416-6734', 'Leandro'],
      ]),
      'RESERVAS NATAL 2026.xlsx',
      index,
      {
        eventId,
        adultPriceCents: event.adultPriceCents,
        childPriceCents: event.childPriceCents,
      },
    );
    assert.ok(preview.rows[0].flags.includes('historical_price_differs_from_current'));
    assert.equal(preview.rows[0].action, 'unchanged');
    assert.equal(preview.rows[0].selected, false);

    const reimport = await commit(store, eventId, actor, [
      { ...historical, flags: preview.rows[0].flags },
    ]);
    assert.equal(reimport.updated, 0);
    assert.equal(reimport.unchanged, 1);
  });
});

test('sem código, identidade usa fila física + nome e bloqueia reutilização da fila', async () => {
  await withStore(async ({ store, eventId, actor }) => {
    const first = importRow({
      guestName: 'Cliente Sem Codigo Um',
      bookingCode: '',
      notes: '',
      flags: ['reserva_sem_codigo'],
    });
    const second = importRow({
      rowNumber: 7,
      guestName: 'Cliente Sem Codigo Dois',
      bookingCode: '',
      notes: '',
      phone: '',
      children: 0,
      totalCents: 179300,
      paidCents: 0,
      legacyDueCents: 179300,
      flags: ['reserva_sem_codigo', 'telefone_vazio'],
    });
    await commit(store, eventId, actor, [first, second]);

    const same = await commit(store, eventId, actor, [first, second]);
    assert.equal(same.updated, 0);
    assert.equal(same.unchanged, 2);

    const changed = await commit(store, eventId, actor, [
      { ...first, phone: '(41) 90000-0000' },
      second,
    ]);
    assert.equal(changed.updated, 1);
    assert.equal(changed.unchanged, 1);

    // Trocar o nome na mesma fila física não pode reaproveitar a reserva.
    const reused = await commit(store, eventId, actor, [
      { ...first, guestName: 'Nome Trocado', phone: '(41) 90000-0000' },
      second,
    ]);
    assert.equal(reused.updated, 0);
    assert.equal(reused.duplicates.length, 1);
    assert.match(reused.duplicates[0].reason, /fila física/i);

    const snapshot = await store.snapshot();
    const saved = snapshot.reservations.find(
      (item) => item.guestName === 'Cliente Sem Codigo Um',
    );
    assert.ok(saved);
    assert.equal(saved.phone, '(41) 90000-0000');
    assert.equal(
      snapshot.reservations.filter((item) => item.guestName.startsWith('Cliente Sem Codigo'))
        .length,
      2,
    );
    assert.equal(
      snapshot.reservations.some((item) => item.guestName === 'Nome Trocado'),
      false,
    );

    const index = buildExistingImportIndex(
      snapshot.reservations,
      snapshot.employees,
      snapshot.legacyFinancials,
    );
    const preview = parseImportSheet(
      workbookWithData([
        [1, '', 'Cliente Sem Codigo Um', 0, 1, 2, 'SIM', 2241.25, 1000, 1241.25, '', '(41) 90000-0000', 'Leandro'],
        [2, '', 'Cliente Sem Codigo Dois', 0, 0, 2, 'SIM', 1793, 0, 1793, '', '', 'Leandro'],
      ]),
      'RESERVAS NATAL 2026.xlsx',
      index,
      { eventId },
    );
    assert.equal(preview.rows[0].rowNumber, 6);
    assert.equal(preview.rows[0].action, 'unchanged');
    assert.equal(preview.rows[1].rowNumber, 7);
    assert.equal(preview.rows[1].action, 'unchanged');
  });
});

test('3-6. versão modificada atualiza telefone e observações sem tocar em pagamentos', async () => {
  await withStore(async ({ store, eventId, actor }) => {
    await commit(store, eventId, actor, [importRow()]);

    const updated = await commit(
      store,
      eventId,
      actor,
      [importRow({ phone: '(41) 99999-0000', notes: 'Observação revisada' })],
    );
    assert.equal(updated.imported, 0);
    assert.equal(updated.updated, 1);
    assert.equal(updated.unchanged, 0);
    assert.equal(updated.conflicts.length, 0);

    const snapshot = await store.snapshot();
    const reservation = snapshot.reservations.find(
      (item) => item.guestName === 'Cliente Importação Um',
    );
    assert.ok(reservation);
    assert.equal(reservation.phone, '(41) 99999-0000');
    assert.equal(reservation.notes, 'Observação revisada');
    assert.equal(reservation.totalCents, 224125);
    assert.equal(reservation.paidCents, 0);
    assert.equal(snapshot.payments.filter((p) => p.reservationId === reservation.id).length, 0);
    assert.equal(
      snapshot.legacyFinancials.find((record) => record.reservationId === reservation.id)
        ?.paidCents,
      100000,
    );
  });
});

test('4. adicionar uma fila nova cria apenas essa reserva', async () => {
  await withStore(async ({ store, eventId, actor }) => {
    await commit(store, eventId, actor, [importRow()]);

    const second = await commit(store, eventId, actor, [
      importRow(),
      importRow({
        rowNumber: 7,
        guestName: 'Cliente Importação Dois',
        phone: '',
        bookingCode: '900000002',
        adults: 2,
        children: 0,
        totalCents: 179300,
        paidCents: null,
        legacyDueCents: 179300,
        notes: '900000002',
      }),
    ]);
    assert.equal(second.imported, 1);
    assert.equal(second.updated, 0);
    assert.equal(second.unchanged, 1);

    const snapshot = await store.snapshot();
    assert.equal(
      snapshot.reservations.filter(
        (item) => item.sourceFile === 'RESERVAS NATAL 2026.xlsx',
      ).length,
      2,
    );
  });
});

test('7. mudança de quantidade com total diferente gera conflito financeiro e não altera a reserva', async () => {
  await withStore(async ({ store, eventId, actor }) => {
    await commit(store, eventId, actor, [importRow()]);

    const conflicted = await commit(store, eventId, actor, [
      importRow({ adults: 3, totalCents: 313775, legacyDueCents: 213775 }),
    ]);
    assert.equal(conflicted.imported, 0);
    assert.equal(conflicted.updated, 0);
    assert.equal(conflicted.conflicts.length, 1);
    assert.match(conflicted.conflicts[0].reason, /Total/);

    const snapshot = await store.snapshot();
    const reservation = snapshot.reservations.find(
      (item) => item.guestName === 'Cliente Importação Um',
    );
    assert.ok(reservation);
    assert.equal(reservation.adults, 2);
    assert.equal(reservation.totalCents, 224125);
    assert.equal(reservation.legacyDueCents, 124125);
  });
});

test('8. mudança do valor pago não altera pagamentos e exige revisão', async () => {
  await withStore(async ({ store, eventId, actor }) => {
    await commit(store, eventId, actor, [importRow()]);
    const before = await store.snapshot();
    const reservation = before.reservations.find(
      (item) => item.guestName === 'Cliente Importação Um',
    );
    assert.ok(reservation);

    const conflicted = await commit(store, eventId, actor, [
      importRow({ paidCents: 50000 }),
    ]);
    assert.equal(conflicted.conflicts.length, 1);
    assert.match(conflicted.conflicts[0].reason, /pago/i);

    const after = await store.snapshot();
    assert.equal(
      after.payments.filter((p) => p.reservationId === reservation.id).length,
      0,
    );
    assert.equal(
      after.reservations.find((item) => item.id === reservation.id)?.paidCents,
      0,
    );
    assert.equal(
      after.legacyFinancials.find((record) => record.reservationId === reservation.id)?.paidCents,
      100000,
    );
  });
});

test('9. reordenar filas com código de reserva não associa reservas incorretamente', async () => {
  await withStore(async ({ store, eventId, actor }) => {
    const firstRow = importRow();
    const secondRow = importRow({
      rowNumber: 7,
      guestName: 'Cliente Importação Dois',
      bookingCode: '900000002',
      phone: '',
      totalCents: 179300,
      paidCents: null,
      legacyDueCents: 179300,
      notes: '900000002',
    });
    await commit(store, eventId, actor, [firstRow, secondRow]);

    const reordered = await commit(store, eventId, actor, [
      { ...secondRow, rowNumber: 6 },
      { ...firstRow, rowNumber: 7 },
    ]);
    assert.equal(reordered.updated, 0);
    assert.equal(reordered.unchanged, 2);
    assert.equal(reordered.duplicates.length, 0);

    const snapshot = await store.snapshot();
    assert.equal(
      snapshot.reservations.find((item) => item.bookingCode === '900000001')?.guestName,
      'Cliente Importação Um',
    );
    assert.equal(
      snapshot.reservations.find((item) => item.bookingCode === '900000002')?.guestName,
      'Cliente Importação Dois',
    );
  });
});

test('10. filas vazias preservam os números físicos do Excel', () => {
  const buffer = workbookBuffer([
    [],
    ['RESERVAS NATAL'],
    [],
    HEADER,
    [1, '', 'Primeira Reserva', 0, 1, 2, 'SIM', 2241.25, 1000, 1241.25, '900000001', '', 'Leandro'],
    [],
    [],
    [2, '', 'Segunda Reserva', 0, 0, 2, 'SIM', 1793, 0, 1793, '900000002', '', 'Leandro'],
  ]);
  const preview = parseImportSheet(
    buffer,
    'RESERVAS NATAL 2026.xlsx',
    buildExistingImportIndex([], [{ name: 'Leandro' }]),
  );
  assert.equal(preview.rows.length, 2);
  assert.equal(preview.rows[0].rowNumber, 5);
  assert.equal(preview.rows[1].rowNumber, 8);
});

test('11. renomear o arquivo não duplica silenciosamente uma reserva existente', async () => {
  await withStore(async ({ store, eventId, actor }) => {
    await commit(store, eventId, actor, [importRow()], 'versao-1.xlsx');
    const renamed = await commit(
      store,
      eventId,
      actor,
      [importRow()],
      'versao-2-atualizada.xlsx',
    );
    assert.equal(renamed.imported, 0);
    assert.equal(renamed.updated, 0);
    assert.equal(renamed.duplicates.length, 1);
    const snapshot = await store.snapshot();
    assert.equal(
      snapshot.reservations.filter((item) => item.bookingCode === '900000001').length,
      1,
    );
  });
});

test('12. duas importações simultâneas mantêm consistência', async () => {
  await withStore(async ({ store, eventId, actor }) => {
    await Promise.all([
      commit(store, eventId, actor, [importRow()]),
      commit(store, eventId, actor, [importRow()]),
    ]);
    const snapshot = await store.snapshot();
    const reservations = snapshot.reservations.filter(
      (item) => item.bookingCode === '900000001',
    );
    assert.equal(reservations.length, 1);
    assert.equal(
      snapshot.payments.filter((p) => p.reservationId === reservations[0].id).length,
      0,
    );
    assert.equal(
      snapshot.legacyFinancials.filter(
        (record) => record.reservationId === reservations[0].id,
      ).length,
      1,
    );
  });
});

test('13. mesma chave de idempotência devolve o resultado anterior', async () => {
  await withStore(async ({ store, eventId, actor }) => {
    const key = '12345678-1234-4234-8234-123456789012';
    const first = await commit(store, eventId, actor, [importRow()], 'lote.xlsx', key);
    const replay = await commit(store, eventId, actor, [importRow()], 'lote.xlsx', key);
    assert.equal(first.replayed, false);
    assert.equal(replay.replayed, true);
    assert.equal(replay.imported, first.imported);
    assert.equal(replay.updated, first.updated);
    assert.equal(replay.unchanged, first.unchanged);

    const snapshot = await store.snapshot();
    const reservations = snapshot.reservations.filter(
      (item) => item.bookingCode === '900000001',
    );
    assert.equal(reservations.length, 1);
    assert.equal(
      snapshot.payments.filter((p) => p.reservationId === reservations[0].id).length,
      0,
    );
    assert.equal(
      snapshot.legacyFinancials.filter(
        (record) => record.reservationId === reservations[0].id,
      ).length,
      1,
    );
  });
});

test('14. código pertencente a outra reserva bloqueia a associação', async () => {
  await withStore(async ({ store, eventId, actor }) => {
    await commit(store, eventId, actor, [importRow()]);

    const hijack = await commit(
      store,
      eventId,
      actor,
      [
        importRow({
          rowNumber: 7,
          guestName: 'Outra Pessoa',
          bookingCode: '900000001',
          totalCents: 500000,
          paidCents: 0,
          legacyDueCents: 500000,
        }),
      ],
      'arquivo-de-outra-origem.xlsx',
    );
    assert.equal(hijack.imported, 0);
    assert.equal(hijack.updated, 0);
    assert.equal(hijack.duplicates.length, 1);
    assert.match(hijack.duplicates[0].reason, /900000001/);

    const snapshot = await store.snapshot();
    assert.equal(
      snapshot.reservations.find((item) => item.bookingCode === '900000001')?.guestName,
      'Cliente Importação Um',
    );
  });
});

test('pré-visualização diferencia criar, atualizar, sem alterações e conflito financeiro', async () => {
  await withStore(async ({ store, eventId, actor }) => {
    await commit(store, eventId, actor, [importRow()]);
    const snapshot = await store.snapshot();
    const index = buildExistingImportIndex(
      snapshot.reservations,
      snapshot.employees,
      snapshot.legacyFinancials,
    );

    const unchanged = parseImportSheet(
      workbookWithData([
        [1, '', 'Cliente Importação Um', 0, 1, 2, 'SIM', 2241.25, 1000, 1241.25, '900000001', '(43) 8416-6734', 'Leandro'],
      ]),
      'RESERVAS NATAL 2026.xlsx',
      index,
      { eventId },
    );
    assert.equal(unchanged.rows[0].rowNumber, 6);
    assert.equal(unchanged.rows[0].action, 'unchanged');
    assert.equal(unchanged.rows[0].selected, false);

    const update = parseImportSheet(
      workbookWithData([
        [1, '', 'Cliente Importação Um', 0, 1, 2, 'SIM', 2241.25, 1000, 1241.25, '900000001', '(41) 99999-0000', 'Leandro'],
      ]),
      'RESERVAS NATAL 2026.xlsx',
      index,
      { eventId },
    );
    assert.equal(update.rows[0].action, 'update');
    assert.equal(update.rows[0].selected, true);

    const conflict = parseImportSheet(
      workbookWithData([
        [1, '', 'Cliente Importação Um', 0, 1, 3, 'SIM', 3137.75, 1000, 2137.75, '900000001', '(43) 8416-6734', 'Leandro'],
      ]),
      'RESERVAS NATAL 2026.xlsx',
      index,
      { eventId },
    );
    assert.equal(conflict.rows[0].action, 'conflict');
    assert.equal(conflict.rows[0].selected, false);
    assert.ok(conflict.rows[0].flags.includes('conflito_financeiro'));

    const created = parseImportSheet(
      workbookWithData([
        [],
        [],
        [],
        [9, '', 'Nova Pessoa', 0, 0, 2, 'SIM', 1793, 0, 1793, '1234567890', '', 'Leandro'],
      ]),
      'RESERVAS NATAL 2026.xlsx',
      index,
      { eventId },
    );
    assert.equal(created.rows[0].rowNumber, 9);
    assert.equal(created.rows[0].action, 'create');
  });
});

test('importação histórica guarda valores legados com qualidade e não cria pagamento', async () => {
  await withStore(async ({ store, eventId, actor }) => {
    const result = await commit(store, eventId, actor, [
      importRow({ paidCents: 300000 }),
    ]);
    assert.equal(result.imported, 1);

    const snapshot = await store.snapshot();
    const reservation = snapshot.reservations.find(
      (item) => item.guestName === 'Cliente Importação Um',
    );
    assert.ok(reservation);

    // Pagamento agregado da planilha nunca vira transação.
    assert.equal(
      snapshot.payments.filter((payment) => payment.reservationId === reservation.id).length,
      0,
    );

    const legacy = snapshot.legacyFinancials.find(
      (record) => record.reservationId === reservation.id,
    );
    assert.ok(legacy);
    assert.equal(legacy.totalCents, 224125);
    assert.equal(legacy.paidCents, 300000);
    assert.equal(legacy.dueCents, 124125);
    // Pago maior que o total: fica visível para revisão, sem ajuste automático.
    assert.equal(legacy.quality, 'review');
    assert.equal(legacy.sourceFile, 'RESERVAS NATAL 2026.xlsx');
    assert.equal(legacy.sourceSheet, 'Natal');
    assert.equal(legacy.sourceRow, 6);
    assert.equal(reservation.paidCents, 0);
  });
});
