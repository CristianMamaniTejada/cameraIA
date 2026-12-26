// Geometría pura del módulo de visión: ángulos, predicción corta, gestos y recortes. Sin DOM, para poder probarla.

export const POSE_ANGLES = [[11, 13, 15], [12, 14, 16], [23, 25, 27], [24, 26, 28]]; // codos y rodillas
export const FINGER_ANGLES = [[2, 3, 4], [5, 6, 7], [9, 10, 11], [13, 14, 15], [17, 18, 19]];

/** Ángulo en `b`, en grados, o null si dos puntos coinciden. */
export function angle(a, b, c) {
  const [ux, uy, vx, vy] = [a[0] - b[0], a[1] - b[1], c[0] - b[0], c[1] - b[1]];
  const n = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  return n < 1e-6 ? null : (Math.acos(Math.min(1, Math.max(-1, (ux * vx + uy * vy) / n))) * 180) / Math.PI;
}

// ---------- Predicción para dibujar ----------

export const STALE_NS = 500e6; // un resultado más viejo ya no dice dónde está nadie
const MAX_AHEAD_NS = 120e6;
const MAX_SHIFT = 0.12;
const MIN_SPEED = 0.12; // anchos de imagen por segundo
const SAME_HAND = 0.15;

const middle = (values) => values.sort((a, b) => a - b)[values.length >> 1];

/** Velocidad común de todos los puntos. La mediana no se deja llevar por un punto que salta. */
function drift(from, to) {
  const ns = to.t - from.t;
  if (!(ns > 0) || ns > STALE_NS) return null;
  return [0, 1].map((k) => middle(to.pts.map((p, i) => p[k] - from.pts[i][k])) / (ns / 1e9));
}

/**
 * Traslado que adelanta `last` hasta el cuadro pintado, o null. Solo cuando los dos últimos intervalos van hacia el
 * mismo lado: con un movimiento sostenido el error baja a la mitad y con temblor o dedos sueltos no cambia nada.
 */
function ahead(last, previous, older, ns) {
  if (!previous || !older) return null;
  const now = drift(previous, last);
  const before = drift(older, previous);
  if (!now || !before) return null;
  const [a, b] = [Math.hypot(...now), Math.hypot(...before)];
  if (a < MIN_SPEED || b < MIN_SPEED || (now[0] * before[0] + now[1] * before[1]) / (a * b) < 0.8) return null;
  const time = Math.min(ns, MAX_AHEAD_NS) / 1e9;
  const gain = Math.min(Math.min(1, b / a) * time, MAX_SHIFT / a);
  return [now[0] * gain, now[1] * gain];
}

/** La mano de `hands` que está donde estaba `hand`, o null. */
export function sameHand(hands, hand) {
  let best = null;
  let limit = SAME_HAND;
  for (const h of hands ?? []) {
    const d = Math.hypot(h.pts[0][0] - hand.pts[0][0], h.pts[0][1] - hand.pts[0][1]);
    if (d < limit) [limit, best] = [d, h];
  }
  return best;
}

/** Punto medio entre dos resultados, para ver una grabación con más cuadros que detecciones. `u` va de 0 (`a`) a 1 (`b`). */
export function blend(a, b, u) {
  const base = u < 0.5 ? a : b;
  const mix = (from, to) => (from && to ? from.map((p, i) => p.map((v, k) => v + ((to[i][k] ?? v) - v) * u)) : null);
  return {
    ...base,
    hands: base.hands.map((h) => {
      const other = sameHand((base === a ? b : a).hands, h);
      return other ? { ...h, pts: base === a ? mix(h.pts, other.pts) : mix(other.pts, h.pts) } : h;
    }),
    pose: base.pose && (mix(a.pose, b.pose) ?? base.pose),
    face: base.face && { ...base.face, pts: mix(a.face?.pts, b.face?.pts) ?? base.face.pts },
  };
}

/**
 * Esqueleto para el cuadro `tNs` según `rows`, de la más vieja a la más nueva: el suyo si ya se calculó y, si no, el
 * último adelantado un poco. Null si ya no hay nada reciente.
 */
export function predict(rows, tNs) {
  const last = rows.at(-1);
  if (!last || Math.abs(tNs - last.t_ns) > STALE_NS) return null;
  if (tNs <= last.t_ns) return rows.reduce((a, b) => (Math.abs(b.t_ns - tNs) < Math.abs(a.t_ns - tNs) ? b : a));
  const [previous, older] = [rows.at(-2), rows.at(-3)];
  const shape = (row, pts) => (row && pts ? { t: row.t_ns, pts } : null);
  const moved = (pts, before, earlier) => {
    const by = ahead(shape(last, pts), shape(previous, before), shape(older, earlier), tNs - last.t_ns);
    return by ? pts.map((p) => [p[0] + by[0], p[1] + by[1], ...p.slice(2)]) : pts;
  };
  return {
    ...last,
    hands: last.hands.map((hand) => {
      const before = sameHand(previous?.hands, hand);
      return { ...hand, pts: moved(hand.pts, before?.pts, before && sameHand(older?.hands, before)?.pts) };
    }),
    pose: last.pose && moved(last.pose, previous?.pose, older?.pose),
    face: last.face && { ...last.face, pts: moved(last.face.pts, previous?.face?.pts, older?.face?.pts) },
  };
}

// ---------- Gestos ----------

const FINGERS = [[6, 8], [10, 12], [14, 16], [18, 20]]; // articulación y punta
const PINCH_ENTER = 0.25;
const PINCH_LEAVE = 0.4;

function classify(pts, aspect, current) {
  // z viene en la misma escala que x, según MediaPipe.
  const d = (a, b) => Math.hypot(
    (pts[a][0] - pts[b][0]) * aspect, pts[a][1] - pts[b][1], (pts[a][2] - pts[b][2]) * aspect,
  );
  const palm = d(0, 9);
  if (palm < 1e-4) return 'none';
  if (FINGERS.every(([joint, tip]) => d(tip, 0) < d(joint, 0))) return 'fist';
  // Cuesta más entrar que quedarse: así no parpadea en el límite.
  const limit = current === 'pinch' ? PINCH_LEAVE : PINCH_ENTER;
  if (d(4, 8) / palm < limit && d(8, 0) > d(5, 0)) return 'pinch';
  const extended = FINGERS.every(([joint, tip]) => d(tip, 0) > d(joint, 0) * 1.12);
  return extended && d(4, 17) > d(2, 17) * 1.05 ? 'open_hand' : 'none';
}

/**
 * Reconoce gestos por la geometría de la mano, comparada con su propia palma. Un cambio solo vale si se repite
 * `framesToChange` detecciones. El pellizco lleva `dy`: cuánto bajó la mano desde que empezó, en altos de imagen.
 */
export function createGestureClassifier(framesToChange = 3) {
  let current = 'none';
  let candidate = 'none';
  let streak = 0;
  let from = null;

  return {
    /** `aspect` = ancho / alto de la imagen. */
    update(hands, aspect) {
      const whole = hands.filter((h) => h.pts.length === 21);
      const seen = [...whole].sort((a, b) => b.score - a.score)
        .map((h) => classify(h.pts, aspect, current)).find((g) => g !== 'none') ?? 'none';
      if (seen === current) {
        candidate = current;
        streak = 0;
      } else {
        streak = seen === candidate ? streak + 1 : 1;
        candidate = seen;
        if (streak >= framesToChange) {
          current = seen;
          streak = 0;
        }
      }
      if (current !== 'pinch') {
        from = null;
        return current;
      }
      const gap = ({ pts }) => Math.hypot(pts[4][0] - pts[8][0], pts[4][1] - pts[8][1]);
      const [hand] = whole.sort((a, b) => gap(a) - gap(b));
      if (!hand) return { gesture: 'pinch', dy: 0 };
      const y = (hand.pts[4][1] + hand.pts[8][1]) / 2;
      from ??= y;
      return { gesture: 'pinch', dy: y - from };
    },
    reset() {
      [current, candidate, streak, from] = ['none', 'none', 0, null];
    },
  };
}

// ---------- Cajas y trayectorias ----------

/** Zona del inspector alrededor de un punto, en 0..1: 42 % del ancho y proporción 5:3, sin salirse de la imagen. */
export function inspectorArea(x, y, imageW, imageH) {
  const w = 0.42;
  const h = Math.min(1, (w * imageW * 0.6) / imageH);
  const inside = (v, size) => Math.min(Math.max(v - size / 2, 0), 1 - size);
  return { x: inside(x, w), y: inside(y, h), w, h };
}

export const boxFrom = (a, b) => ({
  x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y),
});

/** Velocidad en px/s sobre los últimos 200 ms de una trayectoria `{t,x,y}`, o null si aún no hay bastante. */
export function trailSpeed(trail, width, height) {
  const last = trail.at(-1);
  const first = trail.find((p) => last.t - p.t <= 200e6);
  if (!last || first === last) return null;
  return Math.hypot((last.x - first.x) * width, (last.y - first.y) * height) / ((last.t - first.t) / 1e9);
}
