// Seguimiento de varios objetos con número propio y contador de cruces por una línea. Puro y sin DOM, para poder probarlo.
//
// El orden de las asociaciones (primero los puntajes altos, después los bajos, y un objeto nuevo solo tras repetirse) está
// adaptado de `BYTETracker.update`, de ByteTrack: https://github.com/FoundationVision/ByteTrack
//   MIT License. Copyright (c) 2021 Yifu Zhang
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
//   documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
//   rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
//   persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and
//   this permission notice shall be included in all copies or substantial portions of the Software.
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
//   WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
//   COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
//   OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
// De OC-SORT (https://arxiv.org/abs/2203.14360) se toman dos ideas, sin su código, porque parte de él viene de SORT, que es
// GPL: preferir lo que sigue en la misma dirección y buscar también donde se vio por última vez. El filtro es propio.

const KEEP_NS = 2e9; // cuánto se espera a un objeto tapado antes de olvidar su número
const LOW_NS = 1.5e9; // cuánto vive solo con puntajes bajos: así subir la seguridad mínima sí quita objetos
const LOW_GAP_NS = 0.5e9; // un puntaje bajo no revive algo perdido hace más que esto
const STALE_NS = 1e9; // sin resultados nuevos durante este tiempo no se dibuja nada
const TRAIL_NS = 4e9;

const REACH = 0.7; // distancia aceptada entre centros, en tamaños de caja: a 7 por segundo muchas cajas ya no se tocan
const REACH_FIRST = 1.5; // la segunda vez que se ve algo aún no se sabe hacia dónde va
const REACH_LOW = 0.4;
const REACH_GROWS = 0.5; // por segundo sin verlo
const SIMILAR = 0.35; // una caja mucho más chica o más grande, que además no se toca, es otra cosa
const TOUCH = 0.2; // superposición que basta para aceptar, aunque el tamaño cambie
const SAME_WAY = 0.2; // premio por seguir en la misma dirección
const RELABEL = 0.6; // con esta superposición es el mismo objeto aunque el detector le cambie el nombre
const REPEATED = 0.8; // con esta, dos nombres sobre la misma caja cuentan como un objeto

const FADE_S = 2; // la velocidad se apaga poco a poco: nadie camina derecho para siempre
const AHEAD_S = 0.25; // lo más que se adelanta un dibujo
const BEHIND_S = 0.1;
const CALM = 0.3; // tamaños de caja por segundo: lo que va más lento casi no se adelanta, porque suele ser temblor
const CORRECT_NS = 55e6; // en este tiempo se absorben dos tercios de una corrección pequeña
const BIG = 0.1; // una corrección de este tamaño, en 0..1, se absorbe el doble de rápido

const clamp = (v, low, high) => Math.min(Math.max(v, low), high);

function overlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? (w * h) / (a.w * a.h + b.w * b.h - w * h) : 0;
}

/** Vector entre los centros de dos cajas medido en tamaños de caja, para que no dependa de la proporción de la imagen. */
const apart = (a, b) => [
  (2 * b.x + b.w - 2 * a.x - a.w) / (a.w + b.w),
  (2 * b.y + b.h - 2 * a.y - a.h) / (a.h + b.h),
];

/** Cuánto se parecen dos cajas, o 0 si no pueden ser la misma. */
function likeness(a, b, reach) {
  const iou = overlap(a, b);
  const distance = Math.hypot(...apart(a, b));
  const size = (Math.min(a.w, b.w) * Math.min(a.h, b.h)) / (Math.max(a.w, b.w) * Math.max(a.h, b.h));
  if (iou < TOUCH && (distance > reach || size < SIMILAR)) return 0;
  return iou + 0.5 / (1 + distance);
}

/**
 * Reparte filas y columnas para que la suma de `gain` sea la mayor posible (método húngaro). Devuelve parejas `[fila,
 * columna]` y descarta las de valor 0. Elegir de a una la mejor pareja intercambia números cuando dos objetos se cruzan.
 */
function assign(gain) {
  const [rows, cols] = [gain.length, gain[0]?.length ?? 0];
  if (!rows || !cols) return [];
  if (rows > cols) return assign(gain[0].map((_, j) => gain.map((row) => row[j]))).map(([j, i]) => [i, j]);
  const u = new Float64Array(rows + 1);
  const v = new Float64Array(cols + 1);
  const owner = new Int32Array(cols + 1); // fila de cada columna, desde 1; la columna 0 es la que se está colocando
  const from = new Int32Array(cols + 1);
  for (let i = 1; i <= rows; i += 1) {
    const slack = new Float64Array(cols + 1).fill(Infinity);
    const used = new Uint8Array(cols + 1);
    let col = 0;
    owner[0] = i;
    do {
      used[col] = 1;
      const row = owner[col];
      let step = Infinity;
      let next = 0;
      for (let j = 1; j <= cols; j += 1) {
        if (used[j]) continue;
        const cost = -gain[row - 1][j - 1] - u[row] - v[j];
        if (cost < slack[j]) [slack[j], from[j]] = [cost, col];
        if (slack[j] < step) [step, next] = [slack[j], j];
      }
      for (let j = 0; j <= cols; j += 1) {
        if (used[j]) {
          u[owner[j]] += step;
          v[j] -= step;
        } else slack[j] -= step;
      }
      col = next;
    } while (owner[col]);
    while (col) {
      owner[col] = owner[from[col]];
      col = from[col];
    }
  }
  const pairs = [];
  for (let j = 1; j <= cols; j += 1) if (owner[j] && gain[owner[j] - 1][j - 1] > 0) pairs.push([owner[j] - 1, j - 1]);
  return pairs;
}

/** Caja del seguido `s` segundos después de su último resultado. */
function moved(track, s) {
  const time = s > 0 ? FADE_S * (1 - Math.exp(-s / FADE_S)) : s;
  return { x: track.x + track.vx * time, y: track.y + track.vy * time, w: track.w, h: track.h };
}

/** Igual, pero para mirarla: se adelanta poco tiempo, y casi nada si el objeto está quieto. */
function drawn(track, s) {
  const speed = (track.vx / track.w) ** 2 + (track.vy / track.h) ** 2;
  return moved(track, (clamp(s, -BEHIND_S, AHEAD_S) * speed) / (speed + CALM ** 2));
}

/** Caja que se dibuja en el cuadro `tNs`: la predicha más lo que falta por absorber de la última corrección. */
function shownAt(track, tNs) {
  const box = drawn(track, (tNs - track.t) / 1e9);
  const { gap } = track;
  if (!gap) return box;
  const left = Math.exp((-Math.max(tNs - gap.t, 0) / CORRECT_NS) * (1 + Math.hypot(gap.x, gap.y) / BIG));
  return { x: box.x + gap.x * left, y: box.y + gap.y * left, w: box.w + gap.w * left, h: box.h + gap.h * left };
}

/** El nombre es el más votado: el detector duda entre parecidos, como taza y tazón, y no debe parpadear. */
function vote(track, { label, score }) {
  for (const [name, n] of track.votes) track.votes.set(name, n * 0.8);
  track.votes.set(label, (track.votes.get(label) ?? 0) + score);
  if (track.votes.get(label) > track.votes.get(track.label) * 1.2) track.label = label;
}

const start = ({ label, score, x, y, w, h }, tNs) => ({
  id: 0, label, score, x, y, w, h, vx: 0, vy: 0, t: tNs, strongT: tNs, votes: new Map([[label, score]]),
  last: { x, y, w, h }, gap: null, trail: [{ t: tNs, x: x + w / 2, y: y + h / 2 }],
});

/** Une el resultado `seen` al seguido. El temblor se absorbe a medias; un cambio grande se acepta entero. */
function correct(track, seen, tNs, paintedAt) {
  const s = (tNs - track.t) / 1e9;
  const guess = moved(track, s);
  const before = track.id && paintedAt !== null ? shownAt(track, paintedAt) : null;
  const surprise = Math.min(1, Math.hypot(...apart(guess, seen)) / 0.15) ** 2;
  const k = 0.4 + 0.6 * surprise;
  const kSpeed = 0.1 + 0.7 * surprise;
  const next = {};
  for (const key of ['x', 'y', 'w', 'h']) next[key] = guess[key] + (seen[key] - guess[key]) * k;
  const center = (box, at, size) => box[at] + box[size] / 2;
  track.vx += ((center(seen, 'x', 'w') - center(track, 'x', 'w')) / s - track.vx) * kSpeed;
  track.vy += ((center(seen, 'y', 'h') - center(track, 'y', 'h')) / s - track.vy) * kSpeed;
  Object.assign(track, next, { t: tNs, score: seen.score, last: { x: seen.x, y: seen.y, w: seen.w, h: seen.h }, gap: null });
  if (before) {
    const now = shownAt(track, paintedAt);
    track.gap = { t: paintedAt, x: before.x - now.x, y: before.y - now.y, w: before.w - now.w, h: before.h - now.h };
  }
  track.trail = [...track.trail.filter((p) => tNs - p.t <= TRAIL_NS), { t: tNs, x: center(track, 'x', 'w'), y: center(track, 'y', 'h') }];
  vote(track, seen);
}

const usable = (o) => o.w > 0 && o.h > 0 && Number.isFinite(o.x + o.y + o.w + o.h);

/**
 * `update` se llama con cada resultado del detector, también si vino vacío y SIN filtrar por la seguridad mínima: los
 * puntajes bajos sirven para no perder lo que ya se seguía. Algo nuevo recibe número a la segunda detección seguida.
 */
export function createMultiTracker() {
  let tracks = [];
  let lastT = null;
  let paintedAt = null;
  let nextId = 1;

  const view = (track, tNs) => ({
    id: track.id, label: track.label, score: track.score, ...shownAt(track, tNs), trail: track.trail, lost: track.t < lastT,
  });
  const listed = () => tracks.filter((track) => track.id).map((track) => {
    const box = drawn(track, (lastT - track.t) / 1e9); // sin la corrección que se reparte al dibujar
    return { ...view(track, lastT), ...box };
  });

  return {
    /** Seguidos con número, también los tapados (`lost`), con su caja en `tNs`. */
    update(objects, tNs, minScore = 0.45) {
      if (tNs === lastT) return listed();
      if (lastT !== null && tNs < lastT) [tracks, paintedAt] = [[], null]; // reloj de otro celular; los números no se repiten
      lastT = tNs;

      const seconds = (track) => (tNs - track.t) / 1e9;
      const guesses = new Map(tracks.map((track) => [track, moved(track, seconds(track))]));
      const open = new Set(tracks);
      const high = new Set();
      const low = new Set();
      for (const o of objects) if (usable(o)) (o.score >= minScore ? high : low).add(o);
      const matched = [];

      function pair(pool, seen, value) {
        const [some, boxes] = [[...open].filter(pool), [...seen]];
        for (const [i, j] of assign(some.map((track) => boxes.map((o) => value(track, o))))) {
          const [track, o] = [some[i], boxes[j]];
          open.delete(track);
          seen.delete(o);
          if (seen === high) track.strongT = tNs;
          matched.push(track);
          correct(track, o, tNs, paintedAt);
        }
      }
      const near = (reach) => (track, o) => {
        if (track.label !== o.label) return 0;
        const like = likeness(guesses.get(track), o, reach + REACH_GROWS * seconds(track));
        if (!like) return 0;
        const [dx, dy] = apart(track.last, o);
        const [vx, vy] = [track.vx / track.w, track.vy / track.h];
        const [step, speed] = [Math.hypot(dx, dy), Math.hypot(vx, vy)];
        // La dirección solo dice algo si de verdad se mueve; con temblor sería azar.
        const same = step > 0.05 && speed > 0.2 ? (dx * vx + dy * vy) / (step * speed) : 0;
        return Math.max(like + SAME_WAY * same * Math.min(1, step), 0.01);
      };
      const known = (track) => track.id > 0;
      const recent = (track) => known(track) && tNs - track.t <= LOW_GAP_NS && tNs - track.strongT <= LOW_NS;
      const renamed = (track, o) => {
        const iou = overlap(guesses.get(track), o);
        return iou >= RELABEL ? iou : 0;
      };

      pair(known, high, near(REACH));
      pair(recent, low, near(REACH_LOW));
      // Quien frenó o volvió mientras estaba tapado no está donde se predijo, sino cerca de donde se vio.
      pair(known, high, (track, o) => (track.label === o.label ? likeness(track.last, o, REACH_LOW) : 0));
      pair((track) => !known(track), high, near(REACH_FIRST));
      // También con puntaje bajo: si no, algo que oscila justo en la seguridad mínima nunca tendría número.
      pair((track) => !known(track), low, near(REACH_LOW));
      pair(() => true, high, renamed);
      pair(recent, low, renamed);

      for (const o of high) {
        const twin = matched.find((track) => overlap(track.last, o) >= REPEATED);
        if (twin) vote(twin, o);
        else tracks.push(start(o, tNs));
      }
      for (const track of matched) if (!track.id) track.id = nextId++;
      tracks = tracks.filter((track) => {
        if (track.t === tNs) return true;
        if (!track.id || tNs - track.t > KEEP_NS) return false;
        const { x, y, w, h } = guesses.get(track); // si salió de la imagen, quien entre después es otro
        return x + w / 2 > 0 && x + w / 2 < 1 && y + h / 2 > 0 && y + h / 2 < 1;
      });
      return listed();
    },

    /** Lo mismo que devolvió `update`, con las cajas llevadas al cuadro `tNs` que se va a pintar. */
    at(tNs) {
      if (lastT === null || Math.abs(tNs - lastT) > STALE_NS) return [];
      paintedAt = tNs;
      const out = [];
      for (const track of tracks) if (track.id) out.push(view(track, tNs));
      return out;
    },

    clear() { [tracks, lastT, paintedAt, nextId] = [[], null, null, 1]; },
  };
}

const MARGIN = 0.15; // cuánto hay que pasarse de la línea, en tamaños de caja
const MARGIN_MIN = 0.01; // y como mínimo esto, en 0..1: en cajas muy chicas el temblor pesa más

/** Tramo de la recta que cae dentro de la caja, con 0 en `a` y 1 en `b`, o null. */
function span({ a, b }, box) {
  let [from, to] = [-Infinity, Infinity];
  for (const [p, d, low, size] of [[a.x, b.x - a.x, box.x, box.w], [a.y, b.y - a.y, box.y, box.h]]) {
    if (Math.abs(d) < 1e-9) {
      if (p < low - 1e-9 || p > low + size + 1e-9) return null;
      continue;
    }
    const [s, e] = [(low - p) / d, (low + size - p) / d];
    [from, to] = [Math.max(from, Math.min(s, e)), Math.min(to, Math.max(s, e))];
  }
  return from <= to + 1e-9 ? [from, to] : null;
}

/**
 * Cuenta quién cruza la línea `{ a, b }`. Cruza el centro del borde de abajo, donde el objeto se apoya: el centro de la caja
 * pasa antes o después según la altura de cada cosa. Hay que pasarse un margen, y volver cuesta el mismo margen al otro
 * lado: por eso el temblor sobre la línea no suma.
 * `forward` es pasar hacia la derecha de quien camina de `a` a `b`; en píxeles, hacia `(-(b.y - a.y), b.x - a.x)`.
 */
export function createCrossing(line = null) {
  let known = new Map(); // número → último lado seguro y caja con la que se vio allí
  let counts;
  const clear = () => {
    known = new Map();
    counts = { forward: 0, back: 0, labels: new Map() };
  };
  clear();

  return {
    get line() { return line; },
    /** Otra línea empieza de cero. */
    set line(value) {
      line = value;
      clear();
    },
    /** `{ forward, back, labels: Map(etiqueta → { forward, back }) }` */
    get counts() { return counts; },
    clear,
    /** Recibe la lista entera de `createMultiTracker().update()` y devuelve los cruces nuevos `[{ id, label, way }]`. */
    update(tracks) {
      const crossed = [];
      if (!line) return crossed;
      const [dx, dy] = [line.b.x - line.a.x, line.b.y - line.a.y];
      if (Math.hypot(dx, dy) < 1e-3) return crossed;
      const before = known;
      known = new Map();
      for (const { id, label, x, y, w, h, lost } of tracks) {
        const old = before.get(id);
        if (old) known.set(id, old);
        if (lost) continue; // su caja es una suposición: se decide cuando vuelva a verse
        const off = dx * (y + h - line.a.y) - dy * (x + w / 2 - line.a.x); // positivo a la derecha de la línea
        const margin = MARGIN * (Math.abs(dx) * h + Math.abs(dy) * w) + MARGIN_MIN * (Math.abs(dx) + Math.abs(dy));
        if (Math.abs(off) < margin) continue;
        known.set(id, { off, box: { x, y, w, h } });
        if (!old || old.off > 0 === off > 0) continue;
        // La caja en el momento de tocar la recta: si allí no pisa el tramo dibujado, pasó por fuera.
        const u = old.off / (old.off - off);
        const mix = (from, to) => from + (to - from) * u;
        const part = span(line, { x: mix(old.box.x, x), y: mix(old.box.y, y), w: mix(old.box.w, w), h: mix(old.box.h, h) });
        if (!part || part[1] < 0 || part[0] > 1) continue;
        const way = off > 0 ? 'forward' : 'back';
        if (!counts.labels.has(label)) counts.labels.set(label, { forward: 0, back: 0 });
        counts[way] += 1;
        counts.labels.get(label)[way] += 1;
        crossed.push({ id, label, way });
      }
      return crossed;
    },
  };
}
