// Objetos: reconoce cosas comunes con EfficientDet-Lite0, les da un número y cuenta las que cruzan una línea. Va en el
// procesador, para no quitarle tarjeta gráfica al esqueleto.
import { COLORS, el } from '../util.js';
import { readings } from './extra-tools.js';
import { objectName, tally } from './labels.js';
import { lineLength } from './frame-tools.js';
import { createCrossing, createMultiTracker } from './multi-track.js';
import { drawLine, drawObject, drawTrail } from './overlay.js';
import { openWorker } from './worker-link.js';

const EVERY = 120; // ms entre cálculos
const LOAD_TIMEOUT = 60_000;
const FADE_NS = 700e6; // lo que deja de verse se apaga en este tiempo; su número se recuerda un poco más
const SHORTEST = 0.05; // en altos de imagen: menos que esto fue un toque, y quita la línea

/** Hacia dónde queda cada lado de la línea en la pantalla: `[ida, vuelta]`. */
export function sidesOf({ a, b }, aspect) {
  const [x, y] = [a.y - b.y, (b.x - a.x) * aspect];
  const names = Math.abs(x) > Math.abs(y) ? ['la derecha', 'la izquierda'] : ['abajo', 'arriba'];
  return (Math.abs(x) > Math.abs(y) ? x : y) > 0 ? names : names.reverse();
}

export function createObjects({ onChange }) {
  const tracker = createMultiTracker();
  const crossing = createCrossing();
  let drawing = null; // { a, b } mientras se arrastra la línea
  let aspect = 1;
  let link = null;
  let state = 'off'; // off | loading | ready | failed
  let error = '';
  let on = false;
  let busy = false;
  let startedAt = -Infinity;
  let epoch = 0;
  let found = null;
  let minScore = 0.45;
  const values = readings(['Objetos']);
  const list = el('ul', { class: 'vision-alerts' });
  const erase = el('button', { class: 'button quiet', type: 'button', text: 'Quitar línea', onclick: () => setLine(null) });

  function clear() {
    epoch += 1;
    found = null;
    tracker.clear();
    crossing.clear();
    show();
  }

  function setLine(line) {
    crossing.line = line;
    show();
    onChange();
  }

  function show() {
    values.set(found ? String(found.length) : 'sin datos');
    const lines = tally(found ?? []).map(([name, n]) => `${n} × ${name}`);
    erase.hidden = !crossing.line;
    if (crossing.line) {
      const { forward, back, labels } = crossing.counts;
      const detail = (way) => {
        const some = [...labels].filter(([, n]) => n[way]).map(([label, n]) => `${n[way]} × ${objectName(label)}`);
        return some.length ? ` (${some.join(', ')})` : '';
      };
      const [ahead, behind] = sidesOf(crossing.line, aspect);
      lines.push(`cruzaron hacia ${ahead}: ${forward}${detail('forward')}`, `cruzaron hacia ${behind}: ${back}${detail('back')}`);
    }
    if (lines.join() !== [...list.children].map((li) => li.textContent).join()) {
      list.replaceChildren(...lines.map((text) => el('li', { class: 'mono', text })));
    }
  }

  async function load() {
    state = 'loading';
    link = openWorker('./detect-worker.js');
    try {
      await link.ask({ type: 'init', model: 'object', delegate: 'CPU' }, [], LOAD_TIMEOUT);
      state = 'ready';
    } catch (e) {
      console.warn('Detección de objetos:', e.message);
      link.close();
      state = 'failed';
      error = 'No se pudo cargar Objetos. Comprueba que efficientdet_lite0.tflite esté en la carpeta pc/models.';
    }
    onChange();
  }

  return {
    node: el('div', { class: 'vision-tool' }, values.node, list, erase,
      el('p', { class: 'note', text: 'Arrastra una línea sobre el video para contar lo que la cruza. Un toque la quita.' }),
      el('p', { class: 'note', text: 'Conoce unas 80 cosas comunes y puede confundirse. No identifica personas: solo dice que hay una.' })),
    get state() { return state; },
    get error() { return error; },
    set minScore(value) { minScore = value; },
    select(value) {
      if (value === on) return;
      on = value;
      clear();
      if (on && state === 'off') load();
    },
    clear,
    wants: () => on && state === 'ready' && !busy && performance.now() - startedAt >= EVERY,
    async push(bitmap, tNs) {
      busy = true;
      startedAt = performance.now();
      const mine = epoch;
      try {
        const answer = await link.ask({ type: 'frame', bitmap, ms: Math.round(tNs / 1e6) }, [bitmap]);
        if (mine === epoch) {
          // Entero, sin filtrar: lo dudoso sirve para no perder lo que ya se seguía.
          const tracks = tracker.update(answer.found, tNs, minScore);
          crossing.update(tracks);
          found = tracks.filter((t) => !t.lost);
          show();
        }
      } catch (e) {
        console.warn('Objetos, cuadro perdido:', e.message);
      }
      busy = false;
      onChange();
    },
    pointer(kind, x, y) {
      if (kind === 'down') drawing = { a: { x, y }, b: { x, y } };
      else if (drawing && kind === 'cancel') drawing = null;
      else if (drawing) {
        drawing.b = { x, y };
        if (kind === 'up') {
          setLine(lineLength(drawing, aspect) < SHORTEST ? null : drawing);
          drawing = null;
        }
      }
      onChange();
    },
    draw(ctx, box, tNs) {
      aspect = box.w / box.h;
      const line = drawing ?? crossing.line;
      if (line) drawLine(ctx, line, COLORS.warn, box);
      for (const { id, label, x, y, w, h, trail } of tracker.at(tNs)) {
        const alpha = Math.min(1, 1 - (tNs - trail.at(-1).t - FADE_NS / 2) / FADE_NS);
        if (alpha <= 0) continue;
        if (trail.length > 2) drawTrail(ctx, trail, box);
        drawObject(ctx, { pts: [[x, y], [x + w, y + h]], alpha }, `${objectName(label)} ${id}`, COLORS.accent, box);
      }
    },
  };
}
