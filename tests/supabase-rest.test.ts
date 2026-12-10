import test from 'node:test';
import assert from 'node:assert/strict';
import { SupabaseRest } from '../lib/supabase/rest.ts';
import { AppError } from '../lib/security/errors.ts';

const config = { url: 'https://example.supabase.co', apiKey: 'anon-key' };

async function withFetch(
  stub: typeof fetch,
  run: (rest: SupabaseRest) => Promise<void>,
) {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    await run(new SupabaseRest(config));
  } finally {
    globalThis.fetch = original;
  }
}

test('falha de rede vira 503 controlado, não erro interno', async () => {
  const networkError = Object.assign(new TypeError('fetch failed'), {
    cause: { code: 'ENOTFOUND' },
  });
  await withFetch(
    (async () => {
      throw networkError;
    }) as typeof fetch,
    async (rest) => {
      await assert.rejects(
        () => rest.select('events'),
        (error: unknown) => {
          assert.ok(error instanceof AppError);
          assert.equal(error.status, 503);
          assert.match(error.message, /conectar ao banco de dados/i);
          return true;
        },
      );
    },
  );
});

test('tabela ausente (404) preserva o status para o caller decidir', async () => {
  await withFetch(
    (async () => new Response('', { status: 404 })) as typeof fetch,
    async (rest) => {
      await assert.rejects(
        () => rest.select('event_metric_snapshots', 'select=*', { quiet: true }),
        (error: unknown) => {
          assert.ok(error instanceof AppError);
          assert.equal(error.status, 404);
          return true;
        },
      );
    },
  );
});

test('401/403 viram mensagem de controle de acesso', async () => {
  await withFetch(
    (async () => new Response('', { status: 403 })) as typeof fetch,
    async (rest) => {
      await assert.rejects(
        () => rest.select('events'),
        (error: unknown) => {
          assert.ok(error instanceof AppError);
          assert.equal(error.status, 403);
          assert.match(error.message, /controles de acesso/i);
          return true;
        },
      );
    },
  );
});

test('resposta não-JSON vira 502 controlado', async () => {
  await withFetch(
    (async () => new Response('not json', { status: 200 })) as typeof fetch,
    async (rest) => {
      await assert.rejects(
        () => rest.select('events'),
        (error: unknown) => {
          assert.ok(error instanceof AppError);
          assert.equal(error.status, 502);
          return true;
        },
      );
    },
  );
});
