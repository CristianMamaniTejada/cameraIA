// Herramienta Pizarra: dibujar en el aire sobre el video. Pellizcar traza, soltar levanta el lápiz y la mano abierta borra.
// Los trazos terminados se pintan una sola vez en un lienzo aparte; en cada cuadro solo se copia ese lienzo y se dibuja lo
// que está en marcha, porque la detección usa la misma tarjeta gráfica.
import { COLORS, el } from '../util.js';
import { readings } from './extra-tools.js';
import { createPen, strokeOutline, traceOutline, UNIT } from './freehand.js';
import { tag } from './overlay.js';

const INKS = [['accent', 'Turquesa'], ['second', 'Azul'], ['warn', 'Amarillo'], ['text', 'Blanco']];
const SIZES = [[0.008, 'Fino'], [0.016, 'Medio'], [0.032, 'Grueso']]; // en lados cortos de la imagen
const EDGE = 3; // borde oscuro, en milésimas del alto: se lee sobre fondos claros
const SHOW_ERASE = 0.2; // antes de esta parte de la espera no se avisa: la mano puede ir de paso
const RING = 30; // px
const QUIET_MS = 500; // sin detecciones nuevas, el aviso de borrado ya no es cierto
const SAVED_SIDE = 1920; // px del lado mayor de la imagen guardada

const note = (text) => el('p', { class: 'note', text });
const button = (text, onclick) => el('button', { class: 'button quiet', type: 'button', text, onclick });
const picker = (id, label, choices, value, change) => {
  const select = el('select', { id, onchange: () => change(select.value) },
    ...choices.map(([key, text]) => el('option', { value: String(key), text })));
  select.value = String(value);
  return el('div', { class: 'row' }, el('label', { htmlFor: id, text: label }), select);
};

/** El contorno solo se recalcula cuando el trazo gana o pierde puntos; el tamaño en pantalla lo pone el lienzo. */
function shapeOf(stroke) {
  if (stroke.traced !== stroke.points.length) {
    stroke.traced = stroke.points.length;
    stroke.path = new Path2D();
    traceOutline(stroke.path, strokeOutline(stroke.points, { size: stroke.size, aspect: stroke.aspect }));
  }
  return stroke.path;
}

function paintStroke(ctx, stroke, { x, y, w, h }) {
  const path = shapeOf(stroke);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(w / (stroke.aspect * UNIT), h / UNIT);
  ctx.lineJoin = 'round';
  ctx.globalAlpha = 0.55;
  ctx.strokeStyle = COLORS.bg;
  ctx.lineWidth = 2 * EDGE; // la mitad de dentro queda debajo del relleno
  ctx.stroke(path);
  ctx.globalAlpha = 1;
  ctx.fillStyle = stroke.color;
  ctx.fill(path);
  ctx.restore();
}

/** Anillo que se llena sobre la mano abierta, con el porcentaje y cómo evitarlo escritos al lado. */
function drawErasing(ctx, { progress, at }, box) {
  const [x, y] = [box.x + at[0] * box.w, box.y + at[1] * box.h];
  ctx.lineCap = 'round';
  for (const [style, width, part, opacity] of [[COLORS.bg, 9, 1, 0.6], [COLORS.warn, 5, progress, 1]]) {
    ctx.globalAlpha = opacity;
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(x, y, RING, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * part);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  const below = y + RING + 38 < box.y + box.h ? 1 : -1; // los dos renglones siempre dentro de la imagen
  tag(ctx, `borrando todo ${Math.round(progress * 100)} %`, x, y + below * (RING + 16), COLORS.warn, 1, true);
  tag(ctx, 'cierra la mano para cancelar', x, y + below * (RING + 36), COLORS.text, 1, true);
}

/** `onChange` avisa cuando un botón cambió el dibujo; lo que llega de `update` se ve con el cuadro siguiente. */
export function createAirDraw({ onChange }) {
  const pen = createPen();
  let strokes = [];
  let live = [];
  let wiped = null; // lo último que se borró: Deshacer lo recupera mientras no haya un trazo nuevo
  let erase = null;
  let updatedAt = 0;
  let picture = { width: 1080, height: 1920 };
  let color = COLORS[INKS[0][0]];
  let size = SIZES[1][0];
  let layer = null;
  let painted = 0; // cuántos trazos tiene ya el lienzo aparte

  const values = readings(['Lápiz', 'Trazos']);
  const status = el('p', { class: 'note', role: 'status' });
  const undo = button('Deshacer', () => {
    if (strokes.length) strokes.pop();
    else if (wiped) [strokes, wiped] = [wiped, null];
    repaint();
    say('');
    onChange();
  });
  const wipe = button('Borrar', () => {
    clear();
    onChange();
  });
  const save = button('Guardar imagen', keep);
  const node = el('div', { class: 'vision-tool' },
    note('Junta el pulgar y el índice para dibujar en el aire y sepáralos para levantar el lápiz. Para borrar todo, deja la mano abierta y quieta un segundo.'),
    values.node,
    picker('vision-ink', 'Color', INKS, INKS[0][0], (key) => { color = COLORS[key]; }),
    picker('vision-nib', 'Grosor', SIZES, size, (value) => { size = Number(value); }),
    el('div', { class: 'row' }, undo, wipe, save), status,
    note('La imagen se guarda sin el video, con fondo transparente.'));

  function say(text) {
    if (status.textContent !== text) status.textContent = text;
  }
  function show() {
    values.set(live.length > 1 ? 'dibujan dos manos' : live.length ? 'dibujando' : 'levantado', String(strokes.length));
    undo.disabled = !strokes.length && !wiped;
    undo.textContent = !strokes.length && wiped ? 'Recuperar lo borrado' : 'Deshacer';
    wipe.disabled = !strokes.length && !live.length;
    save.disabled = !strokes.length;
  }
  /** El lienzo aparte ya no vale: se vuelve a pintar entero la próxima vez que haga falta. */
  function repaint() {
    painted = 0;
    if (!strokes.length) layer = null;
    show();
  }
  function empty() {
    if (strokes.length) {
      wiped = strokes;
      say('Se borró todo. Puedes recuperarlo hasta que hagas otro trazo.');
    }
    [strokes, live, erase] = [[], [], null];
    repaint();
  }
  function clear() {
    pen.reset(); // también lo que se está dibujando
    empty();
  }

  /** Copia al lienzo aparte solo los trazos que le faltan, o todos si cambió de tamaño. */
  function fillLayer(w, h) {
    layer ??= el('canvas');
    if (layer.width !== w || layer.height !== h) [layer.width, layer.height, painted] = [w, h, 0]; // cambiar el tamaño lo vacía
    if (painted === strokes.length) return;
    const ctx = layer.getContext('2d');
    if (!painted) ctx.clearRect(0, 0, w, h);
    for (; painted < strokes.length; painted += 1) paintStroke(ctx, strokes[painted], { x: 0, y: 0, w, h });
  }

  function keep() {
    const scale = SAVED_SIDE / Math.max(picture.width, picture.height);
    const canvas = el('canvas', { width: Math.round(picture.width * scale), height: Math.round(picture.height * scale) });
    const ctx = canvas.getContext('2d');
    for (const stroke of strokes) paintStroke(ctx, stroke, { x: 0, y: 0, w: canvas.width, h: canvas.height });
    canvas.toBlob((blob) => {
      if (!blob) {
        say('No se pudo crear la imagen. Vuelve a intentarlo.');
        return;
      }
      const href = URL.createObjectURL(blob);
      const now = new Date();
      const two = (n) => String(n).padStart(2, '0');
      const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(two).join('');
      const download = `pizarra_${day}_${[now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join('')}.png`;
      el('a', { href, download }).click();
      setTimeout(() => URL.revokeObjectURL(href), 10_000); // la descarga todavía lo está leyendo
      say(`Imagen enviada a Descargas: ${download}`);
    }, 'image/png');
  }

  show();
  return {
    node,
    clear,
    update(track) {
      const now = pen.update(track);
      if (track.width > 0 && track.height > 0) picture = { width: track.width, height: track.height };
      updatedAt = performance.now();
      for (const stroke of [...now.live, ...now.done]) {
        stroke.color ??= color; // el del momento en que empezó
        stroke.size ??= size * Math.min(stroke.aspect, 1);
      }
      live = now.live;
      if (now.done.length) {
        strokes.push(...now.done);
        wiped = null;
      }
      const any = strokes.length > 0;
      if (now.wipe && any) empty();
      else {
        const before = erase;
        erase = any && now.erase?.progress >= SHOW_ERASE ? now.erase : null;
        if (erase && !before) say('Borrando todo. Cierra la mano para cancelar.');
        else if (before && !erase) say('Borrado cancelado.');
        else if (live.length) say('');
        show();
      }
    },
    draw(ctx, box) {
      if (!(box.w > 0 && box.h > 0)) return;
      if (strokes.length) {
        const { a } = ctx.getTransform(); // píxeles reales por píxel CSS
        fillLayer(Math.max(1, Math.round(box.w * a)), Math.max(1, Math.round(box.h * a)));
        ctx.drawImage(layer, box.x, box.y, box.w, box.h);
      }
      for (const stroke of live) paintStroke(ctx, stroke, box);
      if (erase && performance.now() - updatedAt < QUIET_MS) drawErasing(ctx, erase, box);
    },
  };
}
