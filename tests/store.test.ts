import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../lib/store/json-store.ts';

const actor = { employeeId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000006', label: 'Leandro' };

test('fluxo JSON: criação, pagamentos, evento, cancelamento e importação', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-test-'));
  process.env.DATA_FILE = path.join(directory, 'db.json');
  try {
    const store = new JsonStore();
    const seed = await store.snapshot();
    // Duas edições atuais + duas edições históricas (sem reservas inventadas).
    assert.equal(seed.events.length, 4);
    assert.deepEqual(
      seed.events
        .filter((event) => event.status === 'archived')
        .map((event) => `${event.name} ${event.editionYear}`)
        .sort(),
      ['Natal 2025', 'Réveillon 2025'],
    );
    assert.equal(
      seed.events.reduce(
        (total, event) =>
          total + seed.reservations.filter((item) => item.eventId === event.id).length,
        0,
      ),
      seed.reservations.length,
    );
    assert.ok(seed.reservations.length >= 6);

    const natal = seed.events.find((event) => event.name === 'Natal');
    assert.ok(natal);
    // Importação histórica só é permitida em edição arquivada.
    const natal2025 = seed.events.find((event) => event.slug === 'natal-2025');
    assert.ok(natal2025);
    assert.equal(natal2025.status, 'archived');

    const created = await store.createReservation(
      {
        eventId: natal.id,
        employeeId: actor.employeeId,
        guestName: 'Reserva de teste',
        phone: '(41) 99999-0000',
        bookingCode: 'TESTE-1',
        stay: false,
        adults: 2,
        children: 1,
        courtesy: 0,
        notes: '',
        initialPaymentCents: 100000,
        paymentMethod: 'pix',
        paidAt: '2026-11-30',
        statusOverride: null,
        statusOverrideReason: null,
      },
      actor,
    );
    assert.equal(created.totalCents, 224125);

    let view = (await store.snapshot()).reservations.find((item) => item.id === created.id);
    assert.ok(view);
    assert.equal(view.paidCents, 100000);
    assert.equal(view.balanceCents, 124125);
    assert.equal(view.status, 'Pagamento parcial');

    await store.addPayment(
      created.id,
      { amountCents: 130000, method: 'cartao', paidAt: '2026-12-01', note: 'Quitação' },
      actor,
    );
    view = (await store.snapshot()).reservations.find((item) => item.id === created.id);
    assert.ok(view);
    assert.equal(view.status, 'Pago');
    assert.equal(view.creditCents, 5875);

    const reveillon = seed.events.find((event) => event.name === 'Réveillon');
    assert.ok(reveillon);
    const updated = await store.updateReservation(
      created.id,
      {
        eventId: reveillon.id,
        employeeId: actor.employeeId,
        guestName: 'Reserva de teste',
        phone: '(41) 99999-0000',
        bookingCode: 'TESTE-1',
        stay: false,
        adults: 2,
        children: 1,
        courtesy: 0,
        notes: '',
        statusOverride: null,
        statusOverrideReason: null,
        recalculateHistorical: false,
      },
      actor,
    );
    assert.equal(updated.totalCents, 272250);

    await store.setReservationState(
      created.id,
      { waitlist: true, reason: 'Aguardando confirmação do cliente' },
      actor,
    );
    view = (await store.snapshot()).reservations.find((item) => item.id === created.id);
    assert.equal(view?.status, 'Lista de espera');

    await store.setReservationState(
      created.id,
      { canceled: true, reason: 'Cliente desistiu da reserva' },
      actor,
    );
    view = (await store.snapshot()).reservations.find((item) => item.id === created.id);
    assert.equal(view?.status, 'Cancelado');

    const importResult = await store.commitImport(
      {
        fileName: 'historico.xlsx',
        eventId: natal2025.id,
        isHistoricalImport: true,
        skippedRows: 1,
        reviewRows: 1,
        errors: [],
        rows: [
          {
            rowNumber: 9,
            sheetName: 'Natal',
            guestName: 'Hóspede Histórico',
            phone: '',
            bookingCode: '99887766',
            employeeName: 'Leandro',
            stay: true,
            adults: 2,
            children: 1,
            courtesy: 0,
            totalCents: 234312,
            paidCents: 117156,
            legacyDueCents: 117156,
            notes: 'Importado na planilha original',
            waitlist: false,
            flags: ['valor_historico'],
          },
        ],
      },
      actor,
    );
    assert.equal(importResult.imported, 1);

    const imported = (await store.snapshot()).reservations.find(
      (item) => item.guestName === 'Hóspede Histórico',
    );
    assert.ok(imported);
    assert.equal(imported.totalCents, 234312);
    assert.equal(imported.isHistorical, true);
    assert.equal(imported.sourceFile, 'historico.xlsx');
    // A planilha não fabrica pagamento: o agregado pago fica no registro legado.
    assert.equal(imported.paidCents, 0);
    assert.equal(imported.balanceCents, 234312);

    const legacyFinancial = (await store.snapshot()).legacyFinancials.find(
      (record) => record.reservationId === imported.id,
    );
    assert.ok(legacyFinancial);
    assert.equal(legacyFinancial.totalCents, 234312);
    assert.equal(legacyFinancial.paidCents, 117156);
    assert.equal(legacyFinancial.dueCents, 117156);
    assert.equal(legacyFinancial.quality, 'complete');
    assert.equal(legacyFinancial.sourceFile, 'historico.xlsx');
    assert.equal(legacyFinancial.sourceRow, 9);
    assert.equal(
      (await store.snapshot()).payments.filter(
        (payment) => payment.reservationId === imported.id,
      ).length,
      0,
    );

    // Mesma origem com campos operacionais alterados vira atualização, não
    // duplicidade. O pagamento e os valores financeiros não podem mudar.
    const updatedImport = await store.commitImport(
      {
        fileName: 'historico.xlsx',
        eventId: natal2025.id,
        isHistoricalImport: true,
        skippedRows: 0,
        reviewRows: 0,
        errors: [],
        rows: [
          {
            rowNumber: 9,
            sheetName: 'Natal',
            guestName: 'Hóspede Histórico',
            phone: '(41) 99999-0000',
            bookingCode: '99887766',
            employeeName: 'Leandro',
            stay: true,
            adults: 2,
            children: 1,
            courtesy: 0,
            totalCents: 234312,
            paidCents: 117156,
            legacyDueCents: 117156,
            notes: '',
            waitlist: false,
            flags: [],
          },
        ],
      },
      actor,
    );
    assert.equal(updatedImport.imported, 0);
    assert.equal(updatedImport.updated, 1);
    assert.equal(updatedImport.unchanged, 0);
    assert.equal(updatedImport.duplicates.length, 0);

    const updatedReservation = (await store.snapshot()).reservations.find(
      (item) => item.guestName === 'Hóspede Histórico',
    );
    assert.equal(updatedReservation?.phone, '(41) 99999-0000');
    assert.equal(updatedReservation?.notes, '');
    assert.equal(updatedReservation?.paidCents, 0);
    assert.equal(
      (await store.snapshot()).legacyFinancials.find(
        (record) => record.reservationId === imported.id,
      )?.paidCents,
      117156,
    );

    const audit = await store.snapshot();
    assert.ok(audit.auditLogs.some((log) => log.action === 'importacao_confirmada'));
    assert.ok(audit.auditLogs.some((log) => log.action === 'reserva_cancelada'));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.DATA_FILE;
  }
});

test('código de reserva é único por evento, não global', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-booking-'));
  process.env.DATA_FILE = path.join(directory, 'db.json');
  try {
    const store = new JsonStore();
    const snapshot = await store.snapshot();
    const natal = snapshot.events.find((event) => event.name === 'Natal');
    const reveillon = snapshot.events.find((event) => event.name === 'Réveillon');
    const employee = snapshot.employees.find((item) => item.name === 'Leandro');
    assert.ok(natal && reveillon && employee);
    const actor = { employeeId: employee.id, label: employee.name };

    const row = {
      rowNumber: 9,
      sheetName: 'Plan1',
      guestName: 'Cliente Código Repetido',
      phone: '',
      bookingCode: '77777777',
      employeeName: 'Leandro',
      stay: false,
      adults: 1,
      children: 0,
      courtesy: 0,
      totalCents: 100000,
      paidCents: null,
      legacyDueCents: null,
      notes: '',
      waitlist: false,
      flags: [],
    };
    const commit = (fileName: string, eventId: string, rows: typeof row[]) =>
      store.commitImport(
        { fileName, eventId, rows, skippedRows: 0, reviewRows: 0, errors: [] },
        actor,
      );

    const natalFirst = await commit('natal-2026.xlsx', natal.id, [row]);
    assert.equal(natalFirst.imported, 1);

    // Mesmo código no outro evento deve ser aceito (índice é por evento).
    const reveillonSameCode = await commit('reveillon-2026.xlsx', reveillon.id, [row]);
    assert.equal(reveillonSameCode.imported, 1);
    assert.equal(reveillonSameCode.duplicates.length, 0);

    // Mesmo código repetido no mesmo evento, com outro hóspede/valor, é duplicado.
    const natalDuplicate = await commit('outro-natal.xlsx', natal.id, [
      { ...row, rowNumber: 10, guestName: 'Outro Cliente', totalCents: 120000 },
    ]);
    assert.equal(natalDuplicate.imported, 0);
    assert.equal(natalDuplicate.duplicates.length, 1);
    assert.match(natalDuplicate.duplicates[0].reason, /77777777/);

    const reservations = (await store.snapshot()).reservations.filter(
      (item) => item.bookingCode === '77777777',
    );
    assert.equal(reservations.length, 2);
    assert.deepEqual(
      new Set(reservations.map((item) => item.eventId)),
      new Set([natal.id, reveillon.id]),
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.DATA_FILE;
  }
});
