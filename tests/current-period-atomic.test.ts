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
