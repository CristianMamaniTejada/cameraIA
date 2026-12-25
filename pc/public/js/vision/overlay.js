// Todo lo que el módulo de visión dibuja encima del video. `box` es la imagen dentro del lienzo, en píxeles CSS.
import { drawTrack } from '../skeleton.js';
import { COLORS, MONO } from '../util.js';
import { angle, FINGER_ANGLES, POSE_ANGLES } from './math.js';

const MIN_VISIBILITY = 0.5;
const MIN_PALM = 60; // px: en una mano más pequeña los cinco números se tapan entre sí

function tag(ctx, text, x, y, color) {
  ctx.font = `600 12px ${MONO}`;
  ctx.textBaseline = 'middle';
  const w = ctx.measureText(text).width + 8;
  ctx.globalAlpha = 0.78;
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(x, y - 9, w, 18);
  ctx.globalAlpha = 1;
  ctx.fillStyle = color;
  ctx.fillText(text, x + 4, y + 0.5);
}

/** Esquinas de una caja: se ve el objeto y no solo el marco. */
function corners(ctx, r, color, length, width) {
  const l = Math.min(length, r.w / 2, r.h / 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [x, y, sx, sy] of [[r.x, r.y, 1, 1], [r.x + r.w, r.y, -1, 1], [r.x, r.y + r.h, 1, -1], [r.x + r.w, r.y + r.h, -1, -1]]) {
    ctx.moveTo(x + l * sx, y);
    ctx.lineTo(x, y);
    ctx.lineTo(x, y + l * sy);
  }
  ctx.stroke();
}

const inside = (box, b) => ({ x: box.x + b.x * box.w, y: box.y + b.y * box.h, w: b.w * box.w, h: b.h * box.h });

export function drawSkeleton(ctx, track, box, withAngles) {
  drawTrack(ctx, { ...track, pose: track.pose?.map(([x, y, , vis]) => ({ x, y, vis })) ?? null }, box);
  if (!withAngles) return;
  const at = (p) => [box.x + p[0] * box.w, box.y + p[1] * box.h];
  const measure = (pts, joints, color) => {
    for (const joint of joints) {
      const [a, b, c] = joint.map((i) => at(pts[i]));
      const degrees = angle(a, b, c);
      if (degrees !== null) tag(ctx, `${Math.round(degrees)}°`, b[0] + 8, b[1] - 8, color);
    }
  };
  if (track.pose) measure(track.pose, POSE_ANGLES.filter((j) => j.every((i) => track.pose[i][3] >= MIN_VISIBILITY)), COLORS.second);
  for (const { pts } of track.hands) {
    const [wrist, knuckle] = [at(pts[0]), at(pts[9])];
    if (Math.hypot(wrist[0] - knuckle[0], wrist[1] - knuckle[1]) >= MIN_PALM) measure(pts, FINGER_ANGLES, COLORS.accent);
  }
}

export function drawEdges(ctx, edges, box) {
  ctx.drawImage(edges, box.x, box.y, box.w, box.h);
}

export function drawBlobs(ctx, boxes, box) {
  boxes.forEach((b, i) => {
    const r = inside(box, b);
    corners(ctx, r, COLORS.accent, 10, 2);
    tag(ctx, String(i + 1), r.x, r.y, COLORS.accent);
  });
}

export function drawTarget(ctx, target, box) {
  ctx.strokeStyle = COLORS.second;
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  for (let i = 1; i < target.trail.length; i += 1) {
    const [a, b] = [target.trail[i - 1], target.trail[i]];
    ctx.globalAlpha = 0.15 + (0.85 * i) / target.trail.length;
    ctx.beginPath();
    ctx.moveTo(box.x + a.x * box.w, box.y + a.y * box.h);
    ctx.lineTo(box.x + b.x * box.w, box.y + b.y * box.h);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  if (!target.box) return;
  const r = inside(box, target.box);
  corners(ctx, r, COLORS.accent, 16, 2.5);
  if (target.confidence !== null) tag(ctx, `confianza ${target.confidence.toFixed(2)}`, r.x, r.y - 14, COLORS.accent);
}

/** Zona elegida con el puntero: la caja que se arrastra o el recorte del inspector. */
export function drawArea(ctx, area, box) {
  const r = inside(box, area);
  ctx.globalAlpha = 0.12;
  ctx.fillStyle = COLORS.accent;
  ctx.fillRect(r.x, r.y, r.w, r.h);
  ctx.globalAlpha = 1;
  corners(ctx, r, COLORS.accent, 16, 2.5);
}
