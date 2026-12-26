import assert from 'node:assert/strict';
import test from 'node:test';
import { createCrossing, createMultiTracker } from './multi-track.js';

const MS = 1e6;
const STEP = 140; // ms entre resultados del detector

/** Caja por su centro. */
const box = (cx, cy, { w = 0.1, h = 0.2, score = 0.8, label = 'person' } = {}) => ({ label, score, x: cx - w / 2, y: cy - h / 2, w, h });
const middle = (o) => o.x + o.w / 2;
const at = (list, cx) => list.reduce((a, b) => (Math.abs(middle(a) - cx) < Math.abs(middle(b) - cx) ? a : b));
/** Azar repetible entre -1 y 1. */
function dice(seed) {
  let n = seed;
  return () => {
    n = (n * 1103515245 + 12345) % 2147483648;
    return (n / 2147483648) * 2 - 1;
  };
}

test('un objeto nuevo recibe número a la segunda detección y una falsa suelta no gasta ninguno', () => {
  const m = createMultiTracker();
  assert.deepEqual(m.update([box(0.8, 0.5)], 0), []);
  assert.deepEqual(m.update([], STEP * MS), []);
  assert.deepEqual(m.update([box(0.2, 0.5)], 2 * STEP * MS), []);
  const [only, ...rest] = m.update([box(0.2, 0.5)], 3 * STEP * MS);
  assert.equal(rest.length, 0);
  assert.equal(only.id, 1);
  assert.equal(only.lost, false);
  assert.deepEqual(only.trail.map((p) => p.t), [2 * STEP * MS, 3 * STEP * MS]);
  assert.deepEqual(Object.keys(only).sort(), ['h', 'id', 'label', 'lost', 'score', 'trail', 'w', 'x', 'y']);
});

test('dos personas que se cruzan conservan su número, aunque al taparse el detector vea una sola', () => {
  for (const hidden of [false, true]) {
    for (const speed of [0.2, 0.4, 0.7]) {
      const m = createMultiTracker();
      const noise = dice(7);
      const n = () => noise() * 0.004;
      let first;
      let last;
      for (let i = 0; 0.15 + speed * i * 0.14 <= 0.85; i += 1) {
        const x = speed * i * 0.14;
        const [a, b] = [box(0.15 + x + n(), 0.5 + n()), box(0.85 - x + n(), 0.52 + n())];
        const covered = hidden && Math.abs(0.7 - 2 * x) < 0.05;
        last = m.update(covered ? [b] : i % 2 ? [a, b] : [b, a], i * STEP * MS);
        if (i === 1) first = last;
      }
      const why = `velocidad ${speed}, ${hidden ? 'con' : 'sin'} oclusión`;
      assert.equal(first.length, 2, why);
      assert.equal(last.length, 2, why);
      assert.equal(at(last, 0.85).id, at(first, 0.15).id, why);
      assert.equal(at(last, 0.15).id, at(first, 0.85).id, why);
    }
  }
});

test('una oclusión breve no cambia el número y una larga sí', () => {
  const run = (hiddenMs) => {
    const m = createMultiTracker();
    let seen;
    let i = 0;
    for (; i < 6; i += 1) [seen] = m.update([box(0.1 + i * 0.03, 0.5)], i * STEP * MS);
    const until = i * STEP + hiddenMs;
    for (; i * STEP < until; i += 1) {
      const [gone] = m.update([], i * STEP * MS);
      if (gone) assert.equal(gone.lost, true);
    }
    m.update([box(0.1 + i * 0.03, 0.5)], i * STEP * MS);
    const now = m.update([box(0.1 + (i + 1) * 0.03, 0.5)], (i + 1) * STEP * MS);
    assert.equal(now.length, 1);
    assert.equal(now[0].lost, false);
    return [seen.id, now[0].id];
  };
  assert.deepEqual(run(420), [1, 1]);
  assert.deepEqual(run(1000), [1, 1]);
  assert.deepEqual(run(2300), [1, 2]);
});

test('quien se detuvo mientras estaba tapado también conserva su número', () => {
  const m = createMultiTracker();
  for (let i = 0; i < 6; i += 1) m.update([box(0.1 + i * 0.05, 0.5)], i * STEP * MS);
  for (let i = 6; i < 11; i += 1) m.update([], i * STEP * MS);
  const [back] = m.update([box(0.37, 0.5)], 11 * STEP * MS);
  assert.deepEqual([back.id, back.lost], [1, false]);
});

test('quien sale de la imagen no le deja su número al que entra después', () => {
  const m = createMultiTracker();
  for (let i = 0; i < 5; i += 1) m.update([box(0.75 + i * 0.05, 0.5)], i * STEP * MS);
  for (let i = 5; i < 9; i += 1) m.update([], i * STEP * MS);
  m.update([box(0.93, 0.5)], 9 * STEP * MS);
  assert.deepEqual(m.update([box(0.9, 0.5)], 10 * STEP * MS).map((o) => o.id), [2]);
});

test('los puntajes bajos sostienen a un seguido, pero no crean otros ni viven para siempre', () => {
  const m = createMultiTracker();
  const low = [box(0.3, 0.5, { score: 0.3 }), box(0.8, 0.5, { score: 0.35 })];
  m.update([box(0.3, 0.5)], 0, 0.5);
  m.update([box(0.3, 0.5)], STEP * MS, 0.5);
  for (let i = 2; i < 8; i += 1) {
    const list = m.update(low, i * STEP * MS, 0.5);
    assert.deepEqual(list.map((o) => [o.id, o.lost, o.score]), [[1, false, 0.3]]);
  }
  let list;
  for (let i = 8; i < 30; i += 1) list = m.update(low, i * STEP * MS, 0.5);
  assert.deepEqual(list, [], 'al subir la seguridad mínima, lo dudoso termina por irse');
});

test('algo que oscila alrededor de la seguridad mínima recibe un solo número', () => {
  const m = createMultiTracker();
  let list;
  for (let i = 0; i < 20; i += 1) list = m.update([box(0.5, 0.5, { score: i % 2 ? 0.4 : 0.5 })], i * STEP * MS, 0.45);
  assert.deepEqual(list.map((o) => [o.id, o.lost]), [[1, false]]);
});

test('el nombre no parpadea y dos nombres sobre la misma caja son un solo objeto', () => {
  const m = createMultiTracker();
  const cup = box(0.5, 0.5, { label: 'cup' });
  const bowl = box(0.502, 0.5, { label: 'bowl', score: 0.6 });
  m.update([cup], 0);
  m.update([cup], STEP * MS);
  assert.deepEqual(m.update([bowl], 2 * STEP * MS).map((o) => [o.id, o.label]), [[1, 'cup']]);
  assert.deepEqual(m.update([cup, bowl], 3 * STEP * MS).map((o) => [o.id, o.label]), [[1, 'cup']]);
  let list;
  for (let i = 4; i < 12; i += 1) list = m.update([bowl], i * STEP * MS);
  assert.deepEqual(list.map((o) => [o.id, o.label]), [[1, 'bowl']]);
});

test('con tiempos irregulares el número se mantiene y la predicción sigue el movimiento', () => {
  const m = createMultiTracker();
  const where = (ms) => 0.1 + 0.3 * (ms / 1000);
  let ms = 0;
  for (const wait of [0, 90, 210, 130, 340, 100, 180, 260, 120, 150]) {
    ms += wait;
    m.update([box(where(ms), 0.5)], ms * MS);
  }
  const [now] = m.at((ms + 120) * MS);
  assert.equal(now.id, 1);
  assert.ok(Math.abs(middle(now) - where(ms + 120)) < 0.01, `quedó en ${middle(now)} y va en ${where(ms + 120)}`);
});

test('al llegar una corrección el dibujo no salta', () => {
  const m = createMultiTracker();
  const noise = dice(3);
  const latency = 90;
  const queue = [];
  let before = null;
  let worst = 0;
  let onArrival = 0;
  for (let ms = 0; ms < 6000; ms += 33) {
    // Va, frena en seco a los 2 s y vuelve a los 3 s.
    const x = 0.2 + (ms < 2000 ? ms * 0.0002 : ms < 3000 ? 0.4 : 0.4 - (ms - 3000) * 0.0001);
    if (ms % 132 === 0) queue.push([ms, box(x + noise() * 0.004, 0.5 + noise() * 0.004)]);
    if (queue.length && ms - queue[0][0] >= latency) {
      const [t, seen] = queue.shift();
      const [shown] = m.at((ms - 33) * MS);
      m.update([seen], t * MS);
      const [again] = m.at((ms - 33) * MS);
      if (shown) onArrival = Math.max(onArrival, Math.hypot(shown.x - again.x, shown.y - again.y, shown.w - again.w));
    }
    const [now] = m.at(ms * MS);
    if (now && before) worst = Math.max(worst, Math.abs(middle(now) - middle(before)));
    before = now;
  }
  assert.ok(onArrival < 1e-9, `el mismo cuadro cambió ${onArrival}`);
  assert.ok(worst < 0.025, `entre dos cuadros se movió ${worst}`);
});

test('quieto con temblor, el dibujo tiembla menos que el detector', () => {
  const m = createMultiTracker();
  const noise = dice(11);
  const [raw, drawn] = [[], []];
  for (let i = 0; i < 80; i += 1) {
    const seen = box(0.5 + noise() * 0.005, 0.5);
    m.update([seen], i * STEP * MS);
    if (i < 10) continue;
    raw.push(middle(seen));
    drawn.push(middle(m.at((i * STEP + 110) * MS)[0]));
  }
  const spread = (list) => Math.sqrt(list.reduce((sum, v) => sum + (v - 0.5) ** 2, 0) / list.length);
  assert.ok(spread(drawn) < spread(raw) * 0.9, `${spread(drawn)} contra ${spread(raw)}`);
});

test('con otro reloj empieza de nuevo sin repetir números, y clear vuelve al 1', () => {
  const m = createMultiTracker();
  m.update([box(0.3, 0.5)], 5e12);
  assert.equal(m.update([box(0.3, 0.5)], 5e12 + STEP * MS)[0].id, 1);
  assert.equal(m.at(5e12 + 200 * MS).length, 1);
  assert.deepEqual(m.at(1e9), [], 'un cuadro del otro reloj no se dibuja con cajas viejas');
  assert.deepEqual(m.update([box(0.3, 0.5)], 1e9), []);
  assert.equal(m.update([box(0.3, 0.5)], 1e9 + STEP * MS)[0].id, 2);
  assert.equal(m.update([box(0.9, 0.5)], 1e9 + STEP * MS)[0].id, 2, 'el mismo resultado dos veces no cambia nada');
  m.clear();
  assert.deepEqual(m.at(1e9 + STEP * MS), []);
  m.update([box(0.3, 0.5)], 1e9);
  assert.equal(m.update([box(0.3, 0.5)], 1e9 + STEP * MS)[0].id, 1);
});

test('una caja imposible se ignora y sin resultados recientes no se dibuja', () => {
  const m = createMultiTracker();
  const odd = [box(0.5, 0.5, { w: 0 }), { ...box(0.5, 0.5), x: NaN }];
  m.update([box(0.3, 0.5), ...odd], 0);
  assert.equal(m.update([box(0.3, 0.5), ...odd], STEP * MS).length, 1);
  assert.deepEqual(m.at(1500 * MS), []);
});

// ---------- Cruces ----------

const floor = { a: { x: 0.1, y: 0.6 }, b: { x: 0.9, y: 0.6 } };
/** Seguido con el centro del borde de abajo en `(x, y)`. */
const foot = (id, x, y, more = {}) => ({ id, label: 'person', x: x - 0.05, y: y - 0.2, w: 0.1, h: 0.2, lost: false, ...more });

test('cruces: dos sentidos y por etiqueta, según el borde de abajo', () => {
  const c = createCrossing(floor);
  for (const y of [0.4, 0.5, 0.58]) assert.deepEqual(c.update([foot(1, 0.5, y)]), []);
  assert.deepEqual(c.update([foot(1, 0.5, 0.65), foot(2, 0.3, 0.8, { label: 'dog' })]), [{ id: 1, label: 'person', way: 'forward' }]);
  assert.deepEqual(c.update([foot(1, 0.5, 0.75), foot(2, 0.3, 0.5, { label: 'dog' })]), [{ id: 2, label: 'dog', way: 'back' }]);
  assert.deepEqual(c.update([foot(1, 0.5, 0.5)]), [{ id: 1, label: 'person', way: 'back' }]);
  assert.deepEqual({ ...c.counts, labels: Object.fromEntries(c.counts.labels) },
    { forward: 1, back: 2, labels: { person: { forward: 1, back: 1 }, dog: { forward: 0, back: 1 } } });
  c.line = { a: floor.b, b: floor.a };
  assert.deepEqual([c.counts.forward, c.counts.back], [0, 0]);
  c.update([foot(1, 0.5, 0.4)]);
  assert.equal(c.update([foot(1, 0.5, 0.8)])[0].way, 'back', 'al revés, los sentidos se cambian');
});

test('cruces: temblar sobre la línea no cuenta, y cruzar temblando cuenta una vez', () => {
  const [m, c] = [createMultiTracker(), createCrossing(floor)];
  const noise = dice(5);
  let i = 0;
  const go = (y) => c.update(m.update([box(0.5, y - 0.1 + noise() * 0.012)], (i += 1) * STEP * MS));
  for (let k = 0; k < 10; k += 1) go(0.5);
  for (let k = 0; k < 200; k += 1) go(0.6);
  assert.deepEqual([c.counts.forward, c.counts.back], [0, 0]);
  for (let k = 0; k <= 100; k += 1) go(0.6 + k * 0.001);
  assert.deepEqual([c.counts.forward, c.counts.back], [1, 0]);
});

test('cruces: pasar por fuera del tramo no cuenta, y un cuerpo cortado por el borde de la imagen sí', () => {
  const door = { a: { x: 0.5, y: 0.2 }, b: { x: 0.5, y: 0.5 } };
  const c = createCrossing(door);
  c.update([foot(1, 0.3, 0.9), foot(2, 0.3, 1, { y: 0.3, h: 0.7 })]);
  assert.deepEqual(c.update([foot(1, 0.7, 0.9), foot(2, 0.7, 1, { y: 0.3, h: 0.7 })]).map((e) => [e.id, e.way]), [[2, 'back']]);
});

test('cruces: quien cruza tapado cuenta una vez al volver, y un número nuevo no hereda nada', () => {
  const c = createCrossing(floor);
  c.update([foot(1, 0.5, 0.5)]);
  assert.deepEqual(c.update([foot(1, 0.5, 0.7, { lost: true })]), []);
  assert.equal(c.update([foot(1, 0.5, 0.75)]).length, 1);
  c.update([]);
  assert.deepEqual(c.update([foot(1, 0.5, 0.5)]), []);
});

test('cruces: sin línea, o con una de un solo punto, no pasa nada', () => {
  const c = createCrossing();
  assert.deepEqual(c.update([foot(1, 0.5, 0.5)]), []);
  c.line = { a: { x: 0.5, y: 0.6 }, b: { x: 0.5, y: 0.6 } };
  c.update([foot(1, 0.5, 0.5)]);
  assert.deepEqual(c.update([foot(1, 0.5, 0.8)]), []);
});
