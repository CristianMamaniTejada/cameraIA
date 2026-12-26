// Objetos: reconoce cosas comunes con EfficientDet-Lite0. Va en el procesador, para no quitarle tarjeta gráfica al esqueleto.
import { COLORS, el } from '../util.js';
import { readings } from './extra-tools.js';
import { objectName, tally } from './labels.js';
import { createMotion } from './motion.js';
import { drawObject } from './overlay.js';
import { openWorker } from './worker-link.js';

const EVERY = 120; // ms entre cálculos
const LOAD_TIMEOUT = 60_000;

export function createObjects({ onChange }) {
  const motions = new Map(); // etiqueta → movimiento de sus cajas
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

  function clear() {
    epoch += 1;
    found = null;
    motions.clear();
    show();
  }

  function show() {
    values.set(found ? String(found.length) : 'sin datos');
    const lines = tally(found ?? []).map(([name, n]) => `${n} × ${name}`);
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
    node: el('div', { class: 'vision-tool' }, values.node, list,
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
          found = answer.found.filter((o) => o.score >= minScore);
          for (const { label } of found) if (!motions.has(label)) motions.set(label, createMotion());
          for (const [label, motion] of motions) {
            const hands = found.filter((o) => o.label === label).map(({ x, y, w, h }) => ({ pts: [[x, y, 0], [x + w, y + h, 0]] }));
            motion.add({ t_ns: tNs, hands, pose: null, face: null });
          }
          show();
        }
      } catch (e) {
        console.warn('Objetos, cuadro perdido:', e.message);
      }
      busy = false;
      onChange();
    },
    draw(ctx, box, tNs, now) {
      for (const [label, motion] of motions) {
        for (const part of motion.at(tNs, now)) drawObject(ctx, part, objectName(label), COLORS.accent, box);
      }
    },
  };
}
