import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createMotionPresets, motionTiming } from '../lib/ui/motion.ts';

test('motion centralizado: duração dentro das faixas e stagger limitado', () => {
  assert.ok(motionTiming.crossfade >= 160 && motionTiming.crossfade <= 200);
  assert.ok(motionTiming.page >= 160 && motionTiming.page <= 200);
  assert.ok(motionTiming.modal >= 200 && motionTiming.modal <= 240);
  assert.ok(motionTiming.drawer >= 160 && motionTiming.drawer <= 240);
  assert.ok(motionTiming.fast <= 150);
  assert.ok(motionTiming.stagger >= 25 && motionTiming.stagger <= 35);
  assert.ok(motionTiming.staggerLimit > 0 && motionTiming.staggerLimit <= 12);

  const presets = createMotionPresets(false);
  assert.equal(presets.fade.initial.opacity, 0);
  assert.equal(presets.modal.animate.scale, 1);
  assert.deepEqual(presets.drawer('vertical').animate, {
    x: 0,
    y: 0,
    opacity: 1,
    transition: presets.drawer('vertical').animate.transition,
  });
  assert.ok(presets.cardHover.whileHover!.scale <= 1.015);
  assert.ok(presets.cardHover.whileTap!.scale < 1);
  assert.ok(presets.press.whileTap!.scale <= 1);
  assert.deepEqual(presets.staggerItem(motionTiming.staggerLimit), {});
  assert.match(
    String(presets.staggerItem(3).transition!.delay),
    /^0\.0[89]|^0\.1/,
  );
});

test('motion centralizado: prefers-reduced-motion zera movimento', () => {
  const presets = createMotionPresets(true);
  assert.equal(presets.page.initial.y, 0);
  assert.equal(presets.modal.initial.scale, 1);
  assert.equal(
    (presets.modal.animate.transition as { duration?: number }).duration,
    0,
  );
  assert.equal(presets.drawer('horizontal').initial.x, 0);
  assert.equal(presets.drawer('vertical').initial.y, 0);
  assert.equal(presets.cardHover.whileHover, undefined);
  assert.equal(presets.cardHover.whileTap, undefined);
  assert.equal(presets.press.whileTap, undefined);
  assert.equal(presets.staggerItem(0).initial!.y, 0);
  assert.equal(presets.staggerItem(0).transition!.delay, 0);
  assert.deepEqual(presets.layout, { duration: 0 });

  const css = fs
    .readFile(path.resolve('app/globals.css'), 'utf8')
    .then((content) => content);
  return css.then((content) => {
    assert.match(content, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(content, /\.card-interactive:hover,\s*\.card-interactive:active/);
    assert.match(content, /\.skeleton::after\s*{[^}]*animation: none/);
  });
});

test('motion: sem blur/backdrop animado e sem filtros em transições', async () => {
  const motionSource = await fs.readFile(path.resolve('lib/ui/motion.ts'), 'utf8');
  assert.doesNotMatch(motionSource, /\bfilter\s*:/);
  assert.doesNotMatch(motionSource, /backdropFilter/);
  assert.doesNotMatch(motionSource, /blur\(/);

  const css = await fs.readFile(path.resolve('app/globals.css'), 'utf8');
  const backdropMatches = css.match(/(?<!-webkit-)backdrop-filter:\s*blur\(/g) ?? [];
  assert.equal(backdropMatches.length, 1);
  assert.match(css, /\.modal-backdrop\s*{[^}]*backdrop-filter:\s*blur\(/);
  assert.doesNotMatch(css, /transition[^;]*filter/i);

  const tableMap = await fs.readFile(
    path.resolve('components/tables/table-map.tsx'),
    'utf8',
  );
  assert.doesNotMatch(tableMap, /transition-\[[^\]]*filter/i);
  assert.match(tableMap, /TOUCH_DRAG_THRESHOLD = 10/);
  assert.match(tableMap, /MOUSE_DRAG_THRESHOLD = 6/);
  assert.match(tableMap, /setPointerCapture/);
  assert.match(tableMap, /onLostPointerCapture/);

  const drawer = await fs.readFile(path.resolve('components/ui/drawer.tsx'), 'utf8');
  assert.match(drawer, /nonModal \? 'pointer-events-none' : 'modal-backdrop'/);
  assert.doesNotMatch(drawer, /blur\(/);
  assert.doesNotMatch(drawer, /backdrop-filter/);
});

test('motion: identidade e motion aplicados nas telas principais', async () => {
  const dashboard = await fs.readFile(
    path.resolve('app/(painel)/dashboard/dashboard-client.tsx'),
    'utf8',
  );
  assert.match(dashboard, /<motion\.div/);
  assert.match(dashboard, /staggerItem/);
  assert.match(dashboard, /event-card/);

  const reservations = await fs.readFile(
    path.resolve('app/(painel)/reservas/reservas-client.tsx'),
    'utf8',
  );
  assert.match(reservations, /layoutId="reservations-period-indicator"/);
  assert.match(reservations, /resolveEventIdentityForEdition/);
  assert.match(reservations, /event-chip/);
  assert.match(reservations, /Período atual/);
  assert.match(reservations, /Histórico/);
});
