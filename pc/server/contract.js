// Reglas del contrato (docs/ARQUITECTURA.md) que comparten el servidor y el análisis.
export const ID_RE = /^cap_[0-9]{8}_[0-9]{6}$/;

const PHONE_FILES = new Set([
  'video.mp4', 'meta.json', 'track.jsonl', 'sensors.jsonl', 'location.jsonl',
  'path.jsonl', 'cloud.ply', 'keyframes.jsonl',
]);
const PC_FILES = new Set(['metrics.json', 'result.json']);
const KEYFRAME_RE = /^kf_[0-9]{1,6}\.jpg$/;

export const isId = (id) => typeof id === 'string' && ID_RE.test(id);

/** Archivos que puede subir el celular. metrics.json y result.json solo los escribe la PC. */
export const isPhoneFile = (name) => PHONE_FILES.has(name) || KEYFRAME_RE.test(name);

/** Archivos del paquete que se pueden leer desde el panel. */
export const isPackageFile = (name) => isPhoneFile(name) || PC_FILES.has(name);

const none = (v) => v === undefined;
/** Órdenes para el celular, con la regla que debe cumplir su `value`. */
const COMMANDS = new Map([
  ['record_start', none], ['record_stop', none], ['snapshot', none], ['lens', none], ['scan_start', none], ['scan_stop', none],
  ['torch', (v) => typeof v === 'boolean'],
  ['zoom', (v) => Number.isFinite(v) && v > 0 && v <= 1000],
  ['question', (v) => typeof v === 'string' && v.length <= 2000],
]);
export const isCommand = (action, value) => COMMANDS.get(action)?.(value) === true;

export const PHONE_MESSAGES = new Set(['hello', 'status', 'pong']);

/** Cabecera de un cuadro en vivo, o null si no cumple el contrato. `tNs` es BigInt: vuelve exacto en el `ack`. */
export function readFrame(data) {
  if (data.length < 12) return null;
  if (data[0] === 0) {
    return data[8] === 0xff && data[9] === 0xd8 ? { kind: 0, key: true, tNs: data.readBigInt64BE(0) } : null;
  }
  if (data[0] !== 1 || data.length < 21 || data[1] > 1 || data[2] > 3 || data[3] !== 0) return null;
  // Annex B: el cuadro empieza con 00 00 01 o 00 00 00 01.
  const start = data[16] === 0 && data[17] === 0 && (data[18] === 1 || (data[18] === 0 && data[19] === 1));
  const tNs = data.readBigInt64BE(4);
  return start && tNs >= 0n ? { kind: 1, key: data[1] === 1, tNs } : null;
}

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.ply': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
};
