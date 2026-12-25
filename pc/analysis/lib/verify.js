// El verificador: contrasta result.json con la evidencia grabada. No opina, comprueba.
import fs from 'node:fs/promises';
import { sampleAt } from './math.js';
import { probe } from './media.js';
import { readJsonl, sha256File, UserError } from './package.js';
import { readCloud } from './phone.js';

const ORIGINS = ['medido', 'estimado', 'no_concluyente'];
// track.jsonl sale de un modelo; path.jsonl y cloud.ply, del cálculo de ARCore: no bastan para "medido".
const MEASURED = /^(video\.mp4|sensors\.jsonl|location\.jsonl|kf_\d+\.jpg)$/;
const TIME_SLACK = 100;
const NEARBY = { 'sensors.jsonl': 500, 'location.jsonl': 5000, 'track.jsonl': 500, 'path.jsonl': 500 };
const VERDICT = /(?<!\p{L})(mient(e|en|es)|minti[óo]|mintiendo|mentiros[oa]s?|dice la verdad)(?!\p{L})/iu;
const SECRET = /(?<!\p{L})(pin|contraseña|clave de acceso|patrón de desbloqueo)(?!\p{L}).*(?<!\p{L})(es|era)(?!\p{L})/iu;
const DENIAL = /\bno (se puede|es posible|permite|indica|demuestra|prueba|hay forma)/i;
const METRIC = /metrics\.([\w.]+)\s*=\s*(-?\d+(?:\.\d+)?)(?:\s*±\s*(\d+(?:\.\d+)?))?/g;

const isNumber = Number.isFinite;
const text = (v) => typeof v === 'string' && v.trim() !== '';
const unit = (v) => isNumber(v) && v >= 0 && v <= 1;

export async function verify(pkg) {
  let result;
  try {
    result = JSON.parse(await fs.readFile(pkg.path('result.json'), 'utf8'));
  } catch (e) {
    throw new UserError(e.code === 'ENOENT' ? 'Todavía no hay result.json' : `result.json no es JSON válido: ${e.message}`, e.code === 'ENOENT' ? 2 : 1);
  }
  let metrics = null;
  try {
    metrics = JSON.parse(await fs.readFile(pkg.path('metrics.json'), 'utf8'));
  } catch {
    throw new UserError('Falta metrics.json o está roto: ejecuta prepare antes de verify');
  }

  const report = { errors: [], notes: [], checked: 0 };
  const check = (ok, where, message) => {
    report.checked++;
    if (!ok) report.errors.push(`${where}: ${message}`);
    return ok;
  };
  const note = (where, message) => report.notes.push(`${where}: ${message}`);

  if (!check(result && typeof result === 'object' && !Array.isArray(result), 'result', 'debe ser un objeto')) return report;
  check(result.schema === 1, 'schema', `es ${result.schema}, se esperaba 1`);
  check(text(result.summary), 'summary', 'falta el texto');
  const lists = {};
  for (const key of ['claims', 'overlays', 'series', 'objects3d']) {
    const value = result[key] ?? (key === 'claims' ? null : []);
    lists[key] = check(Array.isArray(value), key, 'debe ser una lista') ? value : [];
  }

  for (const [name, { sha256 }] of Object.entries(metrics.inputs ?? {})) {
    const now = pkg.has(name) ? await sha256File(pkg.path(name)) : null;
    check(now === sha256, 'metrics.json', `${name} cambió después de prepare: los datos ya no corresponden`);
  }
  const duration = pkg.has('video.mp4') ? (await probe(pkg.path('video.mp4'))).duration_ms : pkg.meta.duration_ms;
  const inside = (t) => isNumber(t) && t >= 0 && t <= duration + TIME_SLACK;
  const range = `fuera de la grabación (0 a ${Math.round(duration)} ms)`;

  const sampleTimes = new Map();
  async function hasDataNear(file, t) {
    if (!(file in NEARBY)) return true;
    if (!sampleTimes.has(file)) {
      const list = [];
      await readJsonl(pkg.path(file), (row) => list.push(pkg.ms(row.t_ns)));
      sampleTimes.set(file, list);
    }
    return sampleTimes.get(file).some((s) => Math.abs(s - t) <= NEARBY[file]);
  }
  /** Decir "no se puede saber si miente" es correcto; afirmarlo, no. */
  const asserts = (value, pattern) => value.split(/[.;\n]/).some((part) => pattern.test(part) && !DENIAL.test(part));
  const forbidden = (value, where) => {
    check(!asserts(value, VERDICT), where, 'contiene un veredicto sobre si alguien miente: el producto no lo permite');
    check(!asserts(value, SECRET), where, 'parece deducir una clave o un PIN: el producto no lo permite');
  };
  if (text(result.summary)) forbidden(result.summary, 'summary');

  const ids = new Set();
  for (const [i, c] of lists.claims.entries()) {
    const at = `claims[${i}]${c?.id ? ` ${c.id}` : ''}`;
    if (!check(c && typeof c === 'object', at, 'debe ser un objeto')) continue;
    check(text(c.id) && !ids.has(c.id), at, 'id vacío o repetido');
    ids.add(c.id);
    check(text(c.text), at, 'falta el texto');
    check(ORIGINS.includes(c.origin), at, `origin "${c.origin}" no válido`);
    check(unit(c.confidence), at, `confidence ${c.confidence} fuera de 0..1`);
    if (text(c.text)) forbidden(c.text, at);
    const evidence = Array.isArray(c.evidence) ? c.evidence : [];
    check(Array.isArray(c.evidence), at, 'evidence debe ser una lista');
    if (c.origin !== 'no_concluyente') check(evidence.length > 0, at, 'afirma algo sin evidencia');

    let measured = false;
    let contrasted = false;
    for (const [k, e] of evidence.entries()) {
      const spot = `${at} evidencia ${k + 1}`;
      const fileOk = check(await evidenceExists(pkg, e?.file), spot, `el archivo "${e?.file}" no existe en el paquete`);
      const timeOk = check(inside(e?.t_ms), spot, `t_ms ${e?.t_ms} ${range}`);
      if (fileOk && timeOk && check(await hasDataNear(e.file, e.t_ms), spot, `${e.file} no tiene datos cerca de ${e.t_ms} ms`)) {
        measured ||= MEASURED.test(e.file);
      }
      for (const [, key, stated, tolerance] of String(e?.note ?? '').matchAll(METRIC)) {
        const real = key.split('.').reduce((o, part) => o?.[part], metrics);
        contrasted = true;
        if (!check(isNumber(real), spot, `metrics.${key} no existe o no es un número`)) continue;
        const margin = tolerance !== undefined ? Number(tolerance) : 0.5 * 10 ** -(stated.split('.')[1]?.length ?? 0) * (Number.isInteger(real) ? 0 : 1);
        check(Math.abs(real - Number(stated)) <= margin + 1e-9, spot, `dice metrics.${key}=${stated}, pero vale ${real}`);
      }
    }
    if (c.origin === 'medido') check(measured, at, 'dice "medido" sin evidencia de sensor o de píxel (video.mp4, sensors.jsonl, location.jsonl o kf_*.jpg)');
    if (c.origin === 'estimado' && c.confidence === 1) note(at, 'una estimación con confianza 1 no deja margen de error');
    if (c.origin === 'no_concluyente' && c.confidence > 0.5) note(at, 'no concluyente con confianza alta');
    if (/\d/.test(c.text ?? '') && !contrasted && c.origin !== 'no_concluyente') note(at, 'tiene cifras sin contrastar; añade "metrics.<ruta>=<valor>" en una nota de evidencia si salen de metrics.json');
  }

  for (const [i, o] of lists.overlays.entries()) {
    const at = `overlays[${i}]`;
    if (!check(['box', 'path', 'text'].includes(o?.type), at, `type "${o?.type}" no válido`)) continue;
    check(inside(o.t0_ms) && inside(o.t1_ms) && o.t0_ms <= o.t1_ms, at, `tiempos ${o.t0_ms} a ${o.t1_ms} desordenados o ${range}`);
    if (text(o.label)) forbidden(o.label, at);
    if (o.type === 'path') {
      const ok = Array.isArray(o.pts) && o.pts.length > 1 && o.pts.every((p) => Array.isArray(p) && p.length === 3 && inside(p[0]) && unit(p[1]) && unit(p[2]));
      if (check(ok, at, 'pts debe tener al menos dos [t_ms, x, y], dentro del video y con x, y en 0..1')) {
        check(o.pts.every((p, k) => !k || p[0] >= o.pts[k - 1][0]), at, 'pts no está en orden de tiempo');
      }
    } else {
      check(unit(o.x) && unit(o.y), at, 'x, y fuera de 0..1');
      if (o.type === 'box') check(o.w > 0 && o.h > 0 && o.x + o.w <= 1.001 && o.y + o.h <= 1.001, at, 'la caja está vacía o se sale de la imagen');
      if (o.type === 'text') check(text(o.label), at, 'falta label');
    }
    if (o.confidence !== undefined) check(unit(o.confidence), at, `confidence ${o.confidence} fuera de 0..1`);
  }

  for (const [i, s] of lists.series.entries()) {
    const at = `series[${i}]${s?.name ? ` "${s.name}"` : ''}`;
    if (!check(s && text(s.name) && text(s.unit) && ORIGINS.includes(s.origin), at, 'faltan name, unit u origin válidos')) continue;
    const ok = Array.isArray(s.pts) && s.pts.length > 0 && s.pts.every((p) => Array.isArray(p) && p.length === 2 && inside(p[0]) && isNumber(p[1]));
    if (!check(ok, at, `pts debe tener pares [t_ms, valor] numéricos y no ${range}`)) continue;
    check(s.pts.every((p, k) => !k || p[0] >= s.pts[k - 1][0]), at, 'pts no está en orden de tiempo');
    const source = (metrics.series ?? []).find((m) => m.name === s.name);
    if (!source) {
      if (check(s.origin !== 'medido', at, 'dice "medido", pero no existe en metrics.json')) note(at, 'no existe en metrics.json: no se pudo contrastar');
      continue;
    }
    check(s.unit === source.unit, at, `unidad ${s.unit}, en metrics.json es ${source.unit}`);
    check(!(s.origin === 'medido' && source.origin !== 'medido'), at, `dice "medido", pero metrics.json la da como "${source.origin}"`);
    const values = source.pts.map((p) => p[1]);
    const [low, high] = values.reduce(([a, b], v) => [Math.min(a, v), Math.max(b, v)], [Infinity, -Infinity]);
    const margin = Math.max(0.02 * (high - low), 1e-3 * Math.max(Math.abs(low), Math.abs(high)), 1e-6);
    const wrong = s.pts.filter(([t, v]) => {
      const real = sampleAt(source.pts, t);
      return real === null || Math.abs(real - v) > margin;
    });
    check(!wrong.length, at, wrong.length ? `${wrong.length} de ${s.pts.length} puntos no coinciden con metrics.json (el primero: ${wrong[0][1]} en ${wrong[0][0]} ms, real ${sampleAt(source.pts, wrong[0][0]) ?? 'sin dato'})` : '');
  }

  let cloud = null;
  for (const [i, o] of lists.objects3d.entries()) {
    const at = `objects3d[${i}]${o?.label ? ` "${o.label}"` : ''}`;
    const vector = (v, n) => Array.isArray(v) && v.length === n && v.every(isNumber);
    if (!check(o && text(o.label) && o.kind === 'box', at, 'faltan label o kind "box"')) continue;
    check(ORIGINS.includes(o.origin) && o.origin !== 'medido', at, 'origin debe ser "estimado" o "no_concluyente": la caja la calcula un modelo');
    const shape = check(vector(o.p, 3) && vector(o.size, 3) && o.size.every((v) => v > 0), at, 'p o size no válidos');
    const turn = check(vector(o.q, 4) && Math.abs(Math.hypot(...o.q) - 1) < 0.01, at, 'q no es un cuaternión unitario [x, y, z, w]');
    if (!pkg.has('cloud.ply')) {
      note(at, 'no hay nube de puntos: posición y tamaño sin contrastar');
    } else if (shape && turn) {
      cloud ??= (await readCloud(pkg.path('cloud.ply'))).points;
      const count = cloud.filter((point) => insideBox(point, o, 0.05)).length;
      check(count >= 5, at, `solo ${count} puntos de la nube caen dentro de la caja`);
    }
  }
  return report;
}

async function evidenceExists(pkg, file) {
  if (typeof file !== 'string') return false;
  if (pkg.files.includes(file)) return true;
  if (!/^analysis\/[\w-]+\.(jpg|png|json|txt)$/.test(file)) return false;
  return fs.access(pkg.path(file)).then(() => true, () => false);
}

/** ¿El punto cae en la caja girada, con `slack` metros de margen? */
export function insideBox(point, { p, size, q }, slack) {
  const [x, y, z, w] = [-q[0], -q[1], -q[2], q[3]]; // rotación inversa
  const v = [0, 1, 2].map((i) => point[i] - p[i]);
  const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  const r = [v[0] + w * t[0] + y * t[2] - z * t[1], v[1] + w * t[1] + z * t[0] - x * t[2], v[2] + w * t[2] + x * t[1] - y * t[0]];
  return r.every((c, i) => Math.abs(c) <= size[i] / 2 + slack);
}
