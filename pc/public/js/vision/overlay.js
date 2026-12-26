// Todo lo que el módulo de visión dibuja encima del video. `box` es la imagen dentro del lienzo, en píxeles CSS.
import { drawParts } from '../skeleton.js';
import { COLORS, MONO } from '../util.js';
import { angle, FINGER_ANGLES, POSE_ANGLES } from './math.js';

const MIN_VISIBILITY = 0.5;
const MIN_PALM = 80; // px: en una mano más pequeña los cinco números se tapan entre sí
const SAME_ANGLE = 1.5; // grados: por debajo de esto el número no cambia, para que se pueda leer
const AHEAD_NS = 80e6;

/** Etiqueta con su borde izquierdo en `x`, o centrada en `x` si `centered`. */
export function tag(ctx, text, x, y, color, alpha = 1, centered = false) {
  ctx.font = `600 12px ${MONO}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const w = ctx.measureText(text).width + 10;
  x = Math.max(0, Math.min(centered ? x - w / 2 : x, ctx.canvas.clientWidth - w)); // siempre entera dentro del video
  ctx.globalAlpha = 0.78 * alpha;
  ctx.fillStyle = COLORS.bg;
  ctx.beginPath();
  ctx.roundRect(x, y - 9, w, 18, 4);
  ctx.fill();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.fillText(text, x + 5, y + 0.5);
  ctx.globalAlpha = 1;
}

/** Esquinas redondeadas de una caja, con borde oscuro para que se lean sobre cualquier fondo. */
function corners(ctx, r, color, length, width, alpha = 1) {
  const l = Math.min(length, r.w / 2, r.h / 2);
  const bend = l * 0.4;
  const path = new Path2D();
  for (const [x, y, sx, sy] of [[r.x, r.y, 1, 1], [r.x + r.w, r.y, -1, 1], [r.x, r.y + r.h, 1, -1], [r.x + r.w, r.y + r.h, -1, -1]]) {
    path.moveTo(x + l * sx, y);
    path.lineTo(x + bend * sx, y);
    path.quadraticCurveTo(x, y, x, y + bend * sy);
    path.lineTo(x, y + l * sy);
  }
  ctx.lineCap = 'round';
  for (const [stroke, extra, opacity] of [[COLORS.bg, 2.5, 0.5], [color, 0, 1]]) {
    ctx.globalAlpha = opacity * alpha;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width + extra;
    ctx.stroke(path);
  }
  ctx.globalAlpha = 1;
}

const inside = (box, b) => ({ x: box.x + b.x * box.w, y: box.y + b.y * box.h, w: b.w * box.w, h: b.h * box.h });

/** `parts` viene de `createMotion().at()`. Cada parte recuerda en `memo` los grados que muestra. */
export function drawSkeleton(ctx, parts, box, withAngles) {
  drawParts(ctx, parts, box);
  if (!withAngles) return;
  const at = (p) => [box.x + p[0] * box.w, box.y + p[1] * box.h];
  const measure = ({ kind, pts, memo, alpha }, joints, color) => {
    for (const joint of joints) {
      const [a, b, c] = joint.map((i) => at(pts[i]));
      const degrees = angle(a, b, c);
      if (degrees === null) continue;
      const key = joint[1];
      if (!(Math.abs(degrees - memo[key]) < SAME_ANGLE)) memo[key] = degrees;
      const text = `${Math.round(memo[key])}°`;
      if (kind === 'pose') {
        tag(ctx, text, b[0] + 10, b[1] - 10, color, alpha);
        continue;
      }
      // Más allá de la punta del dedo, para no taparlo.
      const tip = at(pts[Math.ceil(key / 4) * 4]); // cada dedo termina en un múltiplo de cuatro
      const length = Math.hypot(tip[0] - b[0], tip[1] - b[1]) || 1;
      const beyond = 22 / length;
      tag(ctx, text, tip[0] + (tip[0] - b[0]) * beyond, tip[1] + (tip[1] - b[1]) * beyond, color, alpha, true);
    }
  };
  for (const part of parts) {
    const { kind, pts } = part;
    if (kind === 'pose') measure(part, POSE_ANGLES.filter((j) => j.every((i) => pts[i][3] >= MIN_VISIBILITY)), COLORS.second);
    if (kind !== 'hand') continue;
    const [wrist, knuckle] = [at(pts[0]), at(pts[9])];
    if (Math.hypot(wrist[0] - knuckle[0], wrist[1] - knuckle[1]) >= MIN_PALM) measure(part, FINGER_ANGLES, COLORS.accent);
  }
}

/** Línea con topes en las puntas y su medida al lado del centro. */
export function drawRuler(ctx, { a, b }, text, color, box) {
  const [x0, y0, x1, y1] = [box.x + a.x * box.w, box.y + a.y * box.h, box.x + b.x * box.w, box.y + b.y * box.h];
  const length = Math.hypot(x1 - x0, y1 - y0) || 1;
  const [nx, ny] = [(-(y1 - y0) / length) * 7, ((x1 - x0) / length) * 7];
  const path = new Path2D();
  for (const [p, q] of [[[x0, y0], [x1, y1]], [[x0 - nx, y0 - ny], [x0 + nx, y0 + ny]], [[x1 - nx, y1 - ny], [x1 + nx, y1 + ny]]]) {
    path.moveTo(...p);
    path.lineTo(...q);
  }
  ctx.lineCap = 'round';
  for (const [style, width, opacity] of [[COLORS.bg, 5, 0.5], [color, 2.5, 1]]) {
    ctx.globalAlpha = opacity;
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.stroke(path);
  }
  const side = ny > 0 ? -1 : 1; // la etiqueta va por encima de la línea
  const away = side * (2.4 + (Math.abs(nx) / 7) * (text.length * 0.55)); // más lejos si la línea es vertical, para no taparla
  tag(ctx, text, (x0 + x1) / 2 + nx * away, (y0 + y1) / 2 + ny * away, color, 1, true);
}

/** Línea de cruce, con borde oscuro para que se lea sobre cualquier fondo. */
export function drawLine(ctx, { a, b }, color, box) {
  ctx.beginPath();
  ctx.moveTo(box.x + a.x * box.w, box.y + a.y * box.h);
  ctx.lineTo(box.x + b.x * box.w, box.y + b.y * box.h);
  ctx.lineCap = 'round';
  for (const [style, width, opacity] of [[COLORS.bg, 6, 0.5], [color, 3, 1]]) {
    ctx.globalAlpha = opacity;
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

/** Anillo sobre un punto, con texto opcional al lado. */
export function drawSpot(ctx, { x, y }, text, box) {
  const [cx, cy] = [box.x + x * box.w, box.y + y * box.h];
  ctx.beginPath();
  ctx.arc(cx, cy, 9, 0, 2 * Math.PI);
  for (const [style, width, opacity] of [[COLORS.bg, 5, 0.5], [COLORS.text, 2, 1]]) {
    ctx.globalAlpha = opacity;
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  if (text) tag(ctx, text, cx + 16, cy, COLORS.text);
}

export function drawLayer(ctx, layer, box) {
  ctx.drawImage(layer, box.x, box.y, box.w, box.h);
}

/** Piezas contadas: partes cuyos dos puntos son las esquinas de su caja. */
export function drawBlobs(ctx, parts, box) {
  let number = 0;
  for (const { pts: [a, b], alpha, gone } of parts) {
    const r = inside(box, { x: a[0], y: a[1], w: b[0] - a[0], h: b[1] - a[1] });
    corners(ctx, r, COLORS.accent, 12, 2, alpha);
    if (!gone) tag(ctx, String(number += 1), r.x + 4, r.y + 13, COLORS.accent, alpha);
  }
}

/** Objeto reconocido: una parte cuyos dos puntos son las esquinas de su caja, con su nombre encima. */
export function drawObject(ctx, { pts: [a, b], alpha }, name, color, box) {
  const r = inside(box, { x: a[0], y: a[1], w: b[0] - a[0], h: b[1] - a[1] });
  corners(ctx, r, color, 16, 2, alpha);
  tag(ctx, name, r.x, Math.max(r.y - 12, box.y + 10), color, alpha);
}

/** Curva suave por la trayectoria, que se afina y se apaga hacia lo más viejo. */
export function drawTrail(ctx, trail, box) {
  const p = trail.map(({ x, y }) => [box.x + x * box.w, box.y + y * box.h]);
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  ctx.strokeStyle = COLORS.second;
  ctx.lineCap = 'round';
  for (let i = 1; i < p.length; i += 1) {
    const age = i / p.length;
    ctx.globalAlpha = 0.9 * age * age;
    ctx.lineWidth = 1 + 2.5 * age;
    ctx.beginPath();
    ctx.moveTo(...(i > 1 ? mid(p[i - 2], p[i - 1]) : p[0]));
    ctx.quadraticCurveTo(...p[i - 1], ...(i === p.length - 1 ? p[i] : mid(p[i - 1], p[i])));
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

/** Cuánto avanzó el objeto desde su último resultado hasta el cuadro `tNs`, según su velocidad reciente. */
function advance(trail, tNs) {
  const last = trail.at(-1);
  const first = trail.find((p) => last.t - p.t <= 100e6);
  if (!last || first === last) return { x: 0, y: 0 };
  const k = Math.min(Math.max(tNs - last.t, 0), AHEAD_NS) / (last.t - first.t);
  return { x: (last.x - first.x) * k, y: (last.y - first.y) * k };
}

export function drawTarget(ctx, target, box, tNs) {
  const by = target.box ? advance(target.trail, tNs) : { x: 0, y: 0 };
  const last = target.trail.at(-1);
  drawTrail(ctx, last && target.box ? [...target.trail, { x: last.x + by.x, y: last.y + by.y }] : target.trail, box);
  if (!target.box) return;
  const r = inside(box, { ...target.box, x: target.box.x + by.x, y: target.box.y + by.y });
  corners(ctx, r, COLORS.accent, 18, 2.5);
  if (target.confidence !== null) tag(ctx, `confianza ${target.confidence.toFixed(2)}`, r.x, r.y - 14, COLORS.accent);
}

/** Zona elegida con el puntero: la caja que se arrastra o el recorte del inspector. */
export function drawArea(ctx, area, box) {
  const r = inside(box, area);
  ctx.globalAlpha = 0.12;
  ctx.fillStyle = COLORS.accent;
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, Math.min(7, r.w / 2, r.h / 2));
  ctx.fill();
  corners(ctx, r, COLORS.accent, 18, 2.5);
}
