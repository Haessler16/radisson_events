import test from 'node:test';
import assert from 'node:assert/strict';
import { SupabaseStore } from '../lib/supabase/store.ts';
import { AppError } from '../lib/security/errors.ts';

const config = {
  url: 'https://example.supabase.co',
  apiKey: 'anon-key',
  accessToken: 'access-token',
};
const actor = { employeeId: null, label: 'Teste', userId: 'user-1' };

async function withFetch(
  stub: typeof fetch,
  run: (store: SupabaseStore) => Promise<void>,
): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    await run(new SupabaseStore(config));
  } finally {
    globalThis.fetch = original;
  }
}

test('troca de período usa uma única RPC, sem PATCH por edição', async () => {
  const calls: string[] = [];
  await withFetch(
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`);
      if (url.includes('/rpc/set_current_period')) {
        return new Response(JSON.stringify({ eventIds: ['b', 'a'], changed: 2 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('unexpected', { status: 500 });
    }) as typeof fetch,
    async (store) => {
      const result = await store.setCurrentPeriod(['b', 'a', 'a'], actor);
      assert.deepEqual(result.eventIds, ['b', 'a']);
    },
  );

  assert.deepEqual(calls, ['POST /rest/v1/rpc/set_current_period']);
  assert.equal(
    calls.some((call) => call.startsWith('PATCH')),
    false,
    'não deve atualizar edições individualmente',
  );
});

test('falha da RPC não deixa atualização parcial', async () => {
  const calls: string[] = [];
  await withFetch(
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`);
      if (url.includes('/rpc/set_current_period')) {
        return new Response('{"message":"falha simulada"}', { status: 500 });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch,
    async (store) => {
      await assert.rejects(
        store.setCurrentPeriod(['a'], actor),
        (error: unknown) => {
          assert.ok(error instanceof AppError);
          assert.equal(error.status, 500);
          return true;
        },
      );
    },
  );

  assert.deepEqual(calls, ['POST /rest/v1/rpc/set_current_period']);
  assert.equal(
    calls.some((call) => call.startsWith('PATCH')),
    false,
    'rollback: nenhuma bandeira pode ser atualizada fora da transação',
  );
});

test('RPC ausente (migration 0010 não aplicada) vira 503 explicativo', async () => {
  await withFetch(
    (async () => new Response('', { status: 404 })) as typeof fetch,
    async (store) => {
      await assert.rejects(
        store.setCurrentPeriod(['a'], actor),
        (error: unknown) => {
          assert.ok(error instanceof AppError);
          assert.equal(error.status, 503);
          assert.match(error.message, /0010/);
          return true;
        },
      );
    },
  );
});

test('seleção vazia é recusada antes de chamar o banco', async () => {
  let called = false;
  await withFetch(
    (async () => {
      called = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch,
    async (store) => {
      await assert.rejects(store.setCurrentPeriod([], actor), /ao menos uma/);
    },
  );
  assert.equal(called, false);
});

function eventRow(overrides: Record<string, unknown> = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'natal-2030',
    name: 'Natal',
    event_date: '2030-12-24',
    adult_price_cents: 10000,
    child_price_cents: 5000,
    created_at: '2030-01-01T00:00:00.000Z',
    event_type_id: '22222222-2222-4222-8222-222222222222',
    edition_year: 2030,
    status: 'open',
    description: null,
    is_current_period: true,
    ...overrides,
  };
}

test('RPC recusa encerrar a última edição válida com a mensagem exata', async () => {
  const target = eventRow();
  const other = eventRow({
    id: '33333333-3333-4333-8333-333333333333',
    slug: 'reveillon-2030',
    name: 'Réveillon',
  });
  const calls: string[] = [];

  await withFetch(
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const parsed = new URL(url);
      calls.push(`${init?.method ?? 'GET'} ${parsed.pathname}`);
      if (init?.method === 'POST' && parsed.pathname.endsWith('/rpc/change_event_edition_status')) {
        return new Response(
          JSON.stringify({ ok: false, code: 'last_current_edition', isCurrentPeriod: true }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (parsed.pathname.endsWith('/rest/v1/events')) {
        return new Response(JSON.stringify(url.includes('id=eq.') ? [target] : [target, other]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (parsed.pathname.endsWith('/rest/v1/audit_logs')) {
        return new Response('[]', { status: 201, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
    async (store) => {
      await assert.rejects(
        store.updateEventEdition(target.id, { status: 'closed' }, actor),
        (error: unknown) => {
          assert.ok(error instanceof AppError);
          assert.equal(error.status, 422);
          assert.equal(
            error.message,
            'Não é possível encerrar ou arquivar a última edição do período operacional. Adicione outra edição aberta ao período atual antes de continuar.',
          );
          return true;
        },
      );
    },
  );

  assert.ok(
    calls.some((call) => call === 'POST /rest/v1/rpc/change_event_edition_status'),
    'a decisão final é da RPC transacional',
  );
  assert.equal(
    calls.some((call) => call.startsWith('PATCH /rest/v1/events')),
    false,
    'nada é gravado quando a RPC recusa',
  );
});
