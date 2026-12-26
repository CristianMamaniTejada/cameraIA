import assert from 'node:assert/strict';
import test from 'node:test';
import { createPen, smoothLine, strokeOutline, traceOutline, UNIT } from './freehand.js';

const ASPECT = 9 / 16;
const MS = 1e6;

/** Mano vertical de 21 puntos con las yemas de pulgar e índice en (x, y), o abierta con la palma ahí. Medidas en altos. */
function hand(kind, x, y, side = 'Right') {
  const at = {
    pinch: { 0: [0.03, 0.17], 4: [0.004, 0], 8: [-0.004, 0], 2: [-0.03, 0.1], 5: [0.01, 0.07], 6: [0.02, 0.01], 9: [0.03, 0.06], 17: [0.08, 0.08] },
    apart: { 0: [0.03, 0.17], 4: [-0.05, 0.02], 8: [0.02, -0.04], 2: [-0.03, 0.1], 5: [0.01, 0.07], 6: [0.02, 0.01], 9: [0.03, 0.06], 17: [0.08, 0.08] },
    open: {
      0: [0, 0.1], 1: [-0.03, 0.07], 2: [-0.05, 0.04], 3: [-0.07, 0.02], 4: [-0.09, 0], 5: [-0.03, 0], 6: [-0.04, -0.04], 7: [-0.045, -0.06], 8: [-0.05, -0.08],
      9: [0, -0.01], 10: [0, -0.05], 11: [0, -0.075], 12: [0, -0.1], 13: [0.02, 0], 14: [0.025, -0.04], 15: [0.03, -0.06], 16: [0.035, -0.08],
      17: [0.04, 0.02], 18: [0.05, -0.01], 19: [0.055, -0.03], 20: [0.06, -0.045],
    },
  }[kind];
  const pts = Array.from({ length: 21 }, (_, i) => {
    const [dx, dy] = at[i] ?? [0.05, 0.07]; // dedos recogidos
    return [x + dx / ASPECT, y + dy, 0];
  });
  return { side, score: 0.9, pts };
}

/** Lápiz al que se le da una lista de manos por cada instante, en milisegundos, y que junta lo que devuelve. */
function session() {
  const pen = createPen();
  const all = { done: [], wipes: 0, last: null };
  return {
    all,
    see(ms, ...hands) {
      const out = pen.update({ t_ns: 1e12 + ms * MS, hands, pose: null, face: null, width: 1080, height: 1920 });
      all.done.push(...out.done);
      all.wipes += out.wipe ? 1 : 0;
      all.last = out;
      return out;
    },
  };
}

const finite = (outlines) => outlines.every((o) => o.length > 2 && o.every((p) => p.length === 2 && p.every(Number.isFinite)));

/** Vueltas del contorno alrededor de un punto: distinto de cero es que queda relleno. */
function winding(outlines, [x, y]) {
  let turns = 0;
  for (const o of outlines) {
    o.forEach((a, i) => {
      const b = o[(i + 1) % o.length];
      const side = (b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1]);
      if (a[1] <= y && b[1] > y && side > 0) turns += 1;
      if (a[1] > y && b[1] <= y && side < 0) turns -= 1;
    });
  }
  return turns;
}

test('el trazo sigue con una detección perdida y termina al soltar, sin gancho', () => {
  const s = session();
  [0, 60, 130, 190].forEach((t, i) => s.see(t, hand('pinch', 0.3 + i * 0.03, 0.5)));
  s.see(255); // no se vio la mano
  [320, 380, 450].forEach((t, i) => s.see(t, hand('pinch', 0.45 + i * 0.03, 0.5)));
  assert.equal(s.all.done.length, 0);
  assert.equal(s.all.last.live.length, 1);
  s.see(510, hand('apart', 0.53, 0.5));
  s.see(570, hand('apart', 0.53, 0.5));
  assert.equal(s.all.done.length, 1);
  const { points } = s.all.done[0];
  assert.ok(points.at(0)[0] < 0.31 && points.at(-1)[0] > 0.49 && points.at(-1)[0] < 0.515, `termina en ${points.at(-1)[0]}`);
  assert.ok(points.every((p) => Math.abs(p[1] - 0.5) < 0.005));
});

test('una sola detección con los dedos separados no corta, y un pellizco visto una sola vez no pinta', () => {
  const s = session();
  s.see(0, hand('pinch', 0.4, 0.5));
  s.see(60, hand('pinch', 0.42, 0.5));
  s.see(120, hand('apart', 0.44, 0.5));
  s.see(180, hand('pinch', 0.46, 0.5));
  assert.equal(s.all.done.length, 0);
  assert.equal(s.all.last.live.length, 1);
  const other = session();
  other.see(0, hand('pinch', 0.4, 0.5));
  other.see(60, hand('apart', 0.4, 0.5));
  other.see(120, hand('apart', 0.4, 0.5));
  assert.equal(other.all.done.length, 0);
});

test('sin ver la mano más tiempo, o tras un salto grande, empieza otro trazo en vez de cruzar la imagen', () => {
  for (const [pause, x] of [[400, 0.36], [60, 0.85], [130, 0.85]]) {
    const s = session();
    [0, 60, 120].forEach((t, i) => s.see(t, hand('pinch', 0.2 + i * 0.03, 0.5)));
    [0, 60, 120, 180, 240].forEach((t) => s.see(120 + pause + t, hand('pinch', x, 0.5)));
    s.see(1500);
    assert.equal(s.all.done.length, 2, `pausa ${pause}, hasta ${x}`);
    for (const { points } of s.all.done) {
      points.forEach((p, i) => assert.ok(!i || Math.abs(p[0] - points[i - 1][0]) < 0.2));
    }
  }
});

test('mano abierta un segundo: avisa del avance, borra una vez y no repite hasta cerrarla', () => {
  const s = session();
  let before = -1;
  for (let t = 0; t < 1000; t += 60) {
    const { erase, wipe } = s.see(t, hand('open', 0.5, 0.5));
    assert.equal(wipe, false);
    assert.ok(erase.progress > before && erase.progress < 1);
    before = erase.progress;
  }
  for (let t = 1020; t < 3000; t += 60) s.see(t, hand('open', 0.5, 0.5));
  assert.equal(s.all.wipes, 1);
});

test('el borrado se cancela al cerrar la mano, al moverla o si la otra está dibujando', () => {
  const s = session();
  for (let t = 0; t <= 840; t += 60) s.see(t, hand('open', 0.5, 0.5));
  assert.ok(s.all.last.erase.progress > 0.8);
  assert.equal(s.see(900, hand('apart', 0.5, 0.5)).erase, null);
  assert.equal(s.see(960, hand('open', 0.5, 0.5)).erase.progress, 0, 'vuelve a contar desde cero');

  const passing = session();
  for (let t = 0; t <= 1800; t += 60) passing.see(t, hand('open', 0.1 + t / 2500, 0.5));
  assert.equal(passing.all.wipes, 0);

  const both = session();
  for (let t = 0; t <= 1800; t += 60) both.see(t, hand('open', 0.25, 0.5, 'Left'), hand('pinch', 0.6 + t / 9000, 0.5));
  assert.equal(both.all.wipes, 0);
  assert.equal(both.all.last.live.length, 1);
});

test('dos manos dibujan a la vez sin mezclarse, aunque cambie su orden', () => {
  const s = session();
  for (let i = 0; i < 12; i += 1) {
    const pair = [hand('pinch', 0.25, 0.3 + i * 0.02, 'Left'), hand('pinch', 0.7, 0.7 - i * 0.02)];
    s.see(i * 65, ...(i % 2 ? pair.reverse() : pair));
  }
  assert.equal(s.all.last.live.length, 2);
  s.see(2000);
  assert.equal(s.all.done.length, 2);
  for (const { points } of s.all.done) assert.ok(points.every((p) => Math.abs(p[0] - points[0][0]) < 0.01) && points.length > 8);
});

test('el temblor con la mano quieta se queda en un punto y el reloj de otro celular corta el trazo', () => {
  const s = session();
  for (let i = 0; i < 30; i += 1) s.see(i * 65, hand('pinch', 0.5 + Math.sin(i * 9) * 0.001, 0.5 + Math.cos(i * 7) * 0.001));
  assert.ok(s.all.last.live[0].points.length <= 2);
  s.see(-5000, hand('pinch', 0.5, 0.5));
  assert.equal(s.all.done.length, 1);
});

test('un trazo muy largo se cierra por partes y sigue sin saltos', () => {
  const s = session();
  for (let i = 0; i < 700; i += 1) s.see(i * 65, hand('pinch', 0.5 + 0.2 * Math.cos(i / 8), 0.5 + 0.2 * Math.sin(i / 8)));
  s.see(60_000);
  assert.equal(s.all.done.length, 3);
  s.all.done.slice(1).forEach(({ points }, i) => assert.deepEqual(points[0], s.all.done[i].points.at(-1)));
});

test('contorno: sin NaN con ninguno, uno, dos o puntos repetidos', () => {
  const options = { size: 0.016, aspect: ASPECT };
  const p = [0.5, 0.5, 0.5];
  assert.deepEqual(strokeOutline([], options), []);
  assert.deepEqual(strokeOutline([[NaN, 0.5, 0.5]], options), []);
  for (const points of [[p], [p, [0.6, 0.5, 0.5]], [p, p], [p, p, p, [0.6, 0.6, 0.5], [0.6, 0.6, 0.5]], [p, [0.6, 0.5, 0.5], p], [[0.5, 0.5], [0.52, NaN], [0.6, 0.6]]]) {
    const outlines = strokeOutline(points, options);
    assert.ok(outlines.length > 0 && finite(outlines), JSON.stringify(points));
    assert.notEqual(winding(outlines, [0.5 * ASPECT * UNIT + 0.1, 0.5 * UNIT + 0.1]), 0);
  }
  const calls = [];
  const path = { moveTo: (...a) => calls.push(a), quadraticCurveTo: (...a) => calls.push(a), closePath() {} };
  traceOutline(path, strokeOutline([p], options));
  assert.ok(calls.flat().every(Number.isFinite));
});

test('contorno: un garabato con esquinas y vueltas queda relleno de punta a punta', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let n = 0; n < 60; n += 1) {
    const points = [[0.5, 0.5, 0.5]];
    const reachOf = n % 2 ? 0.03 : 0.2;
    for (let i = 0; i < 25; i += 1) points.push([...points.at(-1).slice(0, 2).map((v) => v + (random() - 0.5) * reachOf), random()]);
    const size = [0.008, 0.016, 0.032][n % 3];
    const outlines = strokeOutline(points, { size, aspect: 1 });
    // El temblor se alisa hasta 5 unidades y un pico más corto que el grosor puede quedar recortado: basta con tinta cerca.
    const near = [[0, 0], ...Array.from({ length: 8 }, (_, i) => [Math.cos(i * 0.785), Math.sin(i * 0.785)].map((v) => v * (5 + size * UNIT * 0.3)))];
    for (const [x, y] of points) {
      assert.ok(near.some(([dx, dy]) => winding(outlines, [x * UNIT + dx + 0.013, y * UNIT + dy + 0.017]) !== 0), `garabato ${n}`);
    }
  }
});

test('un círculo con pocas muestras sale curvo y liso', () => {
  const at = (i) => [500 + 200 * Math.cos((i * Math.PI) / 5), 500 + 200 * Math.sin((i * Math.PI) / 5), 0.5];
  const line = smoothLine(Array.from({ length: 11 }, (_, i) => at(i)), 10); // diez muestras por vuelta
  const inner = line.slice(20, -20); // las puntas no tienen vecino que diga hacia dónde curvarse
  for (const [x, y] of inner) assert.ok(Math.abs(Math.hypot(x - 500, y - 500) - 200) < 4);
  for (let i = 2; i < inner.length; i += 1) {
    const [a, b, c] = inner.slice(i - 2, i + 1);
    const turn = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]);
    assert.ok(Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) < 0.15, 'ninguna esquina');
  }
});
