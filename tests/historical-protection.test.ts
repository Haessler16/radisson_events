import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../lib/store/json-store.ts';

/**
 * Reservas de uma edição arquivada são registros históricos: o fluxo
 * operacional não pode alterá-las. As tentativas devem ser recusadas e nenhum
 * dado pode mudar.
 */
test('reserva histórica bloqueia alteração, estado, pagamento e exclusão', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-historico-protegido-'));
  const dataFile = path.join(directory, 'db.json');
  process.env.DATA_FILE = dataFile;
  try {
    const store = new JsonStore();
    const seed = await store.snapshot();
    const archived = seed.events.find((event) => event.slug === 'natal-2025');
    const employee = seed.employees.find((item) => item.name === 'Leandro');
    assert.ok(archived, 'edição arquivada do seed');
    assert.ok(employee, 'funcionário do seed');
    assert.equal(archived.status, 'archived');
    const actor = { employeeId: employee.id, label: employee.name };

    const imported = await store.commitImport(
      {
        fileName: 'historico.xlsx',
        eventId: archived.id,
        isHistoricalImport: true,
        skippedRows: 0,
        reviewRows: 0,
        errors: [],
        rows: [
          {
            rowNumber: 9,
            sheetName: 'Natal',
            guestName: 'Hóspede Histórico Protegido',
            phone: '',
            bookingCode: 'HIST-001',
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
    assert.equal(imported.imported, 1);

    const snapshot = await store.snapshot();
    const reservation = snapshot.reservations.find(
      (item) => item.guestName === 'Hóspede Histórico Protegido',
    );
    assert.ok(reservation);
    assert.equal(reservation.isHistorical, true);

    const before = await store.snapshot();

    await assert.rejects(
      store.updateReservation(
        reservation.id,
        {
          eventId: archived.id,
          employeeId: employee.id,
          guestName: 'Nome Alterado',
          phone: '',
          bookingCode: 'HIST-001',
          stay: true,
          adults: 2,
          children: 1,
          courtesy: 0,
          notes: '',
          statusOverride: null,
          statusOverrideReason: null,
          recalculateHistorical: true,
        },
        actor,
      ),
      /históric/i,
    );

    await assert.rejects(
      store.setReservationState(
        reservation.id,
        { canceled: true, reason: 'Tentativa operacional indevida' },
        actor,
      ),
      /históric/i,
    );

    await assert.rejects(
      store.addPayment(
        reservation.id,
        { amountCents: 1000, method: 'pix', paidAt: '2026-12-10', note: '' },
        actor,
      ),
      /históric/i,
    );

    // Nenhuma das tentativas mudou reservas ou pagamentos.
    const afterAttempts = await store.snapshot();
    assert.deepEqual(afterAttempts.reservations, before.reservations);
    assert.deepEqual(afterAttempts.payments, before.payments);
    assert.equal(
      afterAttempts.auditLogs.filter((log) => log.action === 'reserva_cancelada').length,
      0,
    );

    // A exclusão de pagamento também é bloqueada. Como a importação não cria
    // transações, o teste insere um pagamento apenas no arquivo de dados.
    const raw = JSON.parse(await fs.readFile(dataFile, 'utf8'));
    const paymentId = '99999999-9999-4999-8999-999999999999';
    raw.payments.push({
      id: paymentId,
      reservationId: reservation.id,
      amountCents: 500,
      method: 'pix',
      paidAt: '2026-12-10',
      note: 'Pagamento de teste',
      origin: 'manual',
      createdByEmployeeId: null,
      createdAt: '2026-12-10T12:00:00.000Z',
    });
    await fs.writeFile(dataFile, JSON.stringify(raw, null, 2), 'utf8');

    await assert.rejects(
      store.deletePayment(reservation.id, paymentId, actor),
      /históric/i,
    );

    const finalData = JSON.parse(await fs.readFile(dataFile, 'utf8'));
    assert.ok(
      finalData.payments.some((payment: { id: string }) => payment.id === paymentId),
      'pagamento não pode ser excluído de reserva histórica',
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.DATA_FILE;
  }
});
