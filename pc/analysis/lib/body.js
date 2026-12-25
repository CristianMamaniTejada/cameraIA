// Cálculos sobre track.jsonl: ángulos, repeticiones, manos y parpadeos. Los puntos salen de un modelo: todo es "estimado".
import { limit, median, quantile, round, runs, speeds } from './math.js';
import { readJsonl } from './package.js';

const JOINTS = {
  'Codo izquierdo': [11, 13, 15], 'Codo derecho': [12, 14, 16],
  'Hombro izquierdo': [13, 11, 23], 'Hombro derecho': [14, 12, 24],
  'Cadera izquierda': [11, 23, 25], 'Cadera derecha': [12, 24, 26],
  'Rodilla izquierda': [23, 25, 27], 'Rodilla derecha': [24, 26, 28],
};
const FINGERS = { Pulgar: [1, 2, 3], Índice: [5, 6, 7], Medio: [9, 10, 11], Anular: [13, 14, 15], Meñique: [17, 18, 19] };
const PALM = [0, 5, 9, 13, 17];
const PALM_LENGTH_M = 0.095; // muñeca a nudillo medio de una mano adulta; ±15 % entre personas
const MAX_GAP = 200;

/** Ángulo en b, en grados, sobre la imagen (proyección 2D con la proporción real de píxeles). */
export function angle(a, b, c, width, height) {
  const ux = (a[0] - b[0]) * width;
  const uy = (a[1] - b[1]) * height;
  const vx = (c[0] - b[0]) * width;
  const vy = (c[1] - b[1]) * height;
  const n = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  return n > 0 ? (Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / n))) * 180) / Math.PI : null;
}

/** Cuenta ciclos completos con histéresis: alto, bajo, alto (o al revés). Un temblor pequeño no suma. */
export function repetitions(points, minRange = 25) {
  const empty = { count: 0, range: null, times: [] };
  if (points.length < 10) return empty;
  const smooth = points.map((p, i) => ({ t: p.t, v: median(points.slice(Math.max(0, i - 2), i + 3).map((q) => q.v)) }));
  const values = smooth.map((p) => p.v);
  const low = quantile(values, 0.05);
  const high = quantile(values, 0.95);
  const range = high - low;
  if (range < minRange) return { ...empty, range };
  const down = low + 0.35 * range;
  const up = low + 0.65 * range;
  let state = null;
  let first = null;
  let extreme = null;
  const times = [];
  for (const p of smooth) {
    const next = p.v <= down ? 'bajo' : p.v >= up ? 'alto' : state;
    if (next === null) continue;
    if (state === null) first = next;
    else if (next !== state && next === first) times.push({ t_ms: Math.round(p.t), extreme_ms: Math.round(extreme.t), extreme: round(extreme.v, 1) });
    if (next !== state && next !== first) extreme = p;
    if (next !== first && extreme && (first === 'alto' ? p.v < extreme.v : p.v > extreme.v)) extreme = p;
    state = next;
  }
  return { count: times.length, range, times };
}

/** Parpadeo: ambos ojos cerrados entre 40 y 500 ms. Más tiempo se informa aparte como ojos cerrados. */
export function blinks(points) {
  const out = [];
  const closed = [];
  let start = null;
  let last = null;
  for (const p of points) {
    if (last !== null && p.t - last > MAX_GAP) start = null;
    if (start === null && p.v > 0.5) start = p.t;
    else if (start !== null && p.v < 0.3) {
      const event = { t_ms: Math.round(start), duration_ms: Math.round(p.t - start) };
      if (event.duration_ms > 500) closed.push(event);
      else out.push(event);
      start = null;
    }
    last = p.t;
  }
  return { blinks: out, closed };
}

const covered = (points) => points.reduce((s, p, i) => (i && p.t - points[i - 1].t <= MAX_GAP ? s + p.t - points[i - 1].t : s), 0);
const toSeries = (name, unit, points, digits = 1) => ({
  name, unit, origin: 'estimado', pts: limit(points.map((p) => [Math.round(p.t), round(p.v, digits)])),
});

export async function analyzeTrack(pkg, width, height) {
  const joints = Object.fromEntries(Object.keys(JOINTS).map((k) => [k, []]));
  const hands = new Map();
  const eyes = [];
  let first = null;
  let last = null;
  let withPose = 0;
  let withFace = 0;
  const { lines, bad } = await readJsonl(pkg.path('track.jsonl'), (row) => {
    const t = pkg.ms(row.t_ns);
    first ??= t;
    last = t;
    if (Array.isArray(row.pose) && row.pose.length === 33) {
      withPose++;
      for (const [name, idx] of Object.entries(JOINTS)) {
        const [a, b, c] = idx.map((i) => row.pose[i]);
        if (Math.min(a[3] ?? 0, b[3] ?? 0, c[3] ?? 0) < 0.5) continue;
        const v = angle(a, b, c, width, height);
        if (v !== null) joints[name].push({ t, v });
      }
    }
    for (const hand of row.hands ?? []) {
      if (hand.pts?.length !== 21) continue;
      if (!hands.has(hand.side)) hands.set(hand.side, { palm: [], tip: [], scale: [], fingers: Object.fromEntries(Object.keys(FINGERS).map((f) => [f, []])) });
      const h = hands.get(hand.side);
      // Dos manos con la misma etiqueta en un cuadro: no se sabe cuál es cuál, se conserva la primera.
      if (h.palm.at(-1)?.t === t) continue;
      h.palm.push({
        t,
        x: (PALM.reduce((s, i) => s + hand.pts[i][0], 0) / PALM.length) * width,
        y: (PALM.reduce((s, i) => s + hand.pts[i][1], 0) / PALM.length) * height,
      });
      h.tip.push({ t, x: hand.pts[8][0], y: hand.pts[8][1] });
      h.scale.push(Math.hypot((hand.pts[9][0] - hand.pts[0][0]) * width, (hand.pts[9][1] - hand.pts[0][1]) * height));
      for (const [name, [a, b, c]] of Object.entries(FINGERS)) {
        const v = angle(hand.pts[a], hand.pts[b], hand.pts[c], width, height);
        if (v !== null) h.fingers[name].push({ t, v });
      }
    }
    if (row.face && Number.isFinite(row.face.blink_l) && Number.isFinite(row.face.blink_r)) {
      withFace++;
      eyes.push({ t, v: (row.face.blink_l + row.face.blink_r) / 2 });
    }
  });

  const series = [];
  const paths = [];
  const out = {
    frames: lines - bad, bad_lines: bad,
    first_ms: round(first, 0), last_ms: round(last, 0),
    frames_with_pose: withPose, frames_with_face: withFace,
    joints: [], hands: [], face: null,
  };

  for (const [name, points] of Object.entries(joints)) {
    if (points.length < 5) continue;
    const reps = repetitions(points);
    const values = points.map((p) => p.v);
    out.joints.push({
      name, samples: points.length,
      min_deg: round(quantile(values, 0.02), 1), max_deg: round(quantile(values, 0.98), 1),
      repetitions: reps.count, repetition_times: reps.times,
    });
    series.push(toSeries(name, '°', points));
  }

  for (const [side, h] of hands) {
    const label = { left: 'izquierda', right: 'derecha' }[String(side).toLowerCase()] ?? String(side);
    const speed = speeds(h.palm, { maxGap: MAX_GAP });
    // La palma solo mide su largo real cuando está de frente: el percentil alto evita los escorzos.
    const palmPx = quantile(h.scale, 0.9);
    const metres = palmPx > 0 ? PALM_LENGTH_M / palmPx : null;
    const inMetres = metres ? speed.map((s) => ({ t: s.t, v: s.v * metres })) : [];
    const fingers = Object.entries(h.fingers).filter(([, p]) => p.length >= 10).map(([name, points]) => {
      const reps = repetitions(points, 40);
      series.push(toSeries(`${name} mano ${label}`, '°', points));
      return { name, min_deg: round(quantile(points.map((p) => p.v), 0.02), 1), max_deg: round(quantile(points.map((p) => p.v), 0.98), 1), flexions: reps.count };
    });
    out.hands.push({
      side: label, samples: h.palm.length, tracked_ms: Math.round(covered(h.palm)),
      speed_median_px_s: round(median(speed.map((s) => s.v)), 1),
      speed_max_px_s: speed.length ? round(quantile(speed.map((s) => s.v), 0.99), 1) : null,
      speed_max_m_s: inMetres.length ? round(quantile(inMetres.map((s) => s.v), 0.99), 2) : null,
      speed_assumption: `Escala por palma de ${PALM_LENGTH_M} m (±15 %), solo movimiento paralelo a la imagen y a la misma distancia de la cámara`,
      still_segments: runs(speed, (s) => s.v < 0.03 * height, 500, MAX_GAP),
      fingers,
    });
    if (speed.length) series.push(toSeries(`Velocidad mano ${label}`, 'px/s', speed));
    if (inMetres.length) series.push(toSeries(`Velocidad aproximada mano ${label}`, 'm/s', inMetres, 3));
    paths.push({ name: `Palma ${label}`, origin: 'estimado', pts: limit(h.palm.map((p) => [Math.round(p.t), round(p.x / width, 4), round(p.y / height, 4)])) });
    paths.push({ name: `Punta del índice ${label}`, origin: 'estimado', pts: limit(h.tip.map((p) => [Math.round(p.t), round(p.x, 4), round(p.y, 4)])) });
  }

  if (eyes.length >= 5) {
    const { blinks: found, closed } = blinks(eyes);
    const seen = covered(eyes);
    out.face = {
      tracked_ms: Math.round(seen), blink_count: found.length,
      blinks_per_minute: seen >= 10_000 ? round((found.length * 60_000) / seen, 1) : null,
      blinks: found, eyes_closed: closed,
      note: 'Señal observable. No indica emociones, intenciones ni sinceridad.',
    };
    series.push(toSeries('Cierre de ojos', '0-1', eyes, 3));
  }
  return { metrics: out, series, paths };
}
