import test from 'node:test';
import assert from 'node:assert/strict';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createEventMcpServer } from '../lib/mcp/server.ts';
import { createEventApplicationServices } from '../lib/application/events/index.ts';
import { createPrincipal } from '../lib/application/access/principal.ts';
import type { AppRole } from '../lib/security/permissions.ts';
import { JsonEventReadRepository } from '../lib/store/json-read-repository.ts';
import { buildSnapshot, createSeedData } from '../lib/store/seed.ts';
import { FORBIDDEN_RESERVATION_LIST_KEYS } from '../lib/application/events/redaction.ts';
import type { EventApplicationServices } from '../lib/application/events/index.ts';

const NATAL_2026 = '11111111-1111-4111-8111-111111111111';
const MISSING_EVENT = '00000000-0000-4000-8000-000000000000';

function servicesFor(role: AppRole): EventApplicationServices {
  const repository = new JsonEventReadRepository({
    snapshot: async () => buildSnapshot(createSeedData()),
  });
  return createEventApplicationServices(repository, createPrincipal({ userId: `user-${role}`, role }));
}

function handlerFor(services: EventApplicationServices) {
  return createMcpHandler(() => createEventMcpServer({ services }));
}

type RpcBody = {
  result?: {
    tools?: Array<{ name: string; description?: string }>;
    content?: Array<{ type: string; text: string }>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
};

async function rpc(
  handler: ReturnType<typeof createMcpHandler>,
  method: string,
  params: Record<string, unknown> = {},
): Promise<RpcBody> {
  const response = await handler.fetch(
    new Request('http://localhost/api/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  );
  const text = await response.text();
  const dataLine = text.split('\n').find((line) => line.startsWith('data: '));
  assert.ok(dataLine, `resposta sem evento SSE: ${text.slice(0, 200)}`);
  return JSON.parse(dataLine.slice(6)) as RpcBody;
}

function toolPayload(body: RpcBody): Record<string, unknown> {
  assert.ok(body.result?.content?.[0], 'resultado sem conteúdo');
  assert.equal(body.result.content[0].type, 'text');
  return JSON.parse(body.result.content[0].text) as Record<string, unknown>;
}

test('mcp: expõe exatamente as sete ferramentas de leitura', async () => {
  const handler = handlerFor(servicesFor('operator'));
  const body = await rpc(handler, 'tools/list');
  assert.ok(body.result?.tools);
  const names = body.result.tools.map((tool) => tool.name).sort();

  assert.deepEqual(names, [
    'compare_editions',
    'get_edition_metrics',
    'get_event_edition',
    'get_reservation',
    'list_event_editions',
    'list_event_types',
    'list_reservations',
  ]);

  for (const forbidden of [
    'create',
    'update',
    'delete',
    'import',
    'payment',
    'employee',
    'audit',
    'write',
  ]) {
    assert.equal(
      names.some((name) => name.includes(forbidden)),
      false,
      `ferramenta de escrita proibida: ${forbidden}`,
    );
  }
});

test('mcp: chamada desconhecida (escrita) não existe', async () => {
  const handler = handlerFor(servicesFor('admin'));
  const body = await rpc(handler, 'tools/call', {
    name: 'delete_reservation',
    arguments: { reservationId: 'N-001' },
  });
  assert.ok(body.error || body.result?.isError, 'ferramenta inexistente deveria falhar');
});

test('mcp: list_reservations não devolve campos sensíveis', async () => {
  const handler = handlerFor(servicesFor('operator'));
  const body = await rpc(handler, 'tools/call', {
    name: 'list_reservations',
    arguments: { limit: 3 },
  });
  assert.equal(body.result?.isError, undefined);
  const payload = toolPayload(body) as {
    items: Array<Record<string, unknown>>;
    nextCursor: string | null;
  };
  assert.ok(Array.isArray(payload.items));
  assert.ok(payload.items.length > 0);
  for (const item of payload.items) {
    for (const key of FORBIDDEN_RESERVATION_LIST_KEYS) {
      assert.equal(key in item, false, `campo proibido no MCP: ${key}`);
    }
  }
});

test('mcp: get_reservation esconde PII do operador e libera para admin', async () => {
  const operator = handlerFor(servicesFor('operator'));
  const safeBody = await rpc(operator, 'tools/call', {
    name: 'get_reservation',
    arguments: { reservationId: 'N-001' },
  });
  const safe = toolPayload(safeBody);
  assert.equal('phone' in safe, false);
  assert.equal('notes' in safe, false);
  assert.equal('sourceFile' in safe, false);

  const admin = handlerFor(servicesFor('admin'));
  const adminBody = await rpc(admin, 'tools/call', {
    name: 'get_reservation',
    arguments: { reservationId: 'N-001' },
  });
  const authorized = toolPayload(adminBody);
  assert.equal(authorized.phone, '(43) 8416-6734');
  assert.equal(typeof authorized.notes, 'string');
  assert.equal(authorized.source, 'import');
});

test('mcp: entradas inválidas e recursos ausentes viram erro seguro', async () => {
  const handler = handlerFor(servicesFor('operator'));

  const invalid = await rpc(handler, 'tools/call', {
    name: 'list_event_types',
    arguments: { limit: 0 },
  });
  assert.equal(invalid.result?.isError, true);
  const invalidText = invalid.result?.content?.[0]?.text ?? '';
  assert.equal(invalidText.includes('supabase'), false);
  assert.equal(invalidText.toLowerCase().includes('stack'), false);

  const missing = await rpc(handler, 'tools/call', {
    name: 'get_event_edition',
    arguments: { eventId: MISSING_EVENT },
  });
  assert.equal(missing.result?.isError, true);
  const errorPayload = toolPayload(missing) as { error?: { code?: string; message?: string } };
  assert.equal(errorPayload.error?.code, 'NOT_FOUND');
  assert.equal(errorPayload.error?.message, 'Recurso não encontrado.');

  const missingMetrics = await rpc(handler, 'tools/call', {
    name: 'get_edition_metrics',
    arguments: { eventId: MISSING_EVENT },
  });
  assert.equal(missingMetrics.result?.isError, true);
});

test('mcp: métricas e comparação respeitam as regras do domínio', async () => {
  const handler = handlerFor(servicesFor('admin'));

  const metricsBody = await rpc(handler, 'tools/call', {
    name: 'get_edition_metrics',
    arguments: { eventId: NATAL_2026 },
  });
  const metrics = toolPayload(metricsBody);
  assert.equal(metrics.reservations, 3);
  assert.equal(metrics.guests, 9);
  assert.equal(metrics.courtesy, 1);
  assert.equal(metrics.soldCents, 647924);
  assert.equal(metrics.receivedCents, 413612);
  assert.equal(metrics.isHistorical, false);

  const comparisonBody = await rpc(handler, 'tools/call', {
    name: 'compare_editions',
    arguments: {
      referenceEventId: NATAL_2026,
      comparisonEventId: '66666666-6666-4666-8666-000000000001',
    },
  });
  const comparison = toolPayload(comparisonBody) as {
    differences: { receivedCents: unknown; reservations: { absolute: number } };
  };
  assert.equal(comparison.differences.reservations.absolute, 3);
  assert.equal(comparison.differences.receivedCents, null);
});

test('mcp: requisições concorrentes de operador e admin não misturam dados', async () => {
  const operator = handlerFor(servicesFor('operator'));
  const admin = handlerFor(servicesFor('admin'));

  const [operatorResult, adminResult] = await Promise.all([
    rpc(operator, 'tools/call', {
      name: 'get_reservation',
      arguments: { reservationId: 'N-001' },
    }),
    rpc(admin, 'tools/call', {
      name: 'get_reservation',
      arguments: { reservationId: 'N-001' },
    }),
  ]);

  const safe = toolPayload(operatorResult);
  const authorized = toolPayload(adminResult);
  assert.equal('phone' in safe, false);
  assert.equal(authorized.phone, '(43) 8416-6734');
  assert.notDeepEqual(safe, authorized);
});

test('mcp: analytics é negado a eventos e operator e liberado para owner/admin', async () => {
  for (const role of ['eventos', 'operator'] as const) {
    const handler = handlerFor(servicesFor(role));
    const metrics = await rpc(handler, 'tools/call', {
      name: 'get_edition_metrics',
      arguments: { eventId: NATAL_2026 },
    });
    assert.equal(metrics.result?.isError, true, `${role} não deve consultar métricas`);
    const payload = toolPayload(metrics) as { error?: { code?: string } };
    assert.equal(payload.error?.code, 'FORBIDDEN');

    const comparison = await rpc(handler, 'tools/call', {
      name: 'compare_editions',
      arguments: {
        referenceEventId: NATAL_2026,
        comparisonEventId: '66666666-6666-4666-8666-000000000001',
      },
    });
    assert.equal(comparison.result?.isError, true, `${role} não deve comparar edições`);
  }

  for (const role of ['owner', 'admin'] as const) {
    const handler = handlerFor(servicesFor(role));
    const metrics = await rpc(handler, 'tools/call', {
      name: 'get_edition_metrics',
      arguments: { eventId: NATAL_2026 },
    });
    assert.equal(metrics.result?.isError, undefined, `${role} deve consultar métricas`);
    const payload = toolPayload(metrics);
    assert.equal(payload.reservations, 3);
  }
});

test('mcp: fábrica sem AuthInfo falha fechado', () => {
  assert.throws(() => createEventMcpServer());
});
