// Lectura y validación del paquete captures/<id>/.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { isId, isPackageFile } from '../../server/contract.js';

/** Error que se explica solo: la consola muestra el mensaje sin traza. */
export class UserError extends Error {
  constructor(message, exitCode = 2) {
    super(message);
    this.exitCode = exitCode;
  }
}

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const capturesRoot = () => path.resolve(process.env.CAMERAIA_CAPTURES || path.join(repo, 'captures'));

export async function openPackage(id) {
  const root = capturesRoot();
  if (id === 'ultima' || id === 'última') {
    const names = (await fs.readdir(root).catch(() => [])).filter(isId).sort();
    if (!names.length) throw new UserError(`No hay capturas en ${root}`);
    id = names.at(-1);
  }
  if (!isId(id)) throw new UserError(`"${id ?? ''}" no es un id de captura (cap_AAAAMMDD_HHMMSS o "ultima")`);
  const dir = path.join(root, id);
  const names = await fs.readdir(dir).catch(() => {
    throw new UserError(`No existe la captura ${dir}`);
  });
  let meta;
  try {
    meta = JSON.parse(await fs.readFile(path.join(dir, 'meta.json'), 'utf8'));
  } catch (e) {
    throw new UserError(e.code === 'ENOENT' ? `Falta meta.json en ${dir}` : `meta.json no es JSON válido: ${e.message}`);
  }
  return {
    id, dir, meta,
    complete: names.includes('.complete'),
    files: names.filter(isPackageFile).sort(),
    unknown: names.filter((n) => !isPackageFile(n) && n !== '.complete' && n !== 'analysis'),
    has: (name) => names.includes(name),
    path: (name) => path.join(dir, name),
    /** Tiempo de video en ms a partir de una marca elapsedRealtimeNanos. */
    ms: (tNs) => (tNs - meta.video_start_ns) / 1e6,
  };
}

export function metaProblems(pkg) {
  const { meta } = pkg;
  const out = [];
  const positive = (k) => { if (!(Number.isFinite(meta[k]) && meta[k] > 0)) out.push(`meta.json: ${k} no es un número positivo`); };
  if (meta.schema !== 1) out.push(`meta.json: schema ${meta.schema}, se esperaba 1`);
  if (meta.id !== pkg.id) out.push(`meta.json: id "${meta.id}" no coincide con la carpeta`);
  if (!['video', 'scan'].includes(meta.mode)) out.push(`meta.json: mode "${meta.mode}" desconocido`);
  positive('video_start_ns');
  positive('duration_ms');
  if (meta.mode !== 'scan') ['width', 'height', 'fps'].forEach(positive);
  if (!pkg.complete) out.push('El paquete no está marcado como completo: puede faltar algún archivo');
  if (pkg.unknown.length) out.push(`Archivos fuera del contrato: ${pkg.unknown.join(', ')}`);
  return out;
}

/** Llama a `each` por línea válida. Devuelve cuántas se leyeron y cuántas estaban rotas. */
export async function readJsonl(file, each) {
  let lines = 0;
  let bad = 0;
  for await (const line of createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    lines++;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      bad++;
      continue;
    }
    if (!value || !Number.isFinite(value.t_ns)) bad++;
    else each(value);
  }
  return { lines, bad };
}

export async function sha256File(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(chunk);
  return hash.digest('hex');
}
