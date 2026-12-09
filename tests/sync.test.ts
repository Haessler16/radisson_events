import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { buildExistingImportIndex, parseImportSheet } from '../lib/import/parse.ts';
import { createFileState, type StoredFile } from '../lib/sync/db.ts';
import { syncFile } from '../lib/sync/engine.ts';
import {
  hasXlsxSignature,
  normalizeEntryName,
  planSyncImport,
  sha256Hex,
  syncIdempotencyKey,
  SYNC_EXCEL_MAX_BYTES,
  SYNC_TARGETS,
  uuidFromDigest,
  validateSyncFileName,
} from '../lib/import/sync.ts';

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

function workbookBuffer(rows: unknown[][]): ArrayBuffer {
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Natal');
  return XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

function preview(rows: unknown[][]) {
  return parseImportSheet(
    workbookBuffer([HEADER, ...rows]),
    'RESERVAS NATAL 2026.xlsx',
    buildExistingImportIndex([], [{ name: 'Leandro' }]),
  );
}

test('a sincronização preserva reservas existentes e importa apenas as novas', () => {
  const parsed = preview([
    [1, '', 'Maria Vanessa', 0, 0, 2, 'SIM', 1793, null, null, '', '', 'Leandro'],
    [2, '', 'Convidado Novo', 0, 0, 1, 'NAO', 896.5, null, null, '', '', 'Leandro'],
  ]);
  const plan = planSyncImport(parsed, [{ guestName: 'MARIA VANESSA', totalCents: 179300 }]);

  assert.equal(plan.blocked.length, 0);
  assert.equal(plan.preserved.length, 1);
  assert.equal(plan.preserved[0].guestName, 'Maria Vanessa');
  assert.equal(plan.rows.length, 1);
  assert.equal(plan.rows[0].guestName, 'Convidado Novo');
});

test('homônimos são contados: só o excedente é importado', () => {
  const parsed = preview([
    [1, '', 'João Silva', 0, 0, 1, 'NAO', 1000, null, null, '', '', 'Leandro'],
    [2, '', 'João Silva', 0, 0, 2, 'NAO', 2000, null, null, '', '', 'Leandro'],
  ]);
  const plan = planSyncImport(parsed, [{ guestName: 'João Silva', totalCents: 100000 }]);

  assert.equal(plan.preserved.length, 1);
  assert.equal(plan.conflicts.length, 0);
  assert.equal(plan.rows.length, 1);
  assert.equal(plan.rows[0].totalCents, 200000);
});

test('número de reserva manda: mesmo código é preservado mesmo com nome e valor diferentes', () => {
  const parsed = preview([
    [
      1,
      '',
      'Mariana Souza',
      0,
      0,
      2,
      'SIM',
      1500,
      null,
      null,
      'Reserva 9000001',
      '',
      'Leandro',
    ],
  ]);
  const plan = planSyncImport(parsed, [
    { guestName: 'Maria Vanessa', bookingCode: '9000001', totalCents: 100000 },
  ]);

  assert.equal(plan.rows.length, 0);
  assert.equal(plan.conflicts.length, 0, 'código igual não é conflito');
  assert.equal(plan.preserved.length, 1);
  assert.match(plan.preserved[0].reason, /9000001/);
});

test('mesmo nome com valor diferente fica em revisão visível, sem importar nem descartar', () => {
  const parsed = preview([
    [1, '', 'Maria Vanessa', 0, 0, 2, 'SIM', 2000, null, null, '', '', 'Leandro'],
  ]);
  const plan = planSyncImport(parsed, [
    { guestName: 'MARIA VANESSA', totalCents: 100000 },
  ]);

  assert.equal(plan.preserved.length, 0);
  assert.equal(plan.rows.length, 0, 'a linha não pode ser importada sem conferência');
  assert.equal(plan.conflicts.length, 1);
  assert.equal(plan.conflicts[0].guestName, 'Maria Vanessa');
  assert.match(plan.conflicts[0].reason, /valor|R\$/i);
  assert.equal(plan.reviewRows, 1, 'o conflito entra na contagem de revisão');
});

test('mesmo nome com o mesmo valor continua preservado (sem conflito)', () => {
  const parsed = preview([
    [1, '', 'Maria Vanessa', 0, 0, 2, 'SIM', 1000, null, null, '', '', 'Leandro'],
  ]);
  const plan = planSyncImport(parsed, [
    { guestName: 'Maria Vanessa', totalCents: 100000 },
  ]);

  assert.equal(plan.preserved.length, 1);
  assert.equal(plan.conflicts.length, 0);
  assert.equal(plan.rows.length, 0);
});

test('código novo para nome já cadastrado entra em revisão, um conflito por reserva existente', () => {
  const parsed = preview([
    [
      1,
      '',
      'Maria Vanessa',
      0,
      0,
      2,
      'SIM',
      2000,
      null,
      null,
      'Reserva 9000002',
      '',
      'Leandro',
    ],
  ]);
  const plan = planSyncImport(parsed, [
    { guestName: 'Maria Vanessa', bookingCode: '9000001', totalCents: 100000 },
  ]);

  assert.equal(plan.rows.length, 0);
  assert.equal(plan.conflicts.length, 1);
  assert.match(plan.conflicts[0].reason, /mesma reserva/i);
});

test('linha com erro bloqueia o arquivo inteiro (sem importação parcial)', () => {
  const parsed = preview([
    [1, '', 'Reserva Válida', 0, 0, 1, 'NAO', 896.5, 100, null, '', '', 'Leandro'],
    [2, '', 'Reserva Sem Total', 0, 0, 1, 'NAO', '', 0, null, '', '', 'Leandro'],
  ]);
  const plan = planSyncImport(parsed, []);

  assert.equal(plan.blocked.length, 1);
  assert.equal(plan.blocked[0].guestName, 'Reserva Sem Total');
  assert.equal(plan.rows.length, 0, 'nenhuma linha pode ser importada');
});

test('duplicidades do próprio arquivo são reportadas e não importadas', () => {
  const parsed = preview([
    [1, '', 'Cliente Repetido', 0, 0, 1, 'NAO', 896.5, null, null, '1091234567', '', 'Leandro'],
    [2, '', 'Cliente Repetido', 0, 0, 1, 'NAO', 896.5, null, null, '1091234567', '', 'Leandro'],
  ]);
  const plan = planSyncImport(parsed, []);

  assert.equal(plan.rows.length, 1);
  assert.equal(plan.duplicates.length, 1);
  assert.match(plan.duplicates[0].reason, /já existe em outra linha do arquivo|número de reserva/i);
});

test('hash SHA-256 e chave de idempotência são estáveis e determinísticas', async () => {
  const hash = await sha256Hex(new TextEncoder().encode('abc'));
  assert.equal(hash, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

  const uuid = uuidFromDigest(hash);
  assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(uuidFromDigest(hash), uuid);

  const first = await syncIdempotencyKey('11111111-1111-4111-8111-111111111111', 'a.xlsx', hash);
  const second = await syncIdempotencyKey('11111111-1111-4111-8111-111111111111', 'a.xlsx', hash);
  const other = await syncIdempotencyKey('11111111-1111-4111-8111-111111111111', 'a.xlsx', `${hash}0`);

  assert.equal(first, second, 'mesmo arquivo e mesmo evento geram a mesma chave');
  assert.notEqual(first, other, 'versões diferentes do arquivo geram chaves diferentes');
  assert.throws(() => uuidFromDigest('abc'), /Digest SHA-256 inválido/);
});

test('validação de conteúdo: apenas assinatura XLSX (ZIP) é aceita', () => {
  assert.equal(hasXlsxSignature(new Uint8Array([0x50, 0x4b, 0x03, 0x04])), true);
  assert.equal(hasXlsxSignature(new Uint8Array([0x50, 0x4b, 0x03])), false);
  assert.equal(hasXlsxSignature(new TextEncoder().encode('nome;total\n')), false);
  assert.equal(hasXlsxSignature(new Uint8Array()), false);
});

test('nome de arquivo exige .xlsx e rejeita separadores de caminho', () => {
  assert.equal(validateSyncFileName('RESERVAS NATAL 2026.xlsx').ok, true);
  assert.equal(validateSyncFileName('RESERVAS NATAL 2026.xls').ok, false);
  assert.equal(validateSyncFileName('pasta/RESERVAS.xlsx').ok, false);
  assert.equal(validateSyncFileName('').ok, false);
});

test('metas de sincronização usam caminhos relativos documentados', () => {
  assert.deepEqual(
    SYNC_TARGETS.map((target) => target.relativePath),
    [
      '2026/1 - CEIA NATAL/RESERVAS NATAL 2026.xlsx',
      '2026/2 - CEIA REVEILLON/RESERVAS REVEILLON 2026.xlsx',
    ],
  );
  assert.equal(SYNC_TARGETS[0].eventName, 'Natal');
  assert.equal(SYNC_TARGETS[1].eventName, 'Réveillon');
});

test('comparação de nomes de pasta ignora acentos e caixa', () => {
  assert.equal(normalizeEntryName('2 - CEIA REVEILLON'), normalizeEntryName('2 - Ceia Réveillon'));
  assert.equal(normalizeEntryName('RESERVAS  NATAL 2026.xlsx'), 'reservas natal 2026.xlsx');
});

const NATAL_TARGET = SYNC_TARGETS[0];
const NATAL_EVENT_ID = '11111111-1111-4111-8111-111111111111';

function fileHandle(bytes: Uint8Array<ArrayBuffer>, lastModified = 7) {
  const file = new File([bytes], NATAL_TARGET.fileName, { lastModified });
  return { kind: 'file' as const, name: file.name, getFile: async () => file };
}

async function storedWorkbook(content: string, patch: Partial<StoredFile>): Promise<{
  bytes: Uint8Array<ArrayBuffer>;
  previous: StoredFile;
}> {
  const bytes = new Uint8Array(workbookBuffer([[HEADER[0], content]]));
  const hash = await sha256Hex(bytes);
  return {
    bytes,
    previous: {
      ...createFileState(NATAL_TARGET.key),
      sha256: hash,
      status: 'review',
      message: 'linhas a corrigir',
      sizeBytes: bytes.byteLength,
      lastModified: 7,
      lastSyncedAt: 111,
      ...patch,
    },
  };
}

function failingFetch(): typeof fetch {
  return (async () => {
    throw new Error('A sincronização não deveria transmitir arquivos sem alteração.');
  }) as typeof fetch;
}

test('arquivo inalterado mantém o estado de revisão necessária', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = failingFetch();
  try {
    const { bytes, previous } = await storedWorkbook('natal', {});
    const result = await syncFile({
      target: NATAL_TARGET,
      handle: fileHandle(bytes),
      eventId: NATAL_EVENT_ID,
      actor: { employeeId: null },
      previous,
    });

    assert.equal(result.status, 'review');
    assert.match(result.message, /continua com linhas a corrigir/);
    assert.equal(result.lastSyncedAt, previous.lastSyncedAt);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('arquivo inalterado sem pendência fica "sem alterações"', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = failingFetch();
  try {
    const { bytes, previous } = await storedWorkbook('natal', { status: 'synced' });
    const result = await syncFile({
      target: NATAL_TARGET,
      handle: fileHandle(bytes),
      eventId: NATAL_EVENT_ID,
      actor: { employeeId: null },
      previous,
    });

    assert.equal(result.status, 'unchanged');
    assert.match(result.message, /Sem alterações/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('planilha acima do limite de envio falha com mensagem clara e sem transmissão', async () => {
  const originalFetch = globalThis.fetch;
  let posted = 0;
  globalThis.fetch = (async () => {
    posted += 1;
    throw new Error('Arquivo acima do limite não deveria ser transmitido.');
  }) as typeof fetch;

  try {
    const bytes = new Uint8Array(SYNC_EXCEL_MAX_BYTES + 1);
    bytes.set([0x50, 0x4b, 0x03, 0x04]);
    const result = await syncFile({
      target: NATAL_TARGET,
      handle: fileHandle(bytes),
      eventId: NATAL_EVENT_ID,
      actor: { employeeId: null },
      previous: undefined,
    });

    assert.equal(posted, 0);
    assert.equal(result.status, 'error');
    assert.match(result.message, /4\.0 MB/);
    assert.match(result.message, /limite por envio \u00e9 4 MB/);
    assert.match(result.message, /importa\u00e7\u00e3o manual/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('resposta de revisão com conflito de nome importa o resto e mantém a revisão visível', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        result: null,
        sync: {
          fileName: NATAL_TARGET.fileName,
          eventId: NATAL_EVENT_ID,
          fileHash: 'b'.repeat(64),
          sizeBytes: 10,
          status: 'review',
          imported: 2,
          preserved: 1,
          duplicates: [],
          conflicts: [
            {
              rowNumber: 6,
              guestName: 'Maria Vanessa',
              reason: 'Já existe "Maria Vanessa" neste evento com R$ 1.000,00, mas a planilha traz R$ 2.000,00.',
            },
          ],
          blocked: [],
          warnings: [],
          rowsInFile: 5,
        },
      }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    )) as typeof fetch;

  try {
    const { bytes, previous } = await storedWorkbook('natal', { sha256: 'e'.repeat(64) });
    const result = await syncFile({
      target: NATAL_TARGET,
      handle: fileHandle(bytes),
      eventId: NATAL_EVENT_ID,
      actor: { employeeId: null },
      previous,
    });

    assert.equal(result.status, 'review');
    assert.equal(result.imported, 2);
    assert.match(result.message, /2 reserva\(s\) importada\(s\)/);
    assert.match(result.message, /dados diferentes/);
    assert.match(result.message, /Maria Vanessa/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('arquivo alterado é enviado e o resultado de revisão é registrado', async () => {
  const originalFetch = globalThis.fetch;
  let posted = 0;
  globalThis.fetch = (async () => {
    posted += 1;
    return new Response(
      JSON.stringify({
        result: null,
        sync: {
          fileName: NATAL_TARGET.fileName,
          eventId: NATAL_EVENT_ID,
          fileHash: 'a'.repeat(64),
          sizeBytes: 10,
          status: 'review',
          imported: 0,
          preserved: 2,
          duplicates: [],
          blocked: [{ rowNumber: 4, guestName: 'Sem Total', reason: 'Valor total em branco.' }],
          warnings: [],
          rowsInFile: 5,
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    const { bytes, previous } = await storedWorkbook('natal', { sha256: 'f'.repeat(64) });
    const result = await syncFile({
      target: NATAL_TARGET,
      handle: fileHandle(bytes),
      eventId: NATAL_EVENT_ID,
      actor: { employeeId: null },
      previous,
    });

    assert.equal(posted, 1);
    assert.equal(result.status, 'review');
    assert.equal(result.preserved, 2);
    assert.equal(result.sha256, await sha256Hex(bytes), 'hash da versão enviada é registrado');
    assert.match(result.message, /Valor total em branco/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
