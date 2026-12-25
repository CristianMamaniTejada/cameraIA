// Dibujo por líneas con las conexiones estándar de MediaPipe.
import { COLORS } from './util.js';

const HAND = [0, 1, 1, 2, 2, 3, 3, 4, 0, 5, 5, 6, 6, 7, 7, 8, 5, 9, 9, 10, 10, 11, 11, 12, 9, 13, 13, 14, 14, 15, 15, 16,
  13, 17, 0, 17, 17, 18, 18, 19, 19, 20];
const POSE = [0, 1, 1, 2, 2, 3, 3, 7, 0, 4, 4, 5, 5, 6, 6, 8, 9, 10, 11, 12, 11, 13, 13, 15, 15, 17, 15, 19, 15, 21, 17, 19,
  12, 14, 14, 16, 16, 18, 16, 20, 16, 22, 18, 20, 11, 23, 12, 24, 23, 24, 23, 25, 24, 26, 25, 27, 26, 28, 27, 29, 28, 30,
  29, 31, 30, 32, 27, 31, 28, 32];
const FACE = [
  [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
    172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109, 10],
  [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466, 263],
  [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246, 33],
  [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185, 61],
  [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191, 78],
];
const MIN_VISIBILITY = 0.5;

/** `box` es el rectángulo de la imagen dentro del lienzo. */
export function drawTrack(ctx, track, box) {
  const px = (x) => box.x + x * box.w;
  const py = (y) => box.y + y * box.h;
  const dot = (x, y) => {
    ctx.beginPath();
    ctx.arc(px(x), py(y), 2.4, 0, Math.PI * 2);
    ctx.fill();
  };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.fillStyle = COLORS.text;
  if (track.face) {
    ctx.strokeStyle = COLORS.warn;
    ctx.lineWidth = 1.5;
    for (const outline of FACE) {
      ctx.beginPath();
      for (const i of outline) ctx.lineTo(px(track.face.pts[i][0]), py(track.face.pts[i][1]));
      ctx.stroke();
    }
  }
  if (track.pose) {
    const seen = (p) => p.vis === null || p.vis >= MIN_VISIBILITY;
    ctx.strokeStyle = COLORS.second;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    for (let i = 0; i < POSE.length; i += 2) {
      const a = track.pose[POSE[i]];
      const b = track.pose[POSE[i + 1]];
      if (!seen(a) || !seen(b)) continue;
      ctx.moveTo(px(a.x), py(a.y));
      ctx.lineTo(px(b.x), py(b.y));
    }
    ctx.stroke();
    for (const p of track.pose) if (seen(p)) dot(p.x, p.y);
  }
  for (const hand of track.hands) {
    ctx.strokeStyle = COLORS.accent;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    for (let i = 0; i < HAND.length; i += 2) {
      const a = hand.pts[HAND[i]];
      const b = hand.pts[HAND[i + 1]];
      ctx.moveTo(px(a[0]), py(a[1]));
      ctx.lineTo(px(b[0]), py(b[1]));
    }
    ctx.stroke();
    for (const p of hand.pts) dot(p[0], p[1]);
  }
}
