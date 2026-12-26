import assert from 'node:assert/strict';
import test from 'node:test';
import { angle, blend, boxFrom, createGestureClassifier, inspectorArea, predict, trailSpeed } from './math.js';
import { createMotion } from './motion.js';
import { createTrackLog, trackLine } from './track-log.js';

const ASPECT = 9 / 16;

/** Mano en unidades iguales en x e y, con la muñeca en el origen y los dedos hacia arriba. */
function open() {
  const p = Array.from({ length: 21 }, () => [0, 0]);
  [p[1], p[2], p[3], p[4]] = [[-0.04, -0.03], [-0.07, -0.06], [-0.10, -0.08], [-0.13, -0.10]];
  for (let f = 0; f < 4; f += 1) [-0.15, -0.20, -0.235, -0.26].forEach((y, j) => { p[5 + f * 4 + j] = [-0.045 + 0.03 * f, y]; });
  return p;
}
function fist() {
  const p = open();
  for (let f = 0; f < 4; f += 1) {
    p[7 + f * 4] = [-0.045 + 0.03 * f, -0.14];
    p[8 + f * 4] = [-0.045 + 0.03 * f, -0.10];
  }
  p[4] = [-0.03, -0.11];
  return p;
}
function pinch(gap) {
  const p = open();
  [p[8], p[4]] = [[-0.09, -0.17], [-0.09 - gap, -0.17]];
  return p;
}
function hand(points, { degrees = 0, size = 1, y = 0.5 } = {}) {
  const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  return [{ side: 'right', score: 0.9, pts: points.map(([px, py]) => [0.5 + ((px * c - py * s) * size) / ASPECT, y + (px * s + py * c) * size, 0]) }];
}
const name = (g) => g.gesture ?? g;
function settle(hands, classifier = createGestureClassifier()) {
  classifier.update(hands, ASPECT);
  classifier.update(hands, ASPECT);
  return name(classifier.update(hands, ASPECT));
}

test('reconoce los gestos con cualquier giro y tamaño', () => {
  for (const degrees of [0, 45, 90, 180, 270]) {
    for (const size of [0.5, 1, 1.6]) {
      assert.equal(settle(hand(open(), { degrees, size })), 'open_hand');
      assert.equal(settle(hand(fist(), { degrees, size })), 'fist');
      assert.equal(settle(hand(pinch(0.01), { degrees, size })), 'pinch');
    }
  }
});

test('un cuadro suelto no cambia el gesto', () => {
  const c = createGestureClassifier();
  assert.equal(c.update(hand(open()), ASPECT), 'none');
  assert.equal(c.update([], ASPECT), 'none');
  assert.equal(settle(hand(open()), c), 'open_hand');
  assert.equal(c.update(hand(fist()), ASPECT), 'open_hand');
  assert.equal(c.update(hand(open()), ASPECT), 'open_hand');
  assert.equal(settle(hand(fist()), c), 'fist');
});

test('el pellizco aguanta al abrirse un poco y mide cuánto baja la mano', () => {
  assert.equal(settle(hand(pinch(0.05))), 'none');
  const c = createGestureClassifier();
  assert.equal(settle(hand(pinch(0.01)), c), 'pinch');
  assert.equal(settle(hand(pinch(0.05)), c), 'pinch');
  assert.ok(Math.abs(c.update(hand(pinch(0.01), { y: 0.6 }), ASPECT).dy - 0.1) < 1e-6);
  assert.equal(settle(hand(pinch(0.08)), c), 'none');
});

test('una mano incompleta o degenerada no es un gesto', () => {
  assert.equal(settle([{ side: 'left', score: 1, pts: [] }]), 'none');
  assert.equal(settle([{ side: 'left', score: 1, pts: Array.from({ length: 21 }, () => [0.5, 0.5, 0]) }]), 'none');
});

test('ángulos', () => {
  assert.ok(Math.abs(angle([0, 1], [0, 0], [1, 0]) - 90) < 1e-9);
  assert.ok(Math.abs(angle([-1, 0], [0, 0], [1, 0]) - 180) < 1e-9);
  assert.equal(angle([0, 0], [0, 0], [1, 0]), null);
});

const MS = 1e6;
const row = (ms, x) => ({ t_ns: ms * MS, hands: [{ side: 'left', score: 1, pts: Array.from({ length: 21 }, (_, i) => [x + i * 0.001, 0.5, 0]) }], pose: null, face: null });

const x0 = (track) => track.hands[0].pts[0][0];

test('la predicción adelanta un movimiento sostenido, con tope, y no toca lo guardado', () => {
  const rows = [row(0, 0.30), row(40, 0.32), row(80, 0.34)];
  assert.equal(predict(rows, 80 * MS), rows[2]);
  assert.equal(predict(rows, 41 * MS), rows[1]);
  assert.ok(Math.abs(x0(predict(rows, 120 * MS)) - 0.36) < 1e-6);
  assert.ok(Math.abs(x0(predict(rows, 400 * MS)) - 0.40) < 1e-6, 'como mucho 120 ms');
  assert.equal(x0(rows[2]), 0.34);
  assert.equal(predict(rows, 700 * MS), null);
  assert.equal(predict([], 0), null);
});

test('con temblor o sin historia no se adelanta nada', () => {
  assert.equal(x0(predict([row(0, 0.30)], 30 * MS)), 0.30);
  assert.equal(x0(predict([row(0, 0.30), row(40, 0.32), row(80, 0.30)], 110 * MS)), 0.30);
});

test('entre dos detecciones de una grabación el esqueleto avanza de a poco', () => {
  assert.ok(Math.abs(x0(blend(row(0, 0.30), row(40, 0.34), 0.25)) - 0.31) < 1e-9);
  assert.ok(Math.abs(x0(blend(row(0, 0.30), row(40, 0.34), 0.75)) - 0.33) < 1e-9);
  const alone = blend(row(0, 0.30), { ...row(40, 0), hands: [] }, 0.25);
  assert.equal(x0(alone), 0.30);
  assert.equal(blend(row(0, 0.30), { ...row(40, 0), hands: [] }, 0.75).hands.length, 0);
});

/** Pinta a 30 cuadros por segundo con detecciones cada 50 ms y devuelve la muñeca de cada cuadro. */
function play(motion, where, until = 1000) {
  const seen = [];
  let next = 0;
  for (let ms = 0; ms < until; ms += 100 / 3) {
    for (; next <= ms; next += 50) motion.add(row(next + 1, where(next)));
    seen.push(motion.at(ms * MS, ms + 5000)[0]?.pts[0][0]);
  }
  return seen;
}

test('el temblor se calma y el movimiento no se queda atrás', () => {
  const shaky = play(createMotion(), (ms) => 0.5 + (ms % 100 ? 0.002 : -0.002)).slice(10);
  assert.ok(Math.max(...shaky) - Math.min(...shaky) < 0.0024, 'menos de 60 % del temblor original');
  const moving = play(createMotion(), (ms) => 0.2 + ms * 0.0005);
  moving.slice(10).forEach((x, i) => assert.ok(Math.abs(x - (0.2 + (i + 10) * (100 / 3) * 0.0005)) < 0.012));
});

test('una corrección se reparte entre cuadros en vez de saltar', () => {
  const seen = play(createMotion(), (ms) => (ms < 500 ? 0.5 : 0.53));
  const steps = seen.slice(3).map((x, i) => Math.abs(x - seen[i + 2]));
  assert.ok(Math.max(...steps) < 0.8 * 0.03, 'ningún cuadro se lleva la corrección entera');
  assert.ok(Math.abs(seen.at(-1) - 0.53) < 0.002);
});

test('lo nuevo espera a la segunda detección y lo que se pierde se apaga', () => {
  const m = createMotion();
  m.add(row(0, 0.5));
  assert.equal(m.at(10 * MS, 1000).length, 0);
  m.add(row(40, 0.5));
  assert.equal(m.at(50 * MS, 1040).length, 1);
  m.at(60 * MS, 1140);
  m.add({ ...row(80, 0), hands: [] });
  const [fading] = m.at(90 * MS, 1180);
  assert.ok(fading.gone && fading.alpha > 0.5 && fading.alpha < 1);
  m.at(100 * MS, 1280);
  assert.equal(m.at(110 * MS, 1380).length, 0);
});

test('el dibujo no cambia el resultado que se guarda, y un reloj nuevo empieza de cero', () => {
  const m = createMotion();
  const rows = [row(1000, 0.3), row(1040, 0.31)];
  const copy = JSON.stringify(rows);
  rows.forEach((r) => m.add(r));
  m.at(1050 * MS, 1000);
  assert.equal(JSON.stringify(rows), copy);
  m.add(row(10, 0.7));
  m.add(row(50, 0.7));
  assert.equal(m.at(60 * MS, 2000).find((p) => !p.gone).pts[0][0], 0.7);
});

test('cajas del inspector y del rastreo', () => {
  const corner = inspectorArea(0, 1, 1080, 1920);
  assert.ok(corner.x === 0 && Math.abs(corner.y + corner.h - 1) < 1e-9);
  assert.ok(Math.abs((corner.h * 1920) / (corner.w * 1080) - 0.6) < 1e-9);
  assert.deepEqual(boxFrom({ x: 0.75, y: 0.25 }, { x: 0.25, y: 0.5 }), { x: 0.25, y: 0.25, w: 0.5, h: 0.25 });
  assert.equal(trailSpeed([], 640, 360), null);
  assert.equal(trailSpeed([{ t: 0, x: 0, y: 0 }], 640, 360), null);
  const trail = [0, 100, 200, 300].map((ms) => ({ t: ms * MS, x: ms / 1000, y: 0 }));
  assert.ok(Math.abs(trailSpeed(trail, 640, 360) - 640) < 1e-6);
});

test('el registro usa el formato de track.jsonl y se borra al entregarlo', () => {
  const log = createTrackLog();
  log.add(row(0, 0.1));
  log.start('cap_a');
  log.add({ ...row(1, 0.2), width: 360, height: 640 });
  log.add(row(2, 0.2));
  log.start(null);
  log.add(row(3, 0.2));
  const lines = log.take('cap_a').split('\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[2], '');
  assert.deepEqual(Object.keys(JSON.parse(lines[0])), ['t_ns', 'hands', 'pose', 'face']);
  assert.equal(JSON.parse(lines[1]).t_ns, 2 * MS);
  assert.equal(log.take('cap_a'), null);
});

test('el registro respeta su límite de memoria y olvida las grabaciones viejas', () => {
  const size = trackLine(row(1, 0.2)).length;
  const log = createTrackLog(size * 2 + 5);
  log.start('a');
  for (let i = 0; i < 5; i += 1) log.add(row(1, 0.2));
  assert.equal(log.full, true);
  assert.equal(log.take('a').length, size * 2);
  for (const id of ['b', 'c', 'd', 'e']) {
    log.start(id);
    if (id === 'b') log.add(row(1, 0.2));
  }
  assert.equal(log.take('b'), null);
});
