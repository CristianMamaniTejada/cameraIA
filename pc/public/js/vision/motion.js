// Movimiento del esqueleto en pantalla. La detección llega unas 20 veces por segundo y a destiempo del video: aquí se le
// quita el temblor y cada corrección se reparte en unos milisegundos, para que las líneas se deslicen y no salten.
// Solo afecta al dibujo: gestos, medidas guardadas y track.jsonl usan el resultado original.
import { predict, sameHand, STALE_NS } from './math.js';

const MAX_ROWS = 6;
const CALM_HZ = 1.5; // cuánto se deja pasar con el cuerpo quieto: menos es más firme
const LIVELY = 60; // cuánto se abre el filtro con la velocidad: más es menos retraso
const CORRECT_MS = 55; // en este tiempo se absorben dos tercios de una corrección pequeña
const BIG = 0.1; // una corrección de este tamaño, en 0..1, se absorbe el doble de rápido: así no se retrasa
const FADE_IN_MS = 90;
const FADE_OUT_MS = 160;
const SEE_AGAIN = 0.3; // cuerpo o rostro que aparece más lejos que esto es otro, y no se desliza hasta allá

const between = (a, b, k) => a + (b - a) * k;

/** Filtro de un euro: firme con el cuerpo quieto y casi transparente cuando se mueve rápido. */
function steadyPoints(pts, before, seconds) {
  if (!before || before.length !== pts.length) return pts;
  return pts.map((p, i) => {
    const q = before[i];
    const speed = Math.hypot(p[0] - q[0], p[1] - q[1]) / seconds;
    const k = 1 - Math.exp(-2 * Math.PI * (CALM_HZ + LIVELY * speed) * seconds);
    const out = [between(q[0], p[0], k), between(q[1], p[1], k), p[2]];
    if (p.length > 3) out.push(between(q[3], p[3], 0.4)); // visibilidad: sin parpadeo en el límite
    return out;
  });
}

function steady(track, before) {
  const ns = before ? track.t_ns - before.t_ns : 0;
  if (!(ns > 0) || ns > STALE_NS) return track;
  const s = ns / 1e9;
  return {
    ...track,
    hands: track.hands.map((h) => ({ ...h, pts: steadyPoints(h.pts, sameHand(before.hands, h)?.pts, s) })),
    pose: track.pose && steadyPoints(track.pose, before.pose, s),
    face: track.face && { ...track.face, pts: steadyPoints(track.face.pts, before.face?.pts, s) },
  };
}

/** Las partes de un resultado como lista: `[{ kind, pts }]`. */
const partsOf = (track) => (!track ? [] : [
  ...track.hands.map((h) => ({ kind: 'hand', pts: h.pts })),
  track.pose && { kind: 'pose', pts: track.pose },
  track.face && { kind: 'face', pts: track.face.pts },
].filter(Boolean));

function closest(parts, shape) {
  const same = parts.filter((p) => p.kind === shape.kind);
  if (shape.kind === 'hand') return sameHand(same, shape);
  const [p] = same;
  return p && Math.hypot(p.pts[0][0] - shape.pts[0][0], p.pts[0][1] - shape.pts[0][1]) < SEE_AGAIN ? p : null;
}

export function createMotion() {
  let rows = [];
  let painted = []; // las filas con las que se dibujó la última vez
  let shapes = []; // { kind, pts, off: [[dx, dy]] | null, memo, alpha, gone }
  let paintedAt = 0;

  /** Distancia entre lo dibujado y `part`, ya reducida por los milisegundos que pasaron. */
  function offset({ pts, off }, part, prior, elapsed) {
    let gap = off;
    if (prior) {
      // Se parte de lo que se habría dibujado ahora sin el resultado nuevo; si no hay, de lo último que se vio.
      const before = closest(prior, { kind: part.kind, pts });
      gap = part.pts.map((p, i) => [0, 1].map((k) => (before ? before.pts[i][k] + (off?.[i][k] ?? 0) : pts[i][k]) - p[k]));
    }
    return gap && gap.map(([x, y]) => {
      const left = Math.exp((-elapsed / CORRECT_MS) * (1 + Math.hypot(x, y) / BIG));
      return [x * left, y * left];
    });
  }

  return {
    add(track) {
      if (rows.length && track.t_ns <= rows.at(-1).t_ns) rows = []; // reloj de otro celular
      rows = [...rows, steady(track, rows.at(-1))].slice(-MAX_ROWS);
    },
    clear() { [rows, painted, shapes] = [[], [], []]; },
    /**
     * Partes que se dibujan sobre el cuadro `tNs`: `[{ kind, pts, alpha, gone, memo }]`. `gone` marca lo que ya no se
     * detecta y se está apagando; `memo` es un objeto que acompaña a esa parte mientras se vea.
     */
    at(tNs, now) {
      const elapsed = Math.min(Math.max(now - paintedAt, 0), 100);
      const parts = partsOf(predict(rows, tNs));
      const prior = rows === painted ? null : partsOf(predict(painted, tNs));
      const left = new Set(parts);
      const next = [];
      for (const shape of shapes) {
        const part = closest([...left], shape);
        if (!part) {
          const alpha = shape.alpha - elapsed / FADE_OUT_MS;
          if (alpha > 0) next.push({ ...shape, alpha, gone: true });
          continue;
        }
        left.delete(part);
        const off = offset(shape, part, prior, elapsed);
        next.push({
          kind: part.kind, off, memo: shape.memo, gone: false,
          pts: off ? part.pts.map((p, i) => [p[0] + off[i][0], p[1] + off[i][1], ...p.slice(2)]) : part.pts,
          alpha: Math.min(1, shape.alpha + elapsed / FADE_IN_MS),
        });
      }
      // Algo nuevo se muestra a la segunda detección seguida: las falsas suelen durar una sola.
      const earlier = partsOf(rows.at(-2));
      for (const { kind, pts } of left) {
        if (closest(earlier, { kind, pts })) next.push({ kind, pts, off: null, memo: {}, gone: false, alpha: Math.min(1, elapsed / FADE_IN_MS) });
      }
      shapes = next;
      painted = rows;
      paintedAt = now;
      return shapes;
    },
  };
}
