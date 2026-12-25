export const round = (v, digits = 3) => (v == null || !Number.isFinite(v) ? null : Number(v.toFixed(digits)));
export const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);

export function quantile(values, q) {
  if (!values.length) return null;
  const s = Float64Array.from(values).sort();
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo);
}
export const median = (values) => quantile(values, 0.5);

/** Desviación típica robusta: no la inflan los propios picos que se buscan. */
export const spread = (values) => {
  const m = median(values);
  return m === null ? null : 1.4826 * median(values.map((v) => Math.abs(v - m)));
};

/** Pendiente por mínimos cuadrados, en unidades por segundo. Usa los tiempos reales, así que admite FPS variable. */
export function slope(points, from, to, value) {
  let st = 0;
  let sv = 0;
  const n = to - from + 1;
  for (let i = from; i <= to; i++) {
    st += points[i].t;
    sv += value(points[i]);
  }
  let num = 0;
  let den = 0;
  for (let i = from; i <= to; i++) {
    const dt = points[i].t - st / n;
    num += dt * (value(points[i]) - sv / n);
    den += dt * dt;
  }
  return den > 0 ? (num / den) * 1000 : null;
}

/**
 * Velocidad de una trayectoria [{t (ms), x, y}] ajustando una recta en ±radius muestras.
 * Un hueco mayor que maxGap separa tramos: no se inventa movimiento donde no hubo detección.
 */
export function speeds(points, { radius = 2, maxGap = 200 } = {}) {
  const out = [];
  for (let i = 0; i < points.length; i++) {
    let a = i;
    let b = i;
    while (a > 0 && i - a < radius && points[a].t - points[a - 1].t <= maxGap) a--;
    while (b < points.length - 1 && b - i < radius && points[b + 1].t - points[b].t <= maxGap) b++;
    if (b - a < 2) continue;
    const vx = slope(points, a, b, (p) => p.x);
    const vy = slope(points, a, b, (p) => p.y);
    if (vx !== null) out.push({ t: points[i].t, vx, vy, v: Math.hypot(vx, vy) });
  }
  return out;
}

/** Máximos locales por encima de `min`, separados al menos `gap` ms; gana el más alto. */
export function peaks(points, min, gap) {
  const found = [];
  const order = points.filter((p) => p.v >= min).sort((a, b) => b.v - a.v);
  for (const p of order) if (found.every((f) => Math.abs(f.t - p.t) >= gap)) found.push(p);
  return found.sort((a, b) => a.t - b.t);
}

/** Tramos seguidos donde se cumple `test`, de al menos `minMs`. */
export function runs(points, test, minMs, maxGap = Infinity) {
  const out = [];
  let start = null;
  let last = null;
  const close = () => {
    if (start !== null && last - start >= minMs) out.push({ t0_ms: Math.round(start), t1_ms: Math.round(last) });
    start = null;
  };
  for (const p of points) {
    if (start !== null && p.t - last > maxGap) close();
    if (test(p)) {
      start ??= p.t;
      last = p.t;
    } else close();
  }
  close();
  return out;
}

/** Reduce una serie larga; `pick` elige el punto que representa a cada grupo. */
export function limit(pts, max = 3000, pick = (group) => group[0]) {
  if (pts.length <= max) return pts;
  const size = Math.ceil(pts.length / max);
  const out = [];
  for (let i = 0; i < pts.length; i += size) out.push(pick(pts.slice(i, i + size)));
  return out;
}

/** Valor de la serie [[t, v]] en t; null fuera de ella o dentro de un hueco. */
export function sampleAt(pts, t, maxGap = 1000) {
  if (!pts.length || t < pts[0][0] - 50 || t > pts.at(-1)[0] + 50) return null;
  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid][0] <= t) lo = mid;
    else hi = mid;
  }
  const [t0, v0] = pts[lo];
  const [t1, v1] = pts[hi];
  if (t <= t0 || t1 === t0) return v0;
  if (t >= t1) return v1;
  if (t1 - t0 > maxGap) return null;
  return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
}
