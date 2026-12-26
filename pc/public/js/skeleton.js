// Dibujo por líneas de manos, cuerpo y rostro, con las conexiones estándar de MediaPipe. Lo usan el video en vivo y las
// grabaciones. Los puntos llegan en 0..1 y `box` es el rectángulo de la imagen dentro del lienzo, en píxeles CSS.
import { COLORS } from './util.js';

const FINGERS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
const PALM = [0, 1, 5, 9, 13, 17];
const LIMBS = [[11, 12], [11, 23], [12, 24], [23, 24], [11, 13], [13, 15], [12, 14], [14, 16], [23, 25], [25, 27], [24, 26], [26, 28],
  [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32]];
const PALMS = [[15, [[15, 17], [15, 19], [17, 19], [15, 21]]], [16, [[16, 18], [16, 20], [18, 20], [16, 22]]]]; // manos según el cuerpo
const HEAD = [8, 6, 5, 4, 0, 1, 2, 3, 7];
const TORSO = [11, 12, 24, 23];
const JOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const OUTLINE = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
const FEATURES = [
  [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466],
  [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
  [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185],
  [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191],
];
const HAND_NEAR_WRIST = 0.12;

const clamp = (v, low, high) => Math.min(Math.max(v, low), high);
const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const placed = (pts, box) => pts.map((p) => [box.x + p[0] * box.w, box.y + p[1] * box.h, p[3] ?? 1]);
/** Un punto dudoso se desvanece en vez de aparecer y desaparecer. */
const clarity = (...points) => clamp((Math.min(...points.map((p) => p[2])) - 0.4) / 0.2, 0, 1);

/**
 * Traza `layers` (`[líneas, ancho]`, cada línea una lista de puntos) con luz suave, borde oscuro y color: se lee igual
 * sobre una pared blanca que sobre un fondo negro. Son pocas trazas simples a propósito: la detección usa la misma
 * tarjeta gráfica, y un dibujo pesado la frena.
 */
function strokes(ctx, layers, color, glow, unit, alpha) {
  const paths = layers.map(([lines, width]) => {
    const path = new Path2D();
    for (const line of lines) line.forEach((p, i) => (i ? path.lineTo(p[0], p[1]) : path.moveTo(p[0], p[1])));
    return [path, width];
  });
  const all = new Path2D();
  for (const [path] of paths) all.addPath(path);
  const stroke = (path, style, width, opacity) => {
    ctx.globalAlpha = opacity * alpha;
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.stroke(path);
  };
  const widest = Math.max(...paths.map(([, width]) => width));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  stroke(all, glow, widest + 7 * unit, 0.2);
  stroke(all, COLORS.bg, widest + 1.5, 0.5);
  for (const [path, width] of paths) stroke(path, color, width, 1);
}

/** Curva cerrada que pasa por el medio de cada tramo: el contorno no muestra esquinas. */
function loop(path, points) {
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  path.moveTo(...mid(points.at(-1), points[0]));
  points.forEach((p, i) => path.quadraticCurveTo(p[0], p[1], ...mid(p, points[(i + 1) % points.length])));
  path.closePath();
}

/** Luz suave, borde oscuro y relleno: se lee igual sobre una pared blanca que sobre un fondo negro. */
function paint(ctx, path, fill, glow, unit, alpha) {
  ctx.lineJoin = 'round';
  ctx.globalAlpha = 0.2 * alpha;
  ctx.strokeStyle = glow;
  ctx.lineWidth = 7 * unit;
  ctx.stroke(path);
  ctx.globalAlpha = 0.55 * alpha;
  ctx.strokeStyle = COLORS.bg;
  ctx.lineWidth = 2;
  ctx.stroke(path);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = fill;
  ctx.fill(path);
}

/** Puntos redondos: una línea sin largo con puntas redondas, todos en una sola traza. */
function dots(ctx, points, r, color, alpha) {
  const path = new Path2D();
  for (const [x, y] of points) {
    path.moveTo(x, y);
    path.lineTo(x, y);
  }
  ctx.lineCap = 'round';
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2 * r;
  ctx.stroke(path);
}

function drawHand(ctx, pts, box, alpha) {
  const p = placed(pts, box);
  const size = Math.max(gap(p[0], p[9]), gap(p[5], p[17]) * 1.3);
  const unit = clamp(size / 90, 0.5, 1.7); // las líneas crecen con la mano: de lejos no la tapan
  const palm = new Path2D();
  PALM.forEach((i) => palm.lineTo(p[i][0], p[i][1]));
  palm.closePath();
  ctx.globalAlpha = 0.13 * alpha;
  ctx.fillStyle = COLORS.accent;
  ctx.fill(palm);

  const bones = [0, 1, 2].map((j) => FINGERS.map((f) => [p[f[j]], p[f[j + 1]]])); // de la palma a la punta, cada vez más finos
  // Del azul del brazo al turquesa de los dedos.
  const color = ctx.createLinearGradient(p[0][0], p[0][1], p[9][0], p[9][1]);
  color.addColorStop(0, COLORS.second);
  color.addColorStop(1, COLORS.accent);
  const outline = [...PALM, PALM[0]].map((i) => p[i]);
  strokes(ctx, [[[outline], 3 * unit], [bones[0], 4.6 * unit], [bones[1], 3.7 * unit], [bones[2], 2.8 * unit]], color, COLORS.accent, unit, alpha);
  if (unit > 0.6) dots(ctx, FINGERS.flatMap((f) => f.slice(0, 3)).map((i) => p[i]), 1.3 * unit, COLORS.bg, 0.8 * alpha);
  const tips = FINGERS.map((f) => p[f[3]]);
  dots(ctx, tips, 4.2 * unit, COLORS.accent, 0.35 * alpha);
  dots(ctx, tips, 2.3 * unit, COLORS.text, alpha);
}

function drawPose(ctx, pts, box, alpha, { hands, face }) {
  const p = placed(pts, box);
  const unit = clamp(Math.max(gap(p[11], p[12]), gap(p[11], p[23]) * 0.6) / 110, 0.5, 1.8);
  const torso = clarity(...TORSO.map((i) => p[i]));
  if (torso > 0) {
    const path = new Path2D();
    TORSO.forEach((i) => path.lineTo(p[i][0], p[i][1]));
    path.closePath();
    ctx.globalAlpha = 0.1 * alpha * torso;
    ctx.fillStyle = COLORS.second;
    ctx.fill(path);
  }
  // Donde ya hay una mano detallada, la del cuerpo solo estorba.
  const plain = PALMS.filter(([wrist]) => !hands.some((h) => gap(h.pts[0], pts[wrist]) < HAND_NEAR_WRIST)).flatMap(([, lines]) => lines);
  const groups = new Map(); // opacidad → anchos → huesos: casi siempre una sola opacidad
  const add = (list, width) => {
    for (const [a, b] of list) {
      const seen = Math.round(clarity(p[a], p[b]) * 5) / 5;
      if (!seen) continue;
      if (!groups.has(seen)) groups.set(seen, new Map());
      const widths = groups.get(seen);
      if (!widths.has(width)) widths.set(width, []);
      widths.get(width).push([p[a], p[b]]);
    }
  };
  add(LIMBS, 4.2);
  add(plain, 2.4);
  if (!face) add(HEAD.slice(1).map((b, i) => [HEAD[i], b]), 2.4);
  for (const [seen, widths] of groups) {
    strokes(ctx, [...widths].map(([width, lines]) => [lines, width * unit]), COLORS.second, COLORS.second, unit, alpha * seen);
  }
  const joints = JOINTS.filter((i) => clarity(p[i]) > 0.5).map((i) => p[i]);
  dots(ctx, joints, 4.6 * unit, COLORS.bg, 0.75 * alpha);
  dots(ctx, joints, 2.6 * unit, COLORS.text, alpha);
}

function drawFace(ctx, pts, box, alpha) {
  const p = placed(pts, box);
  const unit = clamp(gap(p[10], p[152]) / 160, 0.6, 1.6);
  const line = (list, width, opacity) => {
    const path = new Path2D();
    for (const points of list) loop(path, points.map((i) => p[i]));
    ctx.globalAlpha = 0.45 * alpha * opacity;
    ctx.strokeStyle = COLORS.bg;
    ctx.lineWidth = (width + 1.8) * unit;
    ctx.stroke(path);
    ctx.globalAlpha = alpha * opacity;
    ctx.strokeStyle = COLORS.warn;
    ctx.lineWidth = width * unit;
    ctx.stroke(path);
  };
  line([OUTLINE], 1.1, 0.6);
  line(FEATURES, 1.5, 1);
}

/** Dibuja partes `{ kind: 'hand'|'pose'|'face', pts, alpha }`; en `pose`, cada punto lleva su visibilidad en `[3]`. */
export function drawParts(ctx, parts, box) {
  const of = (kind) => parts.filter((part) => part.kind === kind);
  const [hands, face] = [of('hand'), of('face')];
  for (const { pts, alpha } of face) drawFace(ctx, pts, box, alpha);
  for (const { pts, alpha } of of('pose')) drawPose(ctx, pts, box, alpha, { hands, face: face.length > 0 });
  for (const { pts, alpha } of hands) drawHand(ctx, pts, box, alpha);
  ctx.globalAlpha = 1;
}

/** Dibuja un resultado completo. */
export function drawTrack(ctx, track, box) {
  const part = (kind, pts) => pts && { kind, pts, alpha: 1 };
  drawParts(ctx, [...track.hands.map((h) => part('hand', h.pts)), part('pose', track.pose), part('face', track.face?.pts)].filter(Boolean), box);
}
