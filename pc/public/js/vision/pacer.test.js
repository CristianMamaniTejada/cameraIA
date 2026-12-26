import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPacer } from '../pacer.js';

const FRAME = 1000 / 30;
const REFRESH = 1000 / 60;

/** Simula una pantalla de 60 Hz. `late(i)` es lo que tarda en llegar el cuadro i. */
function play(count, late, { paced = true } = {}) {
  const dropped = [];
  const pacer = createPacer({ drop: (f) => dropped.push(f.i) });
  const arrivals = [];
  // Por un mismo enlace nadie se adelanta: si un cuadro se atrasa, los siguientes llegan detrás.
  for (let i = 0; i < count; i++) arrivals.push({ i, t: 5000 + i * FRAME, at: Math.max(i * FRAME + late(i), arrivals.at(-1)?.at ?? 0) });
  const shown = [];
  let newest = null;
  for (let now = 0.5; now < count * FRAME + 200; now += REFRESH) {
    while (arrivals.length && arrivals[0].at <= now) {
      const { i, t, at } = arrivals.shift();
      newest = { i, tNs: t * 1e6 };
      if (paced) pacer.push(newest, at);
    }
    const frame = paced ? pacer.take(now) : newest;
    if (!paced) newest = null;
    if (frame) shown.push({ i: frame.i, at: now, wait: now - frame.i * FRAME });
  }
  const uneven = shown.slice(1).filter((s, k) => Math.abs(s.at - shown[k].at - (s.i - shown[k].i) * FRAME) > 9).length / (shown.length - 1);
  return { shown, dropped, uneven };
}

/** Azar repetible. */
const noise = (i) => { const v = Math.sin(i * 127.1 + 3) * 43758.5453; return v - Math.floor(v); };

test('una llegada a saltos se muestra a ritmo parejo', () => {
  const late = (i) => 10 + 20 * noise(i);
  assert.ok(play(300, late, { paced: false }).uneven > 0.3);
  const { uneven, shown } = play(300, late);
  assert.ok(uneven < 0.08, `a destiempo ${uneven}`);
  assert.ok(shown.length > 285);
});

test('con llegada pareja casi no agrega retraso', () => {
  const { shown, uneven } = play(150, () => 10);
  assert.ok(uneven < 0.02);
  assert.ok(Math.max(...shown.map((s) => s.wait)) < 10 + REFRESH + 9);
});

test('la espera tiene un tope aunque la red sea mala', () => {
  const { shown } = play(300, (i) => (i % 3 ? 10 : 90));
  const waits = shown.slice(100).map((s) => s.wait).sort((a, b) => a - b);
  assert.ok(waits[waits.length >> 1] < 10 + 30 + 2 * REFRESH);
});

test('cada cuadro se muestra o se devuelve, y en orden', () => {
  const { shown, dropped } = play(200, (i) => (i === 60 ? 300 : 12));
  assert.equal(new Set([...shown.map((s) => s.i), ...dropped]).size, 200);
  assert.ok(shown.every((s, k) => !k || s.i > shown[k - 1].i));
});

test('otro reloj empieza de nuevo sin quedarse esperando', () => {
  const pacer = createPacer({ drop() {} });
  pacer.push({ tNs: 9e12 }, 100);
  assert.ok(pacer.take(110));
  pacer.push({ tNs: 1e9 }, 140);
  assert.ok(pacer.take(150));
  assert.equal(pacer.waiting, false);
});
