// Trazos a mano alzada para la Pizarra: del pellizco a una lista de puntos, y de esa lista a un contorno relleno. Sin DOM.
//
// Contorno y presión según la velocidad: adaptados de perfect-freehand (https://github.com/steveruizok/perfect-freehand),
// Copyright (c) 2021 Stephen Ruiz Ltd, licencia MIT.
// Dedo estirado o doblado por su ángulo: adaptado de fingerpose (https://github.com/andypotato/fingerpose),
// Copyright (c) 2020 Andreas Schallwig, licencia MIT.
//
// Texto de la licencia MIT, común a los dos:
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation
// files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy,
// modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
// Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice
// shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY
// OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR
// PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR
// THE USE OR OTHER DEALINGS IN THE SOFTWARE.

// ---------- Del trazo a su contorno ----------

export const UNIT = 1000; // alto de la imagen en las unidades del contorno: así vale para cualquier tamaño en pantalla
const THINNING = 0.5; // cuánto adelgaza el trazo rápido
const CAP_STEPS = 8; // las curvas entre puntos redondean lo que falta
const TREMOR = 5; // en unidades: lo más que se corrige un punto; así no se borran los garabatos rápidos
const SAME_POINT = 0.5; // en unidades: más cerca que esto no hay dirección fiable

const between = (a, b, k) => a + (b - a) * k;
const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const usable = (p) => Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** Quita puntos sin valor y los que están a menos de `least` del anterior. El último se conserva siempre. */
function spaced(points, least) {
  const out = [];
  const valid = points.filter(usable);
  for (const p of valid) if (!out.length || gap(out.at(-1), p) >= least) out.push(p);
  if (out.length > 1) out[out.length - 1] = valid.at(-1);
  return out;
}

/**
 * Alisa el temblor que dejó el filtro. Cada pasada acerca los puntos a sus vecinos y luego los aleja casi lo mismo
 * (suavizado de Taubin): quita el temblor sin encoger las curvas.
 */
function settle(points) {
  let now = points;
  for (const pull of [0.5, -0.53, 0.5, -0.53]) {
    now = now.map((p, i) => {
      if (!i || i === now.length - 1) return p;
      return [0, 1].map((k) => p[k] + pull * ((now[i - 1][k] + now[i + 1][k]) / 2 - p[k]));
    });
  }
  return points.map((p, i) => {
    const far = gap(now[i], p);
    const k = far > TREMOR ? TREMOR / far : 1;
    return [between(p[0], now[i][0], k), between(p[1], now[i][1], k), p[2]];
  });
}

/**
 * Curva que pasa por todos los puntos, con otros intermedios cada `step`. Es un Catmull-Rom centrípeto: con quince
 * muestras por segundo, unir puntos con rectas se vería como un polígono, y esta variante no hace lazos en las curvas cerradas.
 */
export function smoothLine(points, step) {
  if (points.length < 2) return points;
  const mirror = (a, b) => a.map((v, k) => 2 * v - b[k]);
  const line = [points[0]];
  for (let i = 1; i < points.length; i += 1) {
    const [b, c] = [points[i - 1], points[i]];
    const a = points[i - 2] ?? mirror(b, c);
    const d = points[i + 1] ?? mirror(c, b);
    const [ab, bc, cd] = [[a, b], [b, c], [c, d]].map(([p, q]) => Math.sqrt(gap(p, q)));
    const slopes = [0, 1].map((k) => [
      c[k] - b[k] + bc * ((b[k] - a[k]) / ab - (c[k] - a[k]) / (ab + bc)),
      c[k] - b[k] + bc * ((d[k] - c[k]) / cd - (d[k] - b[k]) / (bc + cd)),
    ]);
    const parts = Math.max(1, Math.ceil(gap(b, c) / step));
    for (let n = 1; n < parts; n += 1) {
      const u = n / parts;
      const [u2, u3] = [u * u, u * u * u];
      const at = (k) => (2 * u3 - 3 * u2 + 1) * b[k] + (u3 - 2 * u2 + u) * slopes[k][0]
        + (3 * u2 - 2 * u3) * c[k] + (u3 - u2) * slopes[k][1];
      line.push([at(0), at(1), between(b[2], c[2], u)]);
    }
    line.push(c);
  }
  return line;
}

/** Puntos de un arco alrededor de `c` que empieza en el ángulo `from`, sin sus extremos. */
const arc = (c, r, from, turn, steps) => Array.from({ length: steps - 1 }, (_, i) => {
  const a = from + (turn * (i + 1)) / steps;
  return [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)];
});

/** Contorno cerrado de un tramo sin vueltas bruscas, con las dos puntas redondas. */
function ribbon(line, radius) {
  if (line.length < 2) {
    const [c, r] = [line[0], radius(line[0])];
    return [[c[0] + r, c[1]], ...arc(c, r, 0, 2 * Math.PI, CAP_STEPS * 2)];
  }
  const [left, right] = [[], []];
  let first = 0;
  let last = 0;
  line.forEach((p, i) => {
    const [from, to] = [line[Math.max(0, i - 1)], line[Math.min(line.length - 1, i + 1)]];
    const heading = Math.atan2(to[1] - from[1], to[0] - from[0]);
    if (i === 0) first = heading;
    last = heading;
    const r = radius(p);
    const [nx, ny] = [-Math.sin(heading) * r, Math.cos(heading) * r];
    left.push([p[0] - nx, p[1] - ny]);
    right.push([p[0] + nx, p[1] + ny]);
  });
  return [
    ...left, ...arc(line.at(-1), radius(line.at(-1)), last - Math.PI / 2, Math.PI, CAP_STEPS),
    ...right.reverse(), ...arc(line[0], radius(line[0]), first + Math.PI / 2, Math.PI, CAP_STEPS),
  ];
}

/**
 * Contornos `[[x, y]…]` de un trazo de puntos `[x, y, presión]` en 0..1. `size` va en altos de imagen y `aspect` es
 * ancho / alto. Salen en unidades donde la imagen mide `aspect * UNIT` por `UNIT`. Suele haber uno solo: donde el trazo
 * vuelve sobre sí mismo se parte en dos con puntas redondas, porque un contorno único dejaría huecos en esa esquina.
 */
export function strokeOutline(points, { size, aspect = 1 }) {
  const wide = size * UNIT;
  const placed = spaced(points.map(([x, y, p]) => [x * aspect * UNIT, y * UNIT, Number.isFinite(p) ? p : 0.5]), SAME_POINT);
  if (!placed.length || !(wide > 0)) return [];
  const radius = (p) => wide * (0.5 - THINNING * (0.5 - Math.min(Math.max(p[2], 0), 1)));
  const step = Math.max(wide * 0.6, 5);
  const line = spaced(smoothLine(spaced(settle(placed), SAME_POINT), step), step * 0.7); // tramos parejos: los muy cortos exageran cada giro
  const pieces = [[line[0]]];
  for (let i = 1; i < line.length; i += 1) {
    pieces.at(-1).push(line[i]);
    const next = line[i + 1];
    if (!next) break;
    const [ux, uy, vx, vy] = [line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1], next[0] - line[i][0], next[1] - line[i][1]];
    const turn = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
    // Si la curva es más cerrada que el propio grosor, el borde interior se cruzaría consigo mismo.
    if (turn * radius(line[i]) > Math.min(Math.hypot(ux, uy), Math.hypot(vx, vy))) pieces.push([line[i]]);
  }
  return pieces.map((piece) => ribbon(piece, radius));
}

/** Añade los contornos a `path` (Path2D o contexto) con curvas entre los puntos medios: sin esquinas. */
export function traceOutline(path, outlines) {
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  for (const o of outlines) {
    path.moveTo(...mid(o.at(-1), o[0]));
    o.forEach((p, i) => path.quadraticCurveTo(p[0], p[1], ...mid(p, o[(i + 1) % o.length])));
    path.closePath();
  }
}

// ---------- Gestos del lápiz ----------

const PINCH_ENTER = 0.25; // distancia entre las yemas, en palmas
const PINCH_LEAVE = 0.4; // cuesta más soltar que empezar: así no parpadea en el límite
const OPEN_ENTER = 145; // grados en la articulación: un dedo recto se acerca a 180
const OPEN_LEAVE = 125;
const FINGERS = [[0, 6, 8], [0, 10, 12], [0, 14, 16], [0, 18, 20]]; // muñeca, articulación media y punta

/** Ángulo en `b` con profundidad, en grados. */
function bend(a, b, c) {
  const [u, v] = [a, c].map((p) => p.map((value, k) => value - b[k]));
  const n = Math.hypot(...u) * Math.hypot(...v);
  return n < 1e-9 ? 0 : (Math.acos(Math.min(1, Math.max(-1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / n))) * 180) / Math.PI;
}

/** Lo que interesa de una mano: separación de las yemas en palmas, y si está abierta. */
function readHand(pts, aspect, wasOpen) {
  const p = pts.map(([x, y, z]) => [x * aspect, y, (z || 0) * aspect]); // z viene en la escala de x, según MediaPipe
  const d = (a, b) => Math.hypot(p[a][0] - p[b][0], p[a][1] - p[b][1], p[a][2] - p[b][2]);
  const palm = Math.max(d(0, 9), d(5, 17) * 1.3); // la palma vista de canto parece más corta: vale la medida mayor
  if (!(palm > 1e-4)) return null;
  const limit = wasOpen ? OPEN_LEAVE : OPEN_ENTER;
  return {
    pinch: d(4, 8) / palm,
    fist: d(8, 0) < d(5, 0), // en un puño el pulgar también toca el índice
    open: FINGERS.every(([a, b, c]) => bend(p[a], p[b], p[c]) > limit) && d(4, 17) > d(2, 17) * 1.05 && d(4, 8) / palm > PINCH_LEAVE,
  };
}

// ---------- El lápiz ----------

export const LOST_NS = 220e6; // sin ver la mano menos que esto, el trazo sigue; más, se corta
export const ERASE_NS = 1000e6; // mano abierta sostenida para borrar
const STILL = 0.08; // la mano que solo pasa abierta de un trazo a otro no cuenta como sostenida
const FIRM_NS = 200e6;
const CALM_HZ = 1.2; // con la mano quieta se filtra más el temblor
const LIVELY = 30; // y con la velocidad se filtra menos, para no retrasarse
const NEAR = 0.0025; // más cerca que esto es temblor, no dibujo
const FAST = 2.5; // lados cortos de imagen por segundo con los que el trazo queda más fino
const PRESSURE_S = 0.15;
const MOST_POINTS = 300; // unos 20 s sin soltar: el trazo se cierra y sigue en otro, para que recalcularlo no cueste cada vez más

/** Lo que puede moverse una mano en `ns`, en 0..1. Más lejos es otra mano o un error, y no se une con una raya. */
const reach = (ns) => Math.min(0.12 + ns / 1e9, 0.3);

/**
 * Estado del lápiz de cada mano. `update(track)` devuelve:
 * - `live`: trazos que se están haciendo, `{ points: [[x, y, presión]], aspect }`. Es el mismo objeto hasta que termina.
 * - `done`: los que terminaron ahora.
 * - `erase`: null, o `{ progress: 0..1, at: [x, y] }` con el centro de la mano abierta.
 * - `wipe`: true una sola vez, al completar el borrado.
 */
export function createPen() {
  let hands = [];
  let clock = -Infinity;

  /** Filtro de un euro y presión según la velocidad. */
  function extend(hand, { at, t }) {
    const { stroke } = hand;
    stroke.samples += 1;
    const last = stroke.points.at(-1);
    if (!last) {
      stroke.points.push([...at, 0.5]);
      stroke.times.push(t);
      [hand.tip, hand.tipAt] = [at, t];
      return;
    }
    const s = (t - hand.tipAt) / 1e9;
    if (!(s > 0)) return;
    const k = 1 - Math.exp(-2 * Math.PI * (CALM_HZ + LIVELY * (gap(at, hand.tip) / s)) * s);
    hand.tip = [between(hand.tip[0], at[0], k), between(hand.tip[1], at[1], k)];
    hand.tipAt = t;
    if (gap(hand.tip, last) < NEAR) return;
    const { aspect } = stroke;
    const since = (t - stroke.times.at(-1)) / 1e9;
    const speed = Math.hypot((hand.tip[0] - last[0]) * aspect, hand.tip[1] - last[1]) / Math.min(aspect, 1) / since;
    const pressure = between(last[2], 1 - Math.min(1, speed / FAST), 1 - Math.exp(-since / PRESSURE_S));
    stroke.points.push([...hand.tip, pressure]);
    stroke.times.push(t);
  }

  function lift(hand, done) {
    const { stroke } = hand;
    [hand.stroke, hand.parted] = [null, []];
    if (!stroke || stroke.samples < 2) return; // un pellizco visto una sola vez suele ser falso
    // Al soltar, los dedos ya se separan y dejarían un gancho al final.
    const end = stroke.times.at(-1);
    while (stroke.points.length > 1 && stroke.times.at(-1) > hand.firmAt && stroke.times.at(-1) > end - FIRM_NS) {
      stroke.points.pop();
      stroke.times.pop();
    }
    done.push(stroke);
  }

  function follow(hand, pts, t, aspect, done) {
    const seen = readHand(pts, aspect, hand.openAt !== null);
    [hand.wrist, hand.seenAt] = [pts[0], t];
    if (!seen) return;
    const at = [(pts[4][0] + pts[8][0]) / 2, (pts[4][1] + pts[8][1]) / 2]; // donde se tocan las yemas: al soltar se mueve menos que el índice
    const sample = { at, t };
    if (hand.stroke) {
      const from = hand.parted.at(-1) ?? { at: hand.tip, t: hand.tipAt };
      if (gap(from.at, at) > reach(t - from.t)) lift(hand, done);
      else if (seen.pinch < PINCH_LEAVE) {
        // Una sola detección con los dedos separados fue un error: se recupera lo que faltaba.
        for (const late of [...hand.parted, sample]) extend(hand, late);
        hand.parted = [];
        const { stroke } = hand;
        if (stroke.points.length >= MOST_POINTS) {
          done.push(stroke);
          hand.stroke = { points: stroke.points.slice(-1), times: stroke.times.slice(-1), samples: 2, aspect };
        }
      } else {
        hand.parted.push(sample);
        if (hand.parted.length > 1) lift(hand, done);
      }
    }
    if (!hand.stroke && seen.pinch < PINCH_ENTER && !seen.fist) {
      hand.stroke = { points: [], times: [], samples: 0, aspect };
      extend(hand, sample);
    }
    if (seen.pinch < PINCH_ENTER) hand.firmAt = t;

    const center = [(pts[0][0] + pts[9][0]) / 2, (pts[0][1] + pts[9][1]) / 2];
    if (!seen.open) [hand.openAt, hand.spent] = [null, false];
    else if (hand.openAt === null || gap(center, hand.from) > STILL) [hand.openAt, hand.from] = [t, center];
    hand.center = center;
  }

  return {
    update(track) {
      const { t_ns: t } = track;
      const done = [];
      if (t <= clock) { // reloj de otro celular: nada de lo anterior continúa
        for (const hand of hands) lift(hand, done);
        hands = [];
      }
      clock = t;
      const aspect = track.width > 0 && track.height > 0 ? track.width / track.height : 1;
      const shown = track.hands.filter((h) => h.pts.length === 21 && h.pts.every(usable)).map((h) => h.pts);
      hands = hands.filter((hand) => {
        if (t - hand.seenAt <= LOST_NS) return true;
        lift(hand, done);
        return false;
      });
      // Primero la pareja más cercana, y cada mano una sola vez: con dos lápices a la vez no se cruzan los trazos.
      const pairs = hands.flatMap((hand) => shown.map((pts) => ({ hand, pts, far: gap(hand.wrist, pts[0]) })))
        .filter(({ hand, far }) => far <= reach(t - hand.seenAt)).sort((a, b) => a.far - b.far);
      const [taken, matched] = [new Set(), new Set()];
      for (const { hand, pts } of pairs) {
        if (matched.has(hand) || taken.has(pts)) continue;
        matched.add(hand);
        taken.add(pts);
        follow(hand, pts, t, aspect, done);
      }
      for (const pts of shown) {
        if (taken.has(pts)) continue;
        const hand = { wrist: pts[0], seenAt: t, tip: null, tipAt: 0, stroke: null, parted: [], firmAt: 0, openAt: null, from: null, center: null, spent: false };
        hands.push(hand);
        follow(hand, pts, t, aspect, done);
      }

      const live = hands.map((hand) => hand.stroke).filter((stroke) => stroke?.samples > 1);
      let erase = null;
      let wipe = false;
      // Mientras una mano dibuja, la otra puede descansar abierta sin borrar nada.
      if (hands.some((hand) => hand.stroke)) for (const hand of hands) if (hand.openAt !== null) hand.openAt = t;
      for (const hand of hands) {
        if (hand.openAt === null || hand.spent) continue;
        const progress = Math.min(1, Math.max(0, hand.seenAt - hand.openAt) / ERASE_NS);
        if (progress === 1) [wipe, hand.spent] = [true, true]; // hay que cerrar la mano antes de borrar otra vez
        else if (!erase || progress > erase.progress) erase = { progress, at: hand.center };
      }
      return { live, done, erase: wipe ? null : erase, wipe };
    },
    /** Olvida lo que se está haciendo, sin terminarlo. */
    reset() { [hands, clock] = [[], -Infinity]; },
  };
}
