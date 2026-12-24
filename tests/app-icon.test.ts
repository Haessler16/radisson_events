import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { THEME_COLORS } from '../lib/ui/theme-colors.ts';

function pngSize(buffer: Buffer): { width: number; height: number } {
  const signature = buffer.subarray(0, 8).toString('hex');
  assert.equal(signature, '89504e470d0a1a0a', 'assinatura PNG válida');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

test('ícones do app: formatos e dimensões finais conferem', async () => {
  const expected: Array<[string, number]> = [
    ['icon-32.png', 32],
    ['icon-192.png', 192],
    ['icon-512.png', 512],
    ['apple-touch-icon.png', 180],
  ];
  for (const [file, size] of expected) {
    const buffer = await fs.readFile(path.resolve('public', file));
    assert.deepEqual(pngSize(buffer), { width: size, height: size }, file);
  }
});

test('favicon.ico: contém 16, 32 e 48 px no mesmo arquivo', async () => {
  const buffer = await fs.readFile(path.resolve('public/favicon.ico'));
  assert.equal(buffer.readUInt16LE(0), 0, 'reservado');
  assert.equal(buffer.readUInt16LE(2), 1, 'tipo ICO');
  const count = buffer.readUInt16LE(4);
  assert.equal(count, 3);
  const sizes: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 16;
    sizes.push(buffer[entry] === 0 ? 256 : buffer[entry]);
  }
  assert.deepEqual(sizes, [16, 32, 48]);
});

test('metadata do App Router declara todos os ícones públicos', async () => {
  const layout = await fs.readFile(path.resolve('app/layout.tsx'), 'utf8');
  assert.match(layout, /icons:\s*{/);
  for (const icon of [
    '/favicon.ico',
    '/icon-32.png',
    '/icon-192.png',
    '/icon-512.png',
    '/apple-touch-icon.png',
  ]) {
    assert.ok(layout.includes(icon), `metadata deve referenciar ${icon}`);
  }
});

test('theme-color acompanha o canvas claro e escuro', async () => {
  const css = await fs.readFile(path.resolve('app/globals.css'), 'utf8');
  const rootBlock = css.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? '';
  const darkBlock = css.match(/\.dark\s*\{([\s\S]*?)\}/)?.[1] ?? '';
  assert.match(rootBlock, new RegExp(`--canvas:\\s*${THEME_COLORS.light}`, 'i'));
  assert.match(darkBlock, new RegExp(`--canvas:\\s*${THEME_COLORS.dark}`, 'i'));

  const layout = await fs.readFile(path.resolve('app/layout.tsx'), 'utf8');
  assert.match(layout, /themeColor:\s*THEME_COLORS\.light/);
  assert.match(layout, /<ThemeColorSync\s*\/>/);

  const toggle = await fs.readFile(path.resolve('components/ui/theme-toggle.tsx'), 'utf8');
  assert.ok(toggle.includes('THEME_STORAGE_KEY'));
});

test('sidebar não expõe o provedor do banco em produção', async () => {
  const sidebar = await fs.readFile(path.resolve('components/sidebar.tsx'), 'utf8');
  assert.doesNotMatch(sidebar, /Supabase/i);
  assert.match(sidebar, /Sincronizado/);
});
