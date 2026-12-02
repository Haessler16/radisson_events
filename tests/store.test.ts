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
    assert.equal(seed.events.length, 2);
    assert.ok(seed.reservations.length >= 6);

    const natal = seed.events.find((event) => event.name === 'Natal');
    assert.ok(natal);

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
        eventId: natal.id,
        defaultEmployeeId: actor.employeeId,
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
    assert.equal(imported.balanceCents, 117156);

    const duplicate = await store.commitImport(
      {
        fileName: 'historico.xlsx',
        eventId: natal.id,
        defaultEmployeeId: actor.employeeId,
        skippedRows: 0,
        reviewRows: 0,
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
            notes: '',
            waitlist: false,
            flags: [],
          },
        ],
      },
      actor,
    );
    assert.equal(duplicate.imported, 0);
    assert.equal(duplicate.duplicates.length, 1);

    const audit = await store.snapshot();
    assert.ok(audit.auditLogs.some((log) => log.action === 'importacao_confirmada'));
    assert.ok(audit.auditLogs.some((log) => log.action === 'reserva_cancelada'));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.DATA_FILE;
  }
});
