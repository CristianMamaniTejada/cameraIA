// Sensores del teléfono, recorrido de ARCore y nube de puntos.
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { limit, median, peaks, quantile, round } from './math.js';
import { readJsonl } from './package.js';

export async function analyzeSensors(pkg) {
  const seen = new Map();
  const accel = [];
  const gyro = [];
  const baro = [];
  const { lines, bad } = await readJsonl(pkg.path('sensors.jsonl'), ({ t_ns, type, v }) => {
    if (!Array.isArray(v) || !v.every(Number.isFinite)) return;
    const t = pkg.ms(t_ns);
    const s = seen.get(type) ?? { count: 0, first: t, last: t };
    s.count++;
    s.first = Math.min(s.first, t);
    s.last = Math.max(s.last, t);
    seen.set(type, s);
    if (type === 'accel' && v.length >= 3) accel.push({ t, v: Math.hypot(v[0], v[1], v[2]) });
    else if (type === 'gyro' && v.length >= 3) gyro.push({ t, v: (Math.hypot(v[0], v[1], v[2]) * 180) / Math.PI });
    else if (type === 'baro') baro.push(v[0]);
  });
  const rest = median(accel.map((p) => p.v));
  const jolts = peaks(accel.map((p) => ({ t: p.t, v: Math.abs(p.v - rest) })), 3, 150);
  const strongest = (centre) => (group) => group.reduce((a, b) => (Math.abs(b[1] - centre) > Math.abs(a[1] - centre) ? b : a));
  const series = [];
  if (accel.length) series.push({ name: 'Aceleración del teléfono', unit: 'm/s²', origin: 'medido', pts: limit(accel.map((p) => [Math.round(p.t), round(p.v, 2)]), 3000, strongest(rest)) });
  if (gyro.length) series.push({ name: 'Giro del teléfono', unit: '°/s', origin: 'medido', pts: limit(gyro.map((p) => [Math.round(p.t), round(p.v, 1)]), 3000, strongest(0)) });
  return {
    metrics: {
      lines, bad_lines: bad,
      rates_hz: Object.fromEntries([...seen].map(([k, s]) => [k, s.last > s.first ? round(((s.count - 1) * 1000) / (s.last - s.first), 1) : null])),
      accel_median_m_s2: round(rest, 2),
      jolt_count: jolts.length,
      jolts: jolts.map((p) => ({ t_ms: Math.round(p.t), change_m_s2: round(p.v, 2) })),
      gyro_median_deg_s: round(median(gyro.map((p) => p.v)), 2),
      gyro_max_deg_s: gyro.length ? round(gyro.reduce((m, p) => Math.max(m, p.v), 0), 1) : null,
      pressure_range_hpa: baro.length ? round(baro.reduce((a, b) => Math.max(a, b)) - baro.reduce((a, b) => Math.min(a, b)), 2) : null,
    },
    series,
  };
}

/** Distancia por GPS sin copiar coordenadas a metrics.json. */
export async function analyzeLocation(pkg) {
  let previous = null;
  let distance = 0;
  let samples = 0;
  const accuracy = [];
  await readJsonl(pkg.path('location.jsonl'), ({ lat, lon, acc_m }) => {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    samples++;
    if (Number.isFinite(acc_m)) accuracy.push(acc_m);
    if (previous) {
      const rad = Math.PI / 180;
      const h = Math.sin(((lat - previous.lat) * rad) / 2) ** 2
        + Math.cos(lat * rad) * Math.cos(previous.lat * rad) * Math.sin(((lon - previous.lon) * rad) / 2) ** 2;
      const step = 2 * 6_371_000 * Math.asin(Math.sqrt(h));
      // Un paso menor que el error del GPS no es movimiento comprobado.
      if (step < (acc_m ?? 0)) return;
      distance += step;
    }
    previous = { lat, lon };
  });
  return { samples, accuracy_median_m: round(median(accuracy), 1), distance_m: round(distance, 1) };
}

export async function analyzePath(pkg) {
  let previous = null;
  let length = 0;
  let total = 0;
  let tracking = 0;
  const box = [[Infinity, -Infinity], [Infinity, -Infinity], [Infinity, -Infinity]];
  const travelled = [];
  await readJsonl(pkg.path('path.jsonl'), ({ t_ns, p, state }) => {
    total++;
    if (state !== 'tracking' || !Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) {
      previous = null;
      return;
    }
    tracking++;
    p.forEach((v, i) => { box[i] = [Math.min(box[i][0], v), Math.max(box[i][1], v)]; });
    if (previous) length += Math.hypot(...p.map((v, i) => v - previous[i]));
    previous = p;
    travelled.push([Math.round(pkg.ms(t_ns)), round(length, 3)]);
  });
  return {
    metrics: {
      samples: total, tracking_fraction: total ? round(tracking / total, 3) : null,
      length_m: round(length, 2), size_m: tracking ? box.map(([a, b]) => round(b - a, 2)) : null,
    },
    series: travelled.length ? [{ name: 'Distancia recorrida', unit: 'm', origin: 'estimado', pts: limit(travelled) }] : [],
  };
}

/** Puntos [x, y, z, confianza] de un PLY ASCII con las columnas del contrato. */
export async function readCloud(file, max = 200_000) {
  const points = [];
  let body = false;
  let count = 0;
  for await (const line of createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity })) {
    if (!body) {
      if (line.trim() === 'end_header') body = true;
      continue;
    }
    const v = line.trim().split(/\s+/).map(Number);
    if (v.length < 3 || !v.every(Number.isFinite)) continue;
    // Muestra uniforme si la nube es enorme.
    if (points.length < max) points.push(v);
    else {
      const slot = Math.floor(Math.random() * (count + 1));
      if (slot < max) points[slot] = v;
    }
    count++;
  }
  return { points, count };
}

export async function analyzeCloud(pkg) {
  const { points, count } = await readCloud(pkg.path('cloud.ply'));
  const axis = (i) => points.map((p) => p[i]);
  const range = (i) => [round(quantile(axis(i), 0.02), 2), round(quantile(axis(i), 0.98), 2)];
  return {
    points: count,
    confidence_median: round(median(axis(3).filter(Number.isFinite)), 2),
    bounds_m: count ? { x: range(0), y: range(1), z: range(2) } : null,
    note: 'Límites con el 96 % central de los puntos, en metros.',
  };
}
