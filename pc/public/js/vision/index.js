// Módulo de visión del panel: detecta, dibuja encima del video y ofrece las herramientas. Contrato en docs/ARQUITECTURA.md.
import { el } from '../util.js';
import { createAirDraw } from './air-draw.js';
import { createCompute } from './compute.js';
import { createDetector } from './detector.js';
import { createMeasure, createReps, createSpot, createWatch, readings } from './extra-tools.js';
import { createInspector } from './inspector.js';
import { boxFrom, createGestureClassifier } from './math.js';
import { createMotion } from './motion.js';
import { createObjects } from './objects.js';
import { drawArea, drawBlobs, drawLayer, drawSkeleton, drawTarget } from './overlay.js';
import { createTrackLog } from './track-log.js';

const TOOLS = {
  inspect: 'Inspector', track: 'Rastrear', count: 'Contar piezas', edges: 'Bordes',
  measure: 'Medir', color: 'Color', motion: 'Movimiento', reps: 'Repeticiones',
  objects: 'Objetos', board: 'Pizarra',
};
const FROM_PIXELS = ['track', 'count', 'edges', 'color', 'motion']; // las que calcula `compute`
const GESTURES = { none: 'ninguno', pinch: 'pellizco', open_hand: 'mano abierta', fist: 'puño' };
const PARTS = [['hand', 'Manos', true], ['pose', 'Cuerpo', true], ['face', 'Rostro', false]];

export function createVision({ mount, snapshot = async () => null }) {
  const motion = createMotion();
  const pieces = createMotion(); // las cajas del conteo se mueven igual: cada una es una parte de dos puntos
  let counted = null;
  let moved = null; // último resultado de Movimiento ya contado
  const classifier = createGestureClassifier();
  const log = createTrackLog();
  const saved = (key, usual) => (localStorage.getItem(`vision.${key}`) ?? (usual ? 'si' : 'no')) === 'si';
  const parts = Object.fromEntries(PARTS.map(([key, , usual]) => [key, saved(key, usual)]));
  let angles = saved('angles', true);
  let tool = null;
  let drag = null; // { from, to } mientras se dibuja una caja
  let latest = null;
  let gesture = 'none';

  const vision = {
    onRepaint: () => {},
    onGesture: () => {},
    wants: (tNs) => detector.wants(tNs) || compute.wants() || objects.wants(),
    push,
    draw,
    pointer,
    recording(id) {
      log.start(id);
      detector.always = id !== null;
      show();
    },
    takeTrack: (id) => log.take(id),
    reset,
    stats: () => detector.stats(),
  };

  // ---------- Controles ----------

  const check = (text, on, change) => el('label', { class: 'check' },
    el('input', { type: 'checkbox', checked: on, onchange: (e) => change(e.target.checked) }), text);
  const remember = (key, on) => localStorage.setItem(`vision.${key}`, on ? 'si' : 'no');

  const status = el('p', { class: 'note', role: 'status' });
  const seen = readings(['Detectado', 'Gesto', 'Calcula con']);
  const skeleton = el('section', { class: 'panel', 'aria-labelledby': 'vision-skeleton' },
    el('h2', { class: 'panel-head', id: 'vision-skeleton' }, 'Esqueleto ', el('span', { class: 'tag', 'data-origin': 'estimado', text: 'estimado' })),
    el('div', { class: 'row tight vision-parts' },
      ...PARTS.map(([key, text]) => check(text, parts[key], (on) => usePart(key, on))),
      check('Ángulos', angles, (on) => {
        angles = on;
        remember('angles', on);
        refresh();
      })),
    seen.node, status);

  function usePart(key, on) {
    parts[key] = on;
    remember(key, on);
    detector.use(key, on);
    motion.clear();
    latest = null;
    if (key === 'hand') calm();
    refresh();
  }

  const buttons = Object.entries(TOOLS).map(([key, text]) => el('button', {
    class: 'button', type: 'button', text, 'aria-pressed': 'false', onclick: () => choose(tool === key ? null : key),
  }));
  const slider = (name, props, format, change) => {
    const output = el('output', { class: 'mono' });
    const input = el('input', { type: 'range', id: `vision-${name}`, ...props, oninput: () => change(Number(input.value)) });
    output.htmlFor = input.id;
    const update = () => { output.textContent = format(Number(input.value)); };
    input.addEventListener('input', update);
    return { input, output, update };
  };
  const minArea = (v) => 10 ** v; // de 0,01 % a 20 % de la imagen, en escala logarítmica
  const percent = (v) => `${(minArea(v) * 100).toLocaleString('es', { maximumSignificantDigits: 2 })} %`;
  const area = slider('area', { min: -4, max: -0.7, step: 0.05 }, percent, (v) => { compute.options.minArea = minArea(v); });
  const threshold = slider('edges', { min: 5, max: 255, step: 5 }, String, (v) => { compute.options.threshold = v; });
  const change = slider('change', { min: 6, max: 60, step: 2 }, String, (v) => { compute.options.change = v; });
  const setting = (label, { input, output }) => el('div', { class: 'vision-setting' }, el('label', { htmlFor: input.id, text: label }), input, output);

  const inspector = createInspector({ snapshot, onChange: () => vision.onRepaint() });
  const measure = createMeasure({ onChange: () => vision.onRepaint() });
  const spot = createSpot({ onPoint: (p) => {
    compute.options.point = p;
    vision.onRepaint();
  } });
  const watch = createWatch({ setting: setting('Cambio mínimo', change) });
  const reps = createReps();
  const objects = createObjects({ onChange: () => show() });
  const sure = slider('sure', { min: 0.25, max: 0.9, step: 0.05, value: 0.45 }, (v) => `${Math.round(v * 100)} %`, (v) => { objects.minScore = v; });
  objects.node.firstChild.after(setting('Seguridad mínima', sure));
  const board = createAirDraw({ onChange: () => vision.onRepaint() });
  const extra = { measure, color: spot, reps, objects, board }; // las que dibujan por su cuenta
  const tracked = readings(['Estado', 'Velocidad', 'Confianza']);
  const release = el('button', { class: 'button quiet', type: 'button', text: 'Soltar', onclick: () => compute.release() });
  const count = readings(['Piezas']);
  const bodies = {
    inspect: inspector.node,
    track: el('div', { class: 'vision-tool' },
      el('p', { class: 'note', text: 'Arrastra una caja alrededor del objeto en el video. La velocidad se mide sobre la imagen reducida de análisis.' }), tracked.node, release),
    count: el('div', { class: 'vision-tool' }, count.node, setting('Área mínima', area),
      el('p', { class: 'note', text: 'Funciona mejor con piezas sueltas sobre un fondo liso.' })),
    edges: el('div', { class: 'vision-tool' }, setting('Umbral', threshold),
      el('p', { class: 'note', text: 'Salto de brillo mínimo para marcar un borde. Más bajo muestra más detalle y más ruido.' })),
    measure: measure.node,
    color: spot.node,
    motion: watch.node,
    reps: reps.node,
    objects: objects.node,
    board: board.node,
  };
  const problem = el('p', { class: 'note', role: 'status', hidden: true });
  const tools = el('section', { class: 'panel', 'aria-labelledby': 'vision-tools' },
    el('h2', { class: 'panel-head', id: 'vision-tools', text: 'Herramientas' }),
    el('div', { class: 'controls' }, ...buttons), problem, ...Object.values(bodies));

  // ---------- Cálculo ----------

  const detector = createDetector({ onTrack, onChange: () => show() });
  const compute = createCompute({ onChange: () => show() });
  area.input.value = Math.log10(compute.options.minArea);
  threshold.input.value = compute.options.threshold;
  change.input.value = compute.options.change;
  area.update();
  threshold.update();
  change.update();
  sure.update();

  function onTrack(track) {
    latest = track;
    motion.add(track);
    log.add(track);
    if (parts.hand) {
      const g = classifier.update(track.hands, track.width / track.height);
      gesture = g.gesture ?? g;
      if (tool !== 'board') vision.onGesture(g); // la Pizarra usa los mismos gestos que la foto y el zoom
    }
    if (tool === 'reps') reps.update(track);
    if (tool === 'board') board.update(track);
    show(); // se dibuja con el cuadro siguiente: pintar también ahora le quita tarjeta gráfica a la detección
  }

  async function push(bitmap, tNs) {
    const takers = [compute, objects].filter((t) => t.wants());
    if (detector.wants(tNs)) takers.push(detector);
    const last = takers.pop(); // se queda con el original; los demás, con una copia
    for (const taker of takers) {
      try {
        taker.push(await createImageBitmap(bitmap), tNs);
      } catch { /* sin memoria para otra copia: la herramienta espera al cuadro siguiente */ }
    }
    if (last) last.push(bitmap, tNs);
    else bitmap.close();
  }

  // ---------- Dibujo y puntero ----------

  function draw(ctx, box, tNs) {
    ctx.save();
    const { layer, boxes, boxesNs, target } = compute.view;
    const now = performance.now();
    if (layer) drawLayer(ctx, layer, box);
    drawSkeleton(ctx, motion.at(tNs, now), box, angles);
    if (boxes !== counted) {
      counted = boxes;
      if (!boxes) pieces.clear();
      else pieces.add({ t_ns: boxesNs, hands: boxes.map((b) => ({ pts: [[b.x, b.y, 0], [b.x + b.w, b.y + b.h, 0]] })), pose: null, face: null });
    }
    if (boxes) drawBlobs(ctx, pieces.at(tNs, now), box);
    if (target) drawTarget(ctx, target, box, tNs);
    extra[tool]?.draw(ctx, box, tNs);
    if (drag) drawArea(ctx, boxFrom(drag.from, drag.to), box);
    if (tool === 'inspect' && inspector.area) drawArea(ctx, inspector.area, box);
    ctx.restore();
  }

  function pointer(kind, x, y) {
    if (tool === 'inspect') {
      inspector.pointer(kind, x, y);
      return;
    }
    if (extra[tool]) {
      extra[tool].pointer?.(kind, x, y);
      return;
    }
    if (tool !== 'track') return;
    if (kind === 'down') drag = { from: { x, y }, to: { x, y } };
    else if (drag && kind === 'cancel') drag = null;
    else if (drag) {
      drag.to = { x, y };
      if (kind === 'up') {
        compute.follow(boxFrom(drag.from, drag.to));
        drag = null;
      }
    }
    vision.onRepaint();
  }

  // ---------- Estado en pantalla ----------

  function choose(value) {
    tool = value;
    drag = null;
    inspector.clear();
    compute.select(FROM_PIXELS.includes(value) ? value : null);
    objects.select(value === 'objects');
    const needs = { reps: 'pose', board: 'hand' }[value]; // sin detectar esa parte, la herramienta no tendría qué mirar
    if (needs && !parts[needs]) skeleton.querySelectorAll('input')[PARTS.findIndex(([key]) => key === needs)].click();
    if (value === 'board') calm();
    show();
    vision.onRepaint();
  }

  function show() {
    const { loading, errors, delegate } = detector.status();
    const hands = latest?.hands.length ?? 0;
    const found = [hands && `${hands} ${hands === 1 ? 'mano' : 'manos'}`, latest?.pose && 'cuerpo', latest?.face && 'rostro'].filter(Boolean);
    seen.set(!latest ? 'sin datos' : found.join(', ') || 'nada', parts.hand && latest ? GESTURES[gesture] : 'sin datos',
      { GPU: 'tarjeta gráfica', CPU: 'procesador' }[delegate] ?? (delegate ? 'ambos' : 'sin datos'));
    const messages = [
      loading.length && `Preparando la detección de ${loading.join(' y ')}. La primera vez tarda unos segundos.`,
      ...errors,
      log.full && 'La grabación es muy larga: el esqueleto se guarda solo hasta aquí.',
    ].filter(Boolean);
    if (status.textContent !== messages.join(' ')) status.textContent = messages.join(' ');
    status.hidden = messages.length === 0;

    const view = compute.view;
    Object.keys(TOOLS).forEach((key, i) => buttons[i].setAttribute('aria-pressed', String(key === tool)));
    for (const [key, body] of Object.entries(bodies)) body.hidden = key !== tool || (FROM_PIXELS.includes(key) && view.state === 'failed');
    const active = tool === 'objects' ? objects : view.tool && view;
    const text = !active ? '' : active.state === 'loading' ? 'Preparando la herramienta…' : active.state === 'failed' ? active.error : active.note ?? '';
    if (problem.textContent !== text) problem.textContent = text;
    problem.hidden = text === '';
    const { target } = view;
    release.disabled = !target;
    tracked.set(!target ? 'sin objeto' : target.lost ? 'perdido, buscando' : 'siguiendo',
      target?.speed != null ? `${target.speed.toFixed(0)} px/s` : 'sin datos',
      target?.confidence != null ? target.confidence.toFixed(2) : 'sin datos');
    if (tool === 'color') spot.update(view.color);
    if (tool === 'motion' && view.movement !== moved) watch.update(moved = view.movement);
    count.set(view.boxes ? String(view.boxes.length) : 'sin datos');
  }

  function refresh() {
    show();
    vision.onRepaint();
  }

  /** Sin manos que mirar, el panel no debe quedarse con un gesto a medias. */
  function calm() {
    classifier.reset();
    gesture = 'none';
    vision.onGesture('none');
  }

  function reset() {
    detector.clear();
    compute.reset();
    motion.clear();
    inspector.forget();
    measure.clear(); // otro celular u otra toma: la escala ya no vale
    reps.clear();
    objects.clear();
    board.clear();
    calm();
    latest = null;
    drag = null;
    refresh();
  }

  mount.replaceChildren(skeleton, tools);
  for (const [key] of PARTS) if (parts[key]) detector.use(key, true);
  show();
  return vision;
}
