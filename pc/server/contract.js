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

export const COMMANDS = new Set(['record_start', 'record_stop', 'snapshot']);
export const PHONE_MESSAGES = new Set(['hello', 'track', 'status']);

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
};
