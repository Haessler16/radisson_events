import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../lib/store/json-store.ts';

async function withStore<T>(
  run: (context: {
    store: JsonStore;
    actor: { employeeId: string; label: string };
    eventSlug: (slug: string) => string;
  }) => Promise<T>,
): Promise<T> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-periodo-'));
  process.env.DATA_FILE = path.join(directory, 'db.json');
  const store = new JsonStore();
  const snapshot = await store.snapshot();
  const employee = snapshot.employees[0];
  assert.ok(employee);
  try {
    return await run({
      store,
      actor: { employeeId: employee.id, label: employee.name },
      eventSlug: (slug) => {
        const event = snapshot.events.find((item) => item.slug === slug);
        assert.ok(event, slug);
        return event.id;
      },
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.DATA_FILE;
  }
}

test('define o período atual com edições de anos diferentes', async () => {
  await withStore(async ({ store, actor, eventSlug }) => {
    const natal2026 = eventSlug('natal-2026');
    const reveillon2025 = eventSlug('reveillon-2025');

    await assert.rejects(
      store.setCurrentPeriod([natal2026, reveillon2025], actor),
      /arquivada/,
    );

    const reveillon2026 = eventSlug('reveillon-2026');
    const result = await store.setCurrentPeriod([natal2026, reveillon2026], actor);
    assert.deepEqual(result.eventIds.sort(), [natal2026, reveillon2026].sort());

    let snapshot = await store.snapshot();
    assert.deepEqual(
      snapshot.events
        .filter((event) => event.isCurrentPeriod)
        .map((event) => event.slug)
        .sort(),
      ['natal-2026', 'reveillon-2026'],
    );

    // A nova seleção substitui a anterior por completo.
    await store.setCurrentPeriod([natal2026], actor);
    snapshot = await store.snapshot();
    assert.deepEqual(
      snapshot.events.filter((event) => event.isCurrentPeriod).map((event) => event.slug),
      ['natal-2026'],
    );
  });
});

test('período atual exige ao menos uma edição e edição existente', async () => {
  await withStore(async ({ store, actor }) => {
    await assert.rejects(store.setCurrentPeriod([], actor), /ao menos uma/);
    await assert.rejects(
      store.setCurrentPeriod(['99999999-9999-4999-8999-999999999999'], actor),
      /Evento não encontrado/,
    );
  });
});

test('mudança de período gera registro de auditoria', async () => {
  await withStore(async ({ store, actor, eventSlug }) => {
    const natal2026 = eventSlug('natal-2026');
    await store.setCurrentPeriod([natal2026], actor);
    const snapshot = await store.snapshot();
    const audit = snapshot.auditLogs.find(
      (log) => log.action === 'periodo_atual_alterado',
    );
    assert.ok(audit);
    assert.equal(audit.entityType, 'event_period');
    assert.deepEqual((audit.afterState as { eventIds: string[] }).eventIds, [natal2026]);
    assert.equal(audit.actorEmployeeId, actor.employeeId);
  });
});
