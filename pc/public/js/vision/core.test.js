// Comprueba el WebAssembly compilado con imágenes de respuesta conocida. Sin el archivo, se salta.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createCore } from './core-wasm.js';

const file = new URL('../../wasm/cameraia_core.wasm', import.meta.url);
const skip = fs.existsSync(file) ? false : 'falta pc/public/wasm/cameraia_core.wasm (lo compila GitHub Actions)';
const open = async () => createCore(await WebAssembly.compile(fs.readFileSync(file)));

function canvas(w, h, gray) {
  const px = new Uint8ClampedArray(w * h * 4).fill(gray);
  for (let i = 3; i < px.length; i += 4) px[i] = 255;
  const paint = (covers, value) => {
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (covers(x, y)) px.fill(value, (y * w + x) * 4, (y * w + x) * 4 + 3);
  };
  return {
    px, w, h,
    rect: (x0, y0, rw, rh, v) => paint((x, y) => x >= x0 && x < x0 + rw && y >= y0 && y < y0 + rh, v),
    circle: (cx, cy, r, v) => paint((x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r, v),
  };
}

test('bordes: una línea de color de acento donde cambia el brillo', { skip }, async () => {
  const core = await open();
  const c = canvas(64, 32, 0);
  c.rect(32, 0, 32, 32, 255);
  const out = core.edges(c.px, 64, 32, 60);
  const at = (x, y) => [...out.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)];
  assert.equal(out.length, 64 * 32 * 4);
  assert.deepEqual(at(31, 16).slice(0, 3), [0x5e, 0xea, 0xd4]);
  assert.ok(at(31, 16)[3] > 100);
  assert.equal(at(10, 16)[3], 0);
});

test('conteo: tres piezas, y las menores que el mínimo no cuentan', { skip }, async () => {
  const core = await open();
  const c = canvas(320, 200, 255);
  c.circle(60, 100, 25, 0);
  c.circle(160, 100, 25, 0);
  c.circle(260, 100, 8, 0);
  const all = core.blobs(c.px, 320, 200, 0.001);
  assert.equal(all.length, 3);
  assert.ok(all.every((b) => b.w > 0 && b.h > 0 && b.x >= 0 && b.x + b.w <= 1));
  assert.equal(core.blobs(c.px, 320, 200, 0.01).length, 2);
});

test('seguimiento: sigue al objeto cuadro a cuadro y avisa si no hay nada que seguir', { skip }, async () => {
  const core = await open();
  const scene = (x, y) => {
    const c = canvas(320, 200, 40);
    c.circle(x, y, 20, 250);
    return c.px;
  };
  assert.equal(core.trackerInit(scene(100, 100), 320, 200, { x: 80 / 320, y: 80 / 200, w: 41 / 320, h: 41 / 200 }), true);
  let found = null;
  for (let i = 1; i <= 10; i += 1) found = core.trackerUpdate(scene(100 + i * 6, 100 + i * 3), 320, 200);
  assert.ok(found && Math.abs((found.x + found.w / 2) * 320 - 160) < 4 && Math.abs((found.y + found.h / 2) * 200 - 130) < 4, JSON.stringify(found));
  assert.ok(found.confidence > 0.7);
  assert.equal(core.trackerInit(scene(100, 100), 320, 200, { x: 0, y: 0, w: 0, h: 0 }), false);
  assert.throws(() => core.trackerUpdate(scene(100, 100), 320, 200));
});

test('reutiliza la memoria: mil cuadros no la hacen crecer', { skip }, async () => {
  const module = await WebAssembly.compile(fs.readFileSync(file));
  const instance = await WebAssembly.instantiate(module, {});
  const { cam_alloc: alloc, cam_free: free, cam_blobs: blobs, memory } = instance.exports;
  const c = canvas(320, 200, 255);
  c.circle(60, 100, 25, 0);
  const [input, output] = [alloc(c.px.length), alloc(16384)];
  const run = () => {
    new Uint8Array(memory.buffer, input, c.px.length).set(c.px);
    assert.equal(blobs(input, c.px.length, 320, 200, 0.001, output, 16384), 1);
  };
  for (let i = 0; i < 20; i += 1) run();
  const size = memory.buffer.byteLength;
  for (let i = 0; i < 1000; i += 1) run();
  assert.equal(memory.buffer.byteLength, size);
  free(input, c.px.length);
  free(output, 16384);
});
