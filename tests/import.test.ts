import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  buildExistingImportIndex,
  parseImportSheet,
  parseMoneyCell,
  previewSummary,
} from '../lib/import/parse.ts';

test('interpreta valores monetários da planilha sem float acumulado', () => {
  assert.deepEqual(parseMoneyCell('R$ 2.343,12').cents, 234312);
  assert.deepEqual(parseMoneyCell('1.171,56').cents, 117156);
  assert.deepEqual(parseMoneyCell(2343.12).cents, 234312);
  assert.deepEqual(parseMoneyCell('937.25').cents, 93725);
  assert.equal(parseMoneyCell('').cents, null);
  assert.equal(parseMoneyCell('').empty, true);
  const text = parseMoneyCell('aguardando pgto');
  assert.equal(text.cents, null);
  assert.equal(text.hasText, true);
});

function workbookBuffer(rows: unknown[][]): ArrayBuffer {
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Natal');
  return XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

const header = [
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

test('pré-visualização sinaliza pagamento vazio, texto e duplicidade', () => {
  const buffer = workbookBuffer([
    ['RESERVAS NATAL'],
    [],
    header,
    [1, '', 'Maria Vanessa', 0, 1, 2, 'SIM', 2343.12, 1171.56, 1171.56, '1091357196', '(43) 8416-6734', 'Leandro'],
    [2, '', 'Fabio Malagó', 0, 1, 2, 'SIM', 2343.12, 'aguardando pgto', '', '1090704852', '', 'Leandro'],
    [3, '', 'Sem Pagamento', 0, 0, 2, 'NAO', 1793, '', 1793, '', '', 'Bruna'],
    [4, '', 'Maria Vanessa', 0, 1, 2, 'SIM', 2343.12, 1171.56, 1171.56, '1091357196', '', 'Leandro'],
  ]);

  const index = buildExistingImportIndex([], [{ name: 'Leandro' }, { name: 'Bruna' }]);
  const preview = parseImportSheet(buffer, 'planilha-natal-2026.xlsx', index);

  assert.equal(preview.eventName, 'Natal');
  assert.equal(preview.rows.length, 4);
  assert.equal(preview.rows[0].severity, 'ok');
  assert.equal(preview.rows[0].totalCents, 234312);
  assert.equal(preview.rows[0].paidCents, 117156);

  assert.equal(preview.rows[1].paidCents, null);
  assert.equal(preview.rows[1].severity, 'review');
  assert.ok(preview.rows[1].flags.includes('pagamento_texto'));

  assert.equal(preview.rows[2].paidCents, null);
  assert.equal(preview.rows[2].severity, 'review');
  assert.ok(preview.rows[2].flags.includes('pagamento_vazio'));

  assert.equal(preview.rows[3].severity, 'duplicate');
  assert.equal(preview.rows[3].selected, false);
  assert.match(preview.rows[3].duplicateReason ?? '', /1091357196/);

  const summary = previewSummary(preview.rows);
  assert.equal(summary.ready, 1);
  assert.equal(summary.review, 2);
  assert.equal(summary.duplicate, 1);
  assert.equal(summary.error, 0);
});

test('linhas sem convidados ou com total em branco bloqueiam importação', () => {
  const buffer = workbookBuffer([
    header,
    [1, '', 'Sem convidados', 0, 0, 0, 'NAO', 0, 0, 0, '', '', 'Leandro'],
    [2, '', 'Sem total', 0, 0, 2, 'NAO', '', 0, '', '', '', 'Leandro'],
  ]);
  const preview = parseImportSheet(buffer, 'reveillon.xlsx', buildExistingImportIndex([], []));
  assert.equal(preview.eventName, 'Réveillon');
  assert.equal(preview.rows[0].severity, 'error');
  assert.equal(preview.rows[1].severity, 'error');
});

test('detecta duplicidade contra registros existentes', () => {
  const buffer = workbookBuffer([
    header,
    [1, '', 'Cliente Existente', 0, 0, 2, 'NAO', 2178, 1089, 1089, '1091004463', '', 'Leandro'],
  ]);
  const index = buildExistingImportIndex(
    [
      {
        bookingCode: '1091004463',
        guestName: 'Cliente Existente',
        eventName: 'Réveillon',
        totalCents: 217800,
      },
    ],
    [{ name: 'Leandro' }],
  );
  const preview = parseImportSheet(buffer, 'reveillon-2027.xlsx', index);
  assert.equal(preview.rows[0].severity, 'duplicate');
  assert.match(preview.rows[0].duplicateReason ?? '', /já existe no sistema/);
});

test('importação manual aceita tipo novo e compara com o preço da edição', () => {
  const buffer = workbookBuffer([
    header,
    [1, '', 'Cliente Páscoa', 0, 1, 2, 'NAO', 375, 0, 375, '', '', 'Leandro'],
  ]);
  const preview = parseImportSheet(
    buffer,
    'planilha-pascoa-2027.xlsx',
    buildExistingImportIndex([], [{ name: 'Leandro' }]),
    {
      eventName: 'Páscoa',
      eventId: '11111111-1111-4111-8111-111111111111',
      adultPriceCents: 15000,
      childPriceCents: 7500,
    },
  );
  assert.equal(preview.eventName, 'Páscoa');
  assert.equal(preview.rows[0].totalCents, 37500);
  assert.ok(!preview.rows[0].flags.includes('historical_price_differs_from_current'));

  const diverging = parseImportSheet(
    buffer,
    'planilha-pascoa-2027.xlsx',
    buildExistingImportIndex([], [{ name: 'Leandro' }]),
    {
      eventName: 'Páscoa',
      eventId: '11111111-1111-4111-8111-111111111111',
      adultPriceCents: 20000,
      childPriceCents: 10000,
    },
  );
  assert.ok(diverging.rows[0].flags.includes('historical_price_differs_from_current'));
});
