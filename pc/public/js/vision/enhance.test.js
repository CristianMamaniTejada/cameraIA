import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createEnhancer, FRAGMENT, lightGain, lightLift, MAX_LIFT, MAX_PEAK, sharpenPeak, sharpenWeight,
} from '../enhance.js';

const steps = (n) => Array.from({ length: n + 1 }, (_, i) => i / n);
const near = (a, b, margin = 1e-9) => assert.ok(Math.abs(a - b) <= margin, `${a} y ${b}`);
const lit = (v, light) => v * lightGain(v, lightLift(light));

/** Saca una función del shader y la ejecuta en JS: su cuerpo es una sola expresión, válida en los dos lenguajes. */
function fromShader(name) {
  const [, params, body] = FRAGMENT.match(new RegExp(`float ${name}\\(([^)]*)\\) \\{\\s*return ([^;]+);`));
  const run = new Function('min', 'max', 'sqrt', 'clamp', ...params.split(',').map((p) => p.trim().split(' ')[1]), `return ${body};`);
  return (...values) => run(Math.min, Math.max, Math.sqrt, (v, a, b) => Math.min(Math.max(v, a), b), ...values);
}

/** Un canal del centro ya afilado, como en `main` del shader. Los valores entran y salen como se ven, no en luz lineal. */
function sharpened(center, around, sharpen) {
  const [e, ...ring] = [center, ...around].map((v) => v * v);
  const w = sharpenWeight(Math.min(e, ...ring), Math.max(e, ...ring), sharpenPeak(sharpen));
  return Math.sqrt(Math.min(Math.max((ring.reduce((a, b) => a + b) * w + e) / (1 + 4 * w), 0), 1));
}

test('el shader hace las mismas cuentas que las funciones probadas aquí', () => {
  const [weight, gain] = [fromShader('sharpenWeight'), fromShader('lightGain')];
  for (const a of steps(20)) {
    for (const s of steps(5)) {
      near(gain(a, lightLift(s)), lightGain(a, lightLift(s)));
      for (const b of steps(20)) near(weight(Math.min(a, b), Math.max(a, b), sharpenPeak(s)), sharpenWeight(Math.min(a, b), Math.max(a, b), sharpenPeak(s)));
    }
  }
});

test('el shader lee cinco veces como mucho y solo escribe números con punto', () => {
  const main = FRAGMENT.slice(FRAGMENT.indexOf('void main'));
  assert.match(FRAGMENT, /^#version 300 es\n[\x20-\x7e\n]*$/, 'primera línea y solo ASCII, como pide WebGL');
  assert.equal(main.match(/linearAt\(|textureLod\(/g).length, 5);
  assert.doesNotMatch(FRAGMENT.replace(/#version 300 es|vec[234]|sampler2D/g, ''), /(?<![\w.])\d+(?![\d.])|undefined|NaN|\de[-+]?\d/);
});

test('con los controles en 0 no cambia nada, y lo que se sale de 0 a 1 se recorta', () => {
  assert.equal(sharpenPeak(0), 0);
  assert.equal(lightLift(0), 0);
  for (const v of steps(255)) {
    assert.equal(lit(v, 0), v);
    near(sharpened(v, [0, 1, 0.3, 0.7], 0), v);
  }
  assert.deepEqual([-1, 5, NaN, undefined].map(lightLift), [0, MAX_LIFT, 0, 0]);
  assert.deepEqual([-1, 5, NaN, undefined].map(sharpenPeak), [0, -MAX_PEAK, 0, 0]);
});

test('luz: levanta las sombras, deja el negro negro y no quema lo claro', () => {
  assert.equal(lit(0, 1), 0);
  assert.ok(lit(0.02, 1) < 0.035, 'el negro del video no se vuelve gris');
  assert.ok(lit(0.15, 1) > 0.3, 'una sombra se ve al menos al doble');
  assert.ok(lit(0.9, 1) - 0.9 < 0.01);
  assert.equal(lit(1, 1), 1);
});

test('luz: conserva el orden de los tonos y algo de contraste en todos, y nunca oscurece', () => {
  for (const light of steps(10)) {
    for (let i = 1; i <= 255; i += 1) {
      const [before, now] = [lit((i - 1) / 255, light), lit(i / 255, light)];
      assert.ok((now - before) * 255 > 0.35, `luz ${light}, tono ${i}`);
      assert.ok(now >= i / 255 && now <= 1);
    }
  }
});

test('nitidez: lo liso no cambia, un borde gana contraste y más control es más nitidez', () => {
  for (const v of steps(20)) near(sharpened(v, [v, v, v, v], 1), v);
  const [dark, clear] = [0.4, 0.6];
  let last = clear - dark;
  for (const s of steps(4).slice(1)) {
    const contrast = sharpened(clear, [dark, clear, clear, clear], s) - sharpened(dark, [dark, dark, dark, clear], s);
    assert.ok(contrast > last);
    last = contrast;
  }
});

test('nitidez: un borde que ya va de negro a blanco no se toca', () => {
  near(sharpened(1, [0, 1, 1, 1], 1), 1);
  near(sharpened(0, [0, 0, 0, 1], 1), 0);
  assert.ok(Math.abs(sharpenWeight(0, 0, sharpenPeak(1))) === 0, 'el negro puro no divide entre cero');
});

/** WebGL2 de mentira: solo apunta lo que se le pide. */
function fakeCanvas({ webgl = true, links = true } = {}) {
  const state = { lost: false, compiled: true, uploads: 0, draws: 0, programs: 0, uniforms: {}, closed: false, throws: false };
  const events = new Map();
  const extensions = {
    KHR_parallel_shader_compile: { COMPLETION_STATUS_KHR: 'done' },
    WEBGL_lose_context: { loseContext() { state.closed = true; } },
  };
  const known = {
    LINK_STATUS: 'link',
    getExtension: (name) => extensions[name] ?? null,
    isContextLost: () => state.lost,
    createProgram: () => { state.programs += 1; return {}; },
    getProgramParameter: (_, what) => (what === 'done' ? state.compiled : links),
    getAttachedShaders: () => ['vertices', 'pixeles'],
    getShaderInfoLog: (shader) => (shader === 'pixeles' ? 'línea 3' : ''),
    getProgramInfoLog: () => null,
    getUniformLocation: (_, name) => name,
    uniform1f: (name, v) => { state.uniforms[name] = v; },
    uniform2f: (name, ...v) => { state.uniforms[name] = v; },
    texImage2D() {
      if (state.throws) throw new Error('cuadro cerrado');
      state.uploads += 1;
    },
    drawArrays() { state.draws += 1; },
  };
  const gl = new Proxy(known, { get: (target, key) => target[key] ?? (/^[A-Z]/.test(key) ? key : () => ({})) });
  const canvas = {
    width: 300,
    height: 150,
    getContext: () => (webgl ? gl : null),
    addEventListener: (name, fn) => events.set(name, fn),
    removeEventListener: (name) => events.delete(name),
  };
  const emit = (name) => {
    let kept = false;
    events.get(name)?.({ preventDefault() { kept = true; } });
    return kept;
  };
  return { canvas, state, emit, events };
}

const frame = () => ({ displayWidth: 1280, displayHeight: 720 });
const ON = { sharpen: 0.5, light: 0.5 };

test('apagado no crea nada en la tarjeta gráfica', () => {
  const enhancer = createEnhancer(() => assert.fail('no debía crear el canvas'));
  assert.equal(enhancer.apply(frame(), 640, 360, { sharpen: 0, light: 0 }), null);
  assert.equal(enhancer.apply(frame(), 640, 360), null);
  assert.equal(enhancer.ok, true);
});

test('sin WebGL2 da null, lo explica y no insiste', () => {
  let asked = 0;
  const enhancer = createEnhancer(() => { asked += 1; return fakeCanvas({ webgl: false }).canvas; });
  assert.equal(enhancer.apply(frame(), 640, 360, ON), null);
  assert.equal(enhancer.apply(frame(), 640, 360, ON), null);
  assert.equal(asked, 1);
  assert.equal(enhancer.ok, false);
  assert.match(enhancer.error, /WebGL2/);
});

test('si el shader no compila da null y guarda el detalle', () => {
  const enhancer = createEnhancer(() => fakeCanvas({ links: false }).canvas);
  assert.equal(enhancer.apply(frame(), 640, 360, ON), null);
  assert.match(enhancer.error, /línea 3/);
});

test('procesa al tamaño pedido, nunca a más que la imagen, y no sube dos veces el mismo cuadro', () => {
  const { canvas, state } = fakeCanvas();
  const enhancer = createEnhancer(() => canvas);
  const first = frame();
  assert.equal(enhancer.apply(first, 640, 360, ON), canvas);
  assert.deepEqual([canvas.width, canvas.height], [640, 360]);
  assert.deepEqual(state.uniforms, { u_step: [1 / 640, 1 / 360], u_peak: sharpenPeak(0.5), u_lift: lightLift(0.5) });
  enhancer.apply(first, 2560, 1440, { light: 1 });
  assert.deepEqual([canvas.width, canvas.height], [1280, 720]);
  assert.equal(state.uniforms.u_peak, 0);
  assert.deepEqual([state.uploads, state.draws], [1, 2]);
  enhancer.apply({ width: 1280, height: 720 }, 640, 360, ON); // ImageBitmap
  assert.equal(state.uploads, 2);
  assert.equal(enhancer.apply({ displayWidth: 0, displayHeight: 0 }, 640, 360, ON), null, 'cuadro ya cerrado');
});

test('mientras el shader se prepara se pinta el original, sin darlo por error', () => {
  const { canvas, state } = fakeCanvas();
  const enhancer = createEnhancer(() => canvas);
  state.compiled = false;
  assert.equal(enhancer.apply(frame(), 640, 360, ON), null);
  assert.equal(enhancer.ok, true);
  state.compiled = true;
  assert.equal(enhancer.apply(frame(), 640, 360, ON), canvas);
});

test('contexto perdido: da null, pide recuperarlo y vuelve a subir el cuadro después', () => {
  const { canvas, state, emit } = fakeCanvas();
  const enhancer = createEnhancer(() => canvas);
  const shown = frame();
  enhancer.apply(shown, 640, 360, ON);
  state.lost = true;
  assert.equal(enhancer.apply(shown, 640, 360, ON), null, 'antes de que llegue el aviso');
  assert.equal(emit('webglcontextlost'), true);
  assert.equal(enhancer.ok, false);
  assert.equal(enhancer.apply(shown, 640, 360, ON), null);
  state.lost = false;
  emit('webglcontextrestored');
  assert.equal(enhancer.ok, true);
  assert.equal(enhancer.apply(shown, 640, 360, ON), canvas);
  assert.deepEqual([state.programs, state.uploads], [2, 2]);
});

test('un cuadro que no se puede leer no rompe el siguiente', () => {
  const { canvas, state } = fakeCanvas();
  const enhancer = createEnhancer(() => canvas);
  state.throws = true;
  const bad = frame();
  assert.equal(enhancer.apply(bad, 640, 360, ON), null);
  assert.equal(enhancer.ok, false);
  state.throws = false;
  assert.equal(enhancer.apply(bad, 640, 360, ON), canvas);
  assert.equal(enhancer.ok, true);
});

test('cerrar suelta la tarjeta gráfica y no se puede volver a usar', () => {
  const { canvas, state, events } = fakeCanvas();
  const enhancer = createEnhancer(() => canvas);
  enhancer.apply(frame(), 640, 360, ON);
  enhancer.close();
  enhancer.close();
  assert.equal(state.closed, true);
  assert.equal(events.size, 0);
  assert.equal(enhancer.apply(frame(), 640, 360, ON), null);
  assert.equal(enhancer.ok, false);
});
