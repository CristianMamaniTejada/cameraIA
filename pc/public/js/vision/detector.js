// Reparte cada cuadro entre los modelos y junta un solo resultado por cuadro.
import { openWorker } from './worker-link.js';

const LOAD_TIMEOUT = 90_000; // la primera vez que se abre en una PC, compilar para la tarjeta gráfica tarda varios segundos
const IDLE_AFTER = 2000; // sin nadie en la imagen, a los dos segundos se mira menos veces
const IDLE_EVERY = 120;
const REST_AFTER = 1000; // un modelo que no encuentra nada le deja la tarjeta gráfica al que sí
const REST_EVERY = 200;
const FRAME_GAP = 40; // lo que puede tardar en llegar el cuadro siguiente
const WINDOW = 3000;
const FIRST = { hand: 'GPU', pose: 'CPU', face: 'GPU' }; // dónde se intenta primero
const NAMES = { hand: 'manos', pose: 'cuerpo', face: 'rostro' };

/**
 * Un worker por modelo. Medido en un Ryzen 5 4500U: las manos rinden el doble en la tarjeta gráfica que en el procesador,
 * y con el cuerpo en el procesador no se la disputan. `onTrack` recibe el resultado con el `t_ns` de su propio cuadro.
 */
export function createDetector({ onTrack, onChange }) {
  const models = new Map(); // nombre → { link, delegate, state: 'loading'|'ready'|'failed', error, ranAt, seenAt }
  let busy = false;
  let next = null; // { bitmap, tNs }: el cuadro más nuevo, esperando turno
  let startedAt = -Infinity;
  let seenAt = -Infinity;
  let runs = []; // { at, ms }
  let epoch = 0;
  let always = false;

  const ready = () => [...models.values()].filter((m) => m.state === 'ready');
  /** Los modelos que miran este cuadro. Al grabar son todos, siempre. */
  function onDuty(now) {
    const all = ready();
    const seeing = (m) => now - m.seenAt < REST_AFTER;
    return always || !all.some(seeing) ? all : all.filter((m) => seeing(m) || now - m.ranAt >= REST_EVERY);
  }
  const average = () => (runs.length ? runs.reduce((sum, r) => sum + r.ms, 0) / runs.length : 0);

  async function load(name, delegate) {
    const model = { name, link: openWorker('./detect-worker.js'), delegate, state: 'loading', error: '', ranAt: -Infinity, seenAt: -Infinity };
    models.set(name, model);
    onChange();
    try {
      await model.link.ask({ type: 'init', model: name, delegate }, [], LOAD_TIMEOUT);
      if (models.get(name) !== model) return;
      model.state = 'ready';
    } catch (e) {
      failed(model, e);
    }
    onChange();
  }

  /** Lo que falla en la tarjeta gráfica se repite en el procesador; si también falla ahí, se dice. */
  function failed(model, e) {
    if (models.get(model.name) !== model) return; // se quitó a propósito
    console.warn(`Detección de ${NAMES[model.name]} (${model.delegate}):`, e.message);
    model.link.close();
    if (model.delegate === 'GPU') {
      load(model.name, 'CPU');
      return;
    }
    model.state = 'failed';
    model.error = `No se pudo cargar la detección de ${NAMES[model.name]}: ${e.message}`;
    onChange();
  }

  async function run(bitmap, tNs) {
    busy = true;
    startedAt = performance.now();
    const mine = epoch;
    const used = onDuty(startedAt);
    const found = { t_ns: tNs, hands: [], pose: null, face: null, width: bitmap.width, height: bitmap.height };
    let answers = 0;
    try {
      const copies = await Promise.all(used.map((_, i) => (i === used.length - 1 ? bitmap : createImageBitmap(bitmap))));
      await Promise.all(used.map(async (model, i) => {
        model.ranAt = startedAt;
        try {
          const answer = await model.link.ask({ type: 'frame', bitmap: copies[i], ms: Math.round(tNs / 1e6) }, [copies[i]]);
          found[model.name === 'hand' ? 'hands' : model.name] = answer.found;
          answers += 1;
          if (model.name === 'hand' ? answer.found.length : answer.found) model.seenAt = performance.now();
        } catch (e) {
          failed(model, e);
        }
      }));
    } catch (e) {
      console.warn('Cuadro perdido:', e.message);
      bitmap.close();
    }
    busy = false;
    if (mine === epoch && answers > 0) {
      const now = performance.now();
      runs = [...runs.filter((r) => now - r.at < WINDOW), { at: now, ms: now - startedAt }];
      if (found.hands.length || found.pose || found.face) seenAt = now;
      onTrack(found);
    }
    const waiting = next;
    next = null;
    if (waiting) push(waiting.bitmap, waiting.tNs);
  }

  function push(bitmap, tNs) {
    if (busy) {
      next?.bitmap.close();
      next = { bitmap, tNs };
    } else if (ready().length) {
      run(bitmap, tNs);
    } else {
      bitmap.close();
    }
  }

  return {
    /** Activa o quita un modelo. Al activarlo se carga y se calienta, para que la primera detección sea inmediata. */
    use(name, on) {
      const model = models.get(name);
      if (on && !model) load(name, FIRST[name]);
      if (!on && model) {
        models.delete(name);
        model.link.close();
        onChange();
      }
    },
    /** Mientras calcula solo acepta el cuadro que llega justo antes de terminar: empezará con el más nuevo. */
    wants() {
      if (!ready().length) return false;
      const elapsed = performance.now() - startedAt;
      if (busy) return elapsed >= average() - FRAME_GAP;
      return always || performance.now() - seenAt < IDLE_AFTER || elapsed >= IDLE_EVERY;
    },
    push,
    /** Al grabar se miran todos los cuadros, haya alguien o no. */
    set always(value) { always = value; },
    clear() {
      epoch += 1;
      next?.bitmap.close();
      next = null;
      runs = [];
      seenAt = -Infinity;
    },
    status() {
      const all = [...models.values()];
      return {
        loading: all.filter((m) => m.state === 'loading').map((m) => NAMES[m.name]),
        errors: all.filter((m) => m.state === 'failed').map((m) => m.error),
        delegate: [...new Set(ready().map((m) => m.delegate))].sort().reverse().join(' y '),
      };
    },
    /** Medidas de los últimos tres segundos, o null si no hubo detecciones. */
    stats() {
      const now = performance.now();
      const recent = runs.filter((r) => now - r.at < WINDOW);
      if (recent.length < 2) return null;
      const times = recent.map((r) => r.ms).sort((a, b) => a - b);
      return {
        ms: times[times.length >> 1],
        fps: ((recent.length - 1) * 1000) / (recent.at(-1).at - recent[0].at),
        delegate: this.status().delegate,
      };
    },
  };
}
