import assert from 'node:assert/strict';
import test from 'node:test';
import { objectName, tally } from './labels.js';
import { sidesOf } from './objects.js';
import {
  averageColor, colorName, createAlarm, createMovement, createRepCounter, EXERCISES, formatCm, lineLength, toHex, toHsl,
} from './frame-tools.js';

/** Imagen lisa con un rectángulo opcional `{x,y,w,h,v}` en píxeles. */
function image(width, height, v, patch) {
  const data = new Uint8ClampedArray(width * height * 4).fill(v);
  if (patch) {
    for (let y = patch.y; y < patch.y + patch.h; y += 1) data.fill(patch.v, (y * width + patch.x) * 4, (y * width + patch.x + patch.w) * 4);
  }
  return data;
}

test('el color se promedia alrededor del punto y no se sale de la imagen', () => {
  const data = image(40, 40, 0, { x: 20, y: 0, w: 20, h: 40, v: 200 });
  assert.deepEqual(averageColor(data, 40, 40, { x: 0.8, y: 0.5 }), [200, 200, 200]);
  assert.deepEqual(averageColor(data, 40, 40, { x: 0, y: 0 }), [0, 0, 0]);
  assert.deepEqual(averageColor(data, 40, 40, { x: 1, y: 1 }), [200, 200, 200]);
});

test('códigos y nombres de color', () => {
  assert.equal(toHex([255, 8, 0]), '#FF0800');
  assert.deepEqual(toHsl([0, 0, 255]), { h: 240, s: 1, l: 0.5 });
  const names = {
    negro: [8, 8, 10], blanco: [250, 250, 248], gris: [128, 128, 130], rojo: [210, 30, 30], naranja: [245, 140, 30], marrón: [120, 72, 35],
    amarillo: [240, 210, 40], verde: [40, 160, 60], turquesa: [30, 180, 175], azul: [30, 80, 200], morado: [130, 60, 200], rosa: [235, 90, 170],
  };
  for (const [name, rgb] of Object.entries(names)) assert.equal(colorName(rgb), name);
  assert.equal(colorName([225, 20, 45]), 'rojo'); // matiz cerca de 360
});

test('movimiento: ve un objeto nuevo, ignora la exposición y el ruido suelto, y distingue la cámara movida', () => {
  const m = createMovement();
  assert.equal(m.update(image(160, 80, 100), 160, 80, 18).share, 0);
  assert.equal(m.update(image(160, 80, 130), 160, 80, 18).share, 0, 'todo más claro no es movimiento');
  m.reset();
  m.update(image(160, 80, 100), 160, 80, 18);
  const seen = m.update(image(160, 80, 100, { x: 32, y: 16, w: 32, h: 32, v: 200 }), 160, 80, 18);
  assert.equal(seen.active.reduce((a, b) => a + b), 16);
  assert.equal(seen.active[2 * seen.cols + 4], 1);
  assert.equal(seen.shake, false);
  m.reset();
  m.update(image(160, 80, 100), 160, 80, 18);
  assert.equal(m.update(image(160, 80, 100, { x: 32, y: 16, w: 8, h: 8, v: 200 }), 160, 80, 18).share, 0);
});

test('movimiento: lo que se queda quieto pasa a ser fondo', () => {
  const m = createMovement();
  m.update(image(160, 80, 100), 160, 80, 18);
  const still = image(160, 80, 100, { x: 32, y: 16, w: 32, h: 32, v: 200 });
  let last;
  for (let i = 0; i < 40; i += 1) last = m.update(still, 160, 80, 18);
  assert.equal(last.share, 0);
});

test('un aviso empieza una sola vez, tras varios resultados, y no con la cámara movida', () => {
  const a = createAlarm();
  const moving = { share: 0.05, shake: false };
  assert.deepEqual([0, 66, 132, 198].map((t) => a.update(moving, t)), [false, false, true, false]);
  a.update({ share: 0, shake: false }, 1000);
  assert.equal(a.on, true);
  a.update({ share: 0, shake: false }, 2000);
  assert.equal(a.on, false);
  assert.ok([3000, 3066, 3132, 3198].every((t) => !a.update({ share: 0.9, shake: true }, t)));
});

/** Cuerpo con el brazo izquierdo doblado `degrees` en una imagen de proporción `aspect`. */
function arm(degrees, aspect = 1, visibility = 0.9) {
  const pose = Array.from({ length: 33 }, () => [0.5, 0.5, 0, 0]);
  const r = (degrees * Math.PI) / 180;
  pose[11] = [0.5, 0.3, 0, visibility];
  pose[13] = [0.5, 0.5, 0, visibility];
  pose[15] = [0.5 + (0.2 * Math.sin(r)) / aspect, 0.5 - 0.2 * Math.cos(r), 0, visibility];
  return pose;
}

test('repeticiones: cuenta al volver a estirar, no con el temblor ni a medias', () => {
  const c = createRepCounter();
  let t = 0;
  const go = (...list) => list.map((d) => c.update(arm(d, 16 / 9), 16 / 9, t += 1e8, EXERCISES.arms)).at(-1);
  assert.equal(Math.round(go(170, 170, 170).degrees), 170);
  assert.equal(go(120, 100, 120, 170, 170, 170).count, 0, 'a medias no cuenta');
  assert.equal(go(60, 60, 60, 95, 85, 95, 85).count, 0);
  assert.equal(go(170, 170, 170).count, 1);
  const second = go(60, 60, 60, 170, 170, 170);
  assert.equal(second.count, 2);
  assert.ok(Math.abs(second.pace - 0.6) < 0.11);
  assert.equal(go(170, 40, 170, 170).count, 2, 'un solo resultado raro no cuenta');
  c.reset();
  assert.equal(go(170).count, 0);
});

test('repeticiones: un brazo doblado y el otro estirado no suman, aunque cambie cuál se ve mejor', () => {
  const c = createRepCounter();
  let last;
  for (let i = 0; i < 30; i += 1) {
    const pose = arm(60, 1, i % 6 < 3 ? 0.9 : 0.6);
    const other = arm(170, 1, 0.75);
    for (const [to, from] of [[12, 11], [14, 13], [16, 15]]) pose[to] = other[from];
    last = c.update(pose, 1, (i + 1) * 1e8, EXERCISES.arms);
  }
  assert.equal(last.count, 0);
});

test('repeticiones: sin cuerpo o sin brazo visible no hay ángulo', () => {
  const c = createRepCounter();
  assert.equal(c.update(null, 1, 1, EXERCISES.arms).degrees, null);
  assert.equal(c.update(arm(60, 1, 0.2), 1, 2, EXERCISES.arms).degrees, null);
});

test('medir: el largo tiene en cuenta la proporción de la imagen', () => {
  const across = { a: { x: 0, y: 0 }, b: { x: 0.5, y: 0 } };
  const down = { a: { x: 0, y: 0 }, b: { x: 0, y: 0.5 } };
  assert.equal(lineLength(across, 2) / lineLength(down, 2), 2);
  assert.equal(formatCm(8.56), '8,6 cm');
  assert.equal(formatCm(182), '1,82 m');
});

test('objetos: nombres en español y cuántos hay de cada uno', () => {
  assert.equal(objectName('cell phone'), 'celular');
  assert.equal(objectName('algo nuevo'), 'algo nuevo');
  assert.deepEqual(tally(['book', 'chair', 'chair', 'bed'].map((label) => ({ label }))), [['silla', 2], ['cama', 1], ['libro', 1]]);
  assert.deepEqual(tally([]), []);
});

test('la línea de cruce dice hacia qué lado de la pantalla va cada sentido', () => {
  assert.deepEqual(sidesOf({ a: { x: 0.5, y: 0.9 }, b: { x: 0.5, y: 0.1 } }, 1.78), ['la derecha', 'la izquierda']);
  assert.deepEqual(sidesOf({ a: { x: 0.5, y: 0.1 }, b: { x: 0.5, y: 0.9 } }, 1.78), ['la izquierda', 'la derecha']);
  assert.deepEqual(sidesOf({ a: { x: 0.1, y: 0.5 }, b: { x: 0.9, y: 0.5 } }, 1.78), ['abajo', 'arriba']);
});
