import assert from 'node:assert/strict';
import test from 'node:test';
import { angle, boxFrom, createGestureClassifier, createHistory, inspectorArea, trailSpeed } from './math.js';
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

test('la predicción adelanta un movimiento sostenido, con tope, y no toca lo guardado', () => {
  const h = createHistory();
  const rows = [row(0, 0.30), row(40, 0.32), row(80, 0.34)];
  rows.forEach((r) => h.add(r));
  assert.equal(h.at(80 * MS), rows[2]);
  assert.equal(h.at(41 * MS), rows[1]);
  assert.ok(Math.abs(h.at(120 * MS).hands[0].pts[0][0] - 0.36) < 1e-6);
  assert.ok(Math.abs(h.at(400 * MS).hands[0].pts[0][0] - 0.40) < 1e-6, 'como mucho 120 ms');
  assert.equal(rows[2].hands[0].pts[0][0], 0.34);
  assert.equal(h.at(700 * MS), null);
});

test('con temblor o sin historia no se adelanta nada', () => {
  const h = createHistory();
  h.add(row(0, 0.30));
  assert.equal(h.at(30 * MS).hands[0].pts[0][0], 0.30);
  h.add(row(40, 0.32));
  h.add(row(80, 0.30));
  assert.equal(h.at(110 * MS).hands[0].pts[0][0], 0.30);
  h.add(row(10, 0.5)); // reloj de otro celular
  assert.equal(h.at(10 * MS).hands[0].pts[0][0], 0.5);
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
