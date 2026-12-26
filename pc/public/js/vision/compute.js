// Herramientas que leen los píxeles del cuadro: rastrear, contar y bordes (núcleo de Rust), color y movimiento.
import { trailSpeed } from './math.js';
import { openWorker } from './worker-link.js';

const EVERY = { track: 0, count: 66, edges: 33, color: 66, motion: 66 }; // ms entre cálculos
const TRAIL_NS = 4e9;
const GIVE_UP_NS = 3e9;
const MIN_BOX = 0.03;

export function createCompute({ onChange }) {
  const options = { minArea: 0.001, threshold: 60, change: 18, point: { x: 0.5, y: 0.5 } };
  let link = null;
  let state = 'off'; // off | loading | ready | failed
  let error = '';
  let tool = null;
  let busy = false;
  let startedAt = -Infinity;
  let epoch = 0; // lo que se pidió antes de cambiar de herramienta ya no vale
  let size = null; // tamaño del último cuadro, null si todavía no hay
  let wanted = null; // caja elegida, para el próximo turno libre
  let boxes = null;
  let boxesNs = 0; // cuadro del que salieron
  let layer = null; // imagen que se dibuja encima: bordes o zonas con movimiento
  let color = null;
  let movement = null;
  let target = null; // { box, confidence, trail, seenNs, speed, lost }
  let note = '';

  function clear() {
    epoch += 1;
    layer?.close();
    [boxes, layer, color, movement, target, wanted, note] = [null, null, null, null, null, null, ''];
  }

  async function load() {
    state = 'loading';
    onChange();
    link = openWorker('./core-worker.js');
    try {
      await link.ask({ type: 'init' }, [], 20_000);
      state = 'ready';
    } catch (e) {
      link.close();
      state = 'failed';
      error = e.message;
    }
    onChange();
  }

  function took(result, tNs) {
    if (result.boxes) [boxes, boxesNs] = [result.boxes, tNs];
    if (result.layer) {
      layer?.close();
      layer = result.layer;
    }
    if (result.color) color = result.color;
    if (result.movement) movement = result.movement;
    if (tool !== 'track' || !target) return;
    const { box } = result;
    if (box) {
      const point = { t: tNs, x: box.x + box.w / 2, y: box.y + box.h / 2 };
      // Un reloj que retrocede es otro celular: la trayectoria anterior no tiene sentido.
      const trail = target.trail.filter((p) => p.t < tNs && tNs - p.t <= TRAIL_NS);
      trail.push(point);
      target = { box, confidence: box.confidence, trail, seenNs: tNs, lost: false, speed: trailSpeed(trail, size.width, size.height) };
    } else {
      target.seenNs ??= tNs;
      target = { ...target, box: null, confidence: null, speed: null, lost: true };
      if (tNs - target.seenNs > GIVE_UP_NS) {
        target = null;
        note = 'El objeto se perdió. Vuelve a marcarlo.';
      }
    }
  }

  async function run(message, transfer, tNs) {
    busy = true;
    const mine = epoch;
    try {
      const result = await link.ask(message, transfer);
      if (mine !== epoch) result.layer?.close();
      else if (message.target) {
        target = result.started ? { box: message.target, confidence: null, trail: [], seenNs: null, speed: null, lost: false } : null;
        note = result.started ? '' : 'Ahí no hay nada que seguir. Marca una zona con más detalle.';
      } else took(result, tNs);
    } catch (e) {
      if (mine === epoch) {
        target = null;
        note = e.message;
      }
    }
    busy = false;
    onChange();
    start();
  }

  /** La caja se aplica sobre el último cuadro que leyó el worker. */
  function start() {
    if (!wanted || busy) return;
    const box = wanted;
    wanted = null;
    run({ type: 'run', tool, options: { ...options }, target: box }, []);
  }

  return {
    options,
    select(value) {
      if (value === tool) return;
      clear();
      tool = value;
      if (tool && state === 'off') load();
      onChange();
    },
    /** Empieza a seguir la caja dibujada. */
    follow(box) {
      if (state !== 'ready') return;
      target = null;
      if (box.w < MIN_BOX || box.h < MIN_BOX) note = 'Arrastra una caja más grande alrededor del objeto.';
      else if (!size) note = 'Todavía no llega imagen del celular.';
      else {
        note = '';
        wanted = box;
        start();
      }
      onChange();
    },
    release() {
      clear();
      onChange();
    },
    reset() {
      clear();
      size = null;
      onChange();
    },
    wants: () => tool !== null && state === 'ready' && !busy && performance.now() - startedAt >= EVERY[tool],
    push(bitmap, tNs) {
      if (busy || !tool) {
        bitmap.close();
        return;
      }
      startedAt = performance.now();
      size = { width: bitmap.width, height: bitmap.height };
      run({ type: 'run', tool, options: { ...options, following: target !== null, fresh: movement === null }, bitmap }, [bitmap], tNs);
    },
    get view() { return { tool, state, error, note, boxes, boxesNs, layer, color, movement, target }; },
  };
}
