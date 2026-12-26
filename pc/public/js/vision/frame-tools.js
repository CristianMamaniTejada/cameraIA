// Cálculo de Color, Movimiento, Repeticiones y Medir. Sin DOM: lo usan el worker, el panel y las pruebas.
import { angle } from './math.js';

// ---------- Color ----------

/** Color medio alrededor de un punto 0..1, para que el ruido de un solo píxel no mande. */
export function averageColor(data, width, height, { x, y }, radius = 3) {
  const cx = Math.min(width - 1, Math.floor(x * width));
  const cy = Math.min(height - 1, Math.floor(y * height));
  const sum = [0, 0, 0];
  let n = 0;
  for (let py = Math.max(0, cy - radius); py <= Math.min(height - 1, cy + radius); py += 1) {
    for (let px = Math.max(0, cx - radius); px <= Math.min(width - 1, cx + radius); px += 1) {
      const i = (py * width + px) * 4;
      for (let k = 0; k < 3; k += 1) sum[k] += data[i + k];
      n += 1;
    }
  }
  return sum.map((v) => Math.round(v / n));
}

export const toHex = (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;

/** Matiz en grados; saturación y luz en 0..1. */
export function toHsl([r, g, b]) {
  const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)];
  const d = max - min;
  const l = (max + min) / 510;
  if (d === 0) return { h: 0, s: 0, l };
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: d / 255 / (1 - Math.abs(2 * l - 1)), l };
}

const HUES = [[15, 'rojo'], [42, 'naranja'], [68, 'amarillo'], [160, 'verde'], [195, 'turquesa'], [255, 'azul'], [290, 'morado'], [345, 'rosa'], [361, 'rojo']];

export function colorName(rgb) {
  const { h, s, l } = toHsl(rgb);
  const chroma = Math.max(...rgb) - Math.min(...rgb);
  if (l < 0.09) return 'negro';
  if (l > 0.93) return 'blanco';
  if (s < 0.1 || chroma < 14) return l < 0.35 ? 'gris oscuro' : l > 0.7 ? 'gris claro' : 'gris';
  const name = HUES.find(([limit]) => h < limit)[1];
  if (name === 'naranja' && l < 0.42) return l < 0.22 ? 'marrón oscuro' : 'marrón';
  return l < 0.28 ? `${name} oscuro` : l > 0.75 ? `${name} claro` : name;
}

// ---------- Movimiento ----------

const CELL = 8; // píxeles de lado
const LEARN = 0.25; // parte de cada cuadro que pasa a ser fondo: con menos, lo que se mueve deja una estela larga
const SHAKE = 0.6; // si cambia más que esto, se movió la cámara y no lo que ve

/** Compara cada cuadro con un fondo que se va actualizando. */
export function createMovement() {
  let ground = null;
  let size = '';

  return {
    /** `threshold`: cambio de brillo mínimo, 0..255. Devuelve las celdas que cambiaron (1 o 0) y qué parte son. */
    update(data, width, height, threshold) {
      const [cols, rows] = [Math.floor(width / CELL), Math.floor(height / CELL)];
      const cells = new Float32Array(cols * rows);
      for (let cy = 0; cy < rows; cy += 1) {
        for (let cx = 0; cx < cols; cx += 1) {
          let sum = 0;
          for (let y = 0; y < CELL; y += 2) {
            for (let x = 0; x < CELL; x += 2) {
              const i = ((cy * CELL + y) * width + cx * CELL + x) * 4;
              sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
            }
          }
          cells[cy * cols + cx] = sum / (CELL * CELL / 4);
        }
      }
      const active = new Uint8Array(cells.length);
      const same = size === `${cols}x${rows}`;
      size = `${cols}x${rows}`;
      if (!same) {
        ground = cells;
        return { cols, rows, active, share: 0, shake: false };
      }
      // La exposición automática aclara u oscurece todo a la vez: ese cambio común no es movimiento.
      const change = cells.map((v, i) => v - ground[i]);
      const common = Float32Array.from(change).sort()[change.length >> 1];
      const raw = change.map((v) => (Math.abs(v - common) > threshold ? 1 : 0));
      let count = 0;
      for (let y = 0; y < rows; y += 1) {
        for (let x = 0; x < cols; x += 1) {
          if (!raw[y * cols + x]) continue;
          let near = -1;
          for (let ny = Math.max(0, y - 1); ny <= Math.min(rows - 1, y + 1); ny += 1) {
            for (let nx = Math.max(0, x - 1); nx <= Math.min(cols - 1, x + 1); nx += 1) near += raw[ny * cols + nx];
          }
          if (near < 2) continue; // una celda suelta es ruido
          active[y * cols + x] = 1;
          count += 1;
        }
      }
      const share = count / cells.length;
      const shake = share > SHAKE;
      ground = shake ? cells : ground.map((v, i) => v + (cells[i] - v) * LEARN);
      return { cols, rows, active, share, shake };
    },
    reset() { [ground, size] = [null, '']; },
  };
}

const START = 0.004; // parte de la imagen que tiene que moverse
const CONFIRM = 3; // resultados seguidos
const QUIET_MS = 1500;

/** Junta los resultados en avisos: uno empieza tras varios seguidos con movimiento y acaba tras un rato de calma. */
export function createAlarm() {
  let streak = 0;
  let movedAt = -Infinity;
  let on = false;
  return {
    /** Devuelve true solo en el momento en que empieza un aviso. */
    update({ share, shake }, now) {
      const moving = share >= START && !shake;
      streak = moving ? streak + 1 : 0;
      if (moving) movedAt = now;
      if (on && now - movedAt > QUIET_MS) on = false;
      if (on || streak < CONFIRM) return false;
      on = true;
      return true;
    },
    get on() { return on; },
  };
}

// ---------- Repeticiones ----------

/** Articulaciones por ejercicio, a cada lado, y los grados con que se da por doblada y por estirada. */
export const EXERCISES = {
  arms: { sides: [[11, 13, 15], [12, 14, 16]], bent: 90, straight: 145 },
  legs: { sides: [[23, 25, 27], [24, 26, 28]], bent: 110, straight: 155 },
};
const SEEN = 0.5;

/**
 * Una repetición es doblar del todo y volver a estirar. Entre los dos límites no cambia nada, así el temblor no cuenta.
 * Cada lado lleva su cuenta y vale la mayor: mezclarlos contaría de más con un brazo doblado y el otro estirado.
 */
export function createRepCounter() {
  let state = [];
  let count = 0;
  let doneAt = null;
  let pace = null;

  /** Ángulo estable de un lado, o null si no se ve entero. */
  function follow(own, side, pose, aspect, { bent, straight }) {
    if (!side.every((i) => pose[i][3] >= SEEN)) return null;
    const degrees = angle(...side.map((i) => [pose[i][0] * aspect, pose[i][1]]));
    if (degrees === null) return null;
    own.recent = [...own.recent, degrees].slice(-3);
    const steady = [...own.recent].sort((a, b) => a - b)[own.recent.length >> 1];
    if (steady <= bent) own.bent = true;
    else if (own.bent && steady >= straight) {
      own.bent = false;
      own.count += 1;
    }
    return steady;
  }

  return {
    /** `aspect` = ancho / alto. Devuelve `{ count, degrees, joint, pace }` con el lado que mejor se ve; `degrees` null si ninguno. */
    update(pose, aspect, tNs, exercise) {
      let best = { degrees: null, joint: null, clarity: 0 };
      for (const [k, side] of (pose ? exercise.sides : []).entries()) {
        state[k] ??= { bent: false, count: 0, recent: [] };
        const degrees = follow(state[k], side, pose, aspect, exercise);
        const clarity = Math.min(...side.map((i) => pose[i][3]));
        if (degrees !== null && clarity > best.clarity) best = { degrees, joint: side[1], clarity };
      }
      const most = Math.max(0, ...state.map((s) => s.count));
      if (most > count) {
        count = most;
        pace = doneAt !== null && tNs > doneAt ? (tNs - doneAt) / 1e9 : null;
        doneAt = tNs;
      }
      return { count, degrees: best.degrees, joint: best.joint, pace };
    },
    reset() { [state, count, doneAt, pace] = [[], 0, null, null]; },
  };
}

// ---------- Medir ----------

/** Largo de una línea en altos de imagen. `aspect` = ancho / alto. */
export const lineLength = ({ a, b }, aspect) => Math.hypot((b.x - a.x) * aspect, b.y - a.y);

export function formatCm(cm) {
  const text = (v, digits) => v.toLocaleString('es', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return cm >= 100 ? `${text(cm / 100, 2)} m` : `${text(cm, 1)} cm`;
}
