// Lee result.json, track.jsonl, path.jsonl y cloud.ply sin confiar en su forma. Sin DOM: se puede probar con Node.
const ORIGINS = new Set(['medido', 'estimado', 'no_concluyente']);
export const ORIGIN_LABEL = { medido: 'medido', estimado: 'estimado', no_concluyente: 'no concluyente' };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nums = (v, n) => (Array.isArray(v) && v.length >= n && v.slice(0, n).every((x) => num(x) !== null) ? v.slice(0, n) : null);
/** Un origen ausente o desconocido no se puede dar por bueno. */
const origin = (v) => (ORIGINS.has(v) ? v : 'no_concluyente');
const confidence = (v) => (num(v) === null ? null : Math.min(1, Math.max(0, v)));

export function parseResult(raw) {
  if (!object(raw)) throw new Error('result.json no contiene un objeto');
  let dropped = 0;
  const keep = (items, max, convert) => {
    const out = [];
    for (const item of list(items, max)) {
      const value = object(item) ? convert(item) : null;
      if (value) out.push(value);
      else dropped++;
    }
    return out;
  };
  const claims = keep(raw.claims, 500, (c) => (text(c.text, 1) ? {
    id: text(c.id, 40),
    text: text(c.text, 4000),
    origin: origin(c.origin),
    confidence: confidence(c.confidence),
    evidence: keep(c.evidence, 100, (e) => ({ t_ms: num(e.t_ms), file: text(e.file, 80), note: text(e.note, 1000) })),
  } : null));
  const overlays = keep(raw.overlays, 5000, (o) => {
    const t0 = num(o.t0_ms);
    const t1 = num(o.t1_ms);
    if (t0 === null || t1 === null || t1 < t0) return null;
    const base = { type: o.type, t0, t1, label: text(o.label, 200), confidence: confidence(o.confidence) };
    if (o.type === 'path') {
      const pts = list(o.pts, 20000).map((p) => nums(p, 3)).filter(Boolean).sort((a, b) => a[0] - b[0]);
      return pts.length ? { ...base, pts } : null;
    }
    const at = nums([o.x, o.y], 2);
    if (!at) return null;
    if (o.type === 'text') return { ...base, x: at[0], y: at[1] };
    const size = nums([o.w, o.h], 2);
    return o.type === 'box' && size ? { ...base, x: at[0], y: at[1], w: size[0], h: size[1] } : null;
  });
  const series = keep(raw.series, 40, (s) => {
    const pts = list(s.pts, 200000).map((p) => nums(p, 2)).filter(Boolean).sort((a, b) => a[0] - b[0]);
    return pts.length ? { name: text(s.name, 200) || 'Serie sin nombre', unit: text(s.unit, 30), origin: origin(s.origin), pts } : null;
  });
  const objects3d = keep(raw.objects3d, 2000, (o) => {
    const p = nums(o.p, 3);
    const size = nums(o.size, 3);
    if (!p || !size || size.some((v) => v <= 0)) return null;
    return { label: text(o.label, 100), p, size, q: nums(o.q, 4) ?? [0, 0, 0, 1], origin: origin(o.origin) };
  });
  return { summary: text(raw.summary, 20000), claims, overlays, series, objects3d, dropped };
}

/** Lee líneas JSON; se salta las cortadas o inválidas y dice cuántas fueron. */
function lines(source, convert) {
  const rows = [];
  let bad = 0;
  for (const line of source.split('\n')) {
    if (!line.trim()) continue;
    let value = null;
    try {
      value = convert(JSON.parse(line));
    } catch {
      value = null;
    }
    if (value) rows.push(value);
    else bad++;
  }
  rows.sort((a, b) => a.t_ns - b.t_ns);
  return { rows, bad };
}

const points = (v, count, size) => {
  if (!Array.isArray(v) || v.length < count) return null;
  const out = v.map((p) => nums(p, size));
  return out.every(Boolean) ? out : null;
};

/** Un registro de seguimiento, del archivo o en vivo. */
export function parseTrack(raw) {
  if (!object(raw) || num(raw.t_ns) === null) return null;
  const hands = list(raw.hands, 8).filter(object)
    .map((h) => ({ side: text(h.side, 20), score: num(h.score), pts: points(h.pts, 21, 2) }))
    .filter((h) => h.pts);
  const pose = Array.isArray(raw.pose) && raw.pose.length === 33
    ? raw.pose.map((p) => (nums(p, 2) ? { x: p[0], y: p[1], vis: num(p[3]) } : null)) : null;
  const facePts = object(raw.face) ? points(raw.face.pts, 468, 2) : null;
  return {
    t_ns: raw.t_ns,
    hands,
    pose: pose?.every(Boolean) ? pose : null,
    face: facePts ? { pts: facePts, blink_l: num(raw.face.blink_l), blink_r: num(raw.face.blink_r) } : null,
  };
}

export const parseTrackFile = (source) => lines(source, parseTrack);

export const parsePathFile = (source) => lines(source, (r) => {
  const p = object(r) && num(r.t_ns) !== null ? nums(r.p, 3) : null;
  return p ? { t_ns: r.t_ns, p, tracking: r.state !== 'paused' } : null;
});

/** Nube ASCII `x y z [confidence]`. Reparte la muestra si hay más de `max` puntos. */
export function parsePly(source, max = 400000) {
  const end = source.indexOf('end_header');
  if (!source.startsWith('ply') || end < 0) throw new Error('cloud.ply no tiene una cabecera válida');
  const header = source.slice(0, end).split(/\r?\n/).map((l) => l.trim().split(/\s+/));
  if (!header.some((h) => h[0] === 'format' && h[1] === 'ascii')) throw new Error('cloud.ply no está en formato ASCII');
  const total = Number(header.find((h) => h[0] === 'element' && h[1] === 'vertex')?.[2]);
  if (!Number.isInteger(total) || total < 0) throw new Error('cloud.ply no dice cuántos puntos tiene');
  const start = header.findIndex((h) => h[0] === 'element' && h[1] === 'vertex');
  const names = [];
  for (const h of header.slice(start + 1)) {
    if (h[0] === 'element') break;
    if (h[0] === 'property') names.push(h.at(-1));
  }
  const [ix, iy, iz] = ['x', 'y', 'z'].map((n) => names.indexOf(n));
  if (ix < 0 || iy < 0 || iz < 0) throw new Error('cloud.ply no tiene x, y, z');
  const ic = names.indexOf('confidence');
  const step = Math.max(1, Math.ceil(total / max));
  const position = [];
  const conf = [];
  let row = 0;
  let at = source.indexOf('\n', end) + 1;
  while (at > 0 && at < source.length && row < total) {
    let next = source.indexOf('\n', at);
    if (next < 0) next = source.length;
    if (row % step === 0) {
      const v = source.slice(at, next).trim().split(/\s+/).map(Number);
      if ([v[ix], v[iy], v[iz]].every(Number.isFinite)) {
        position.push(v[ix], v[iy], v[iz]);
        conf.push(ic >= 0 && Number.isFinite(v[ic]) ? Math.min(1, Math.max(0, v[ic])) : 1);
      }
    }
    row++;
    at = next + 1;
  }
  return { position: new Float32Array(position), confidence: new Float32Array(conf), total };
}

/** Índice de la última fila con `key(fila) <= t`, o -1. */
export function lastBefore(rows, t, key) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(rows[mid]) <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** Fila más cercana a `t`, o null si está a más de `tolerance`. */
export function nearest(rows, t, key, tolerance) {
  const i = lastBefore(rows, t, key);
  let best = null;
  for (const row of [rows[i], rows[i + 1]]) {
    if (row && Math.abs(key(row) - t) <= tolerance && (!best || Math.abs(key(row) - t) < Math.abs(key(best) - t))) best = row;
  }
  return best;
}
