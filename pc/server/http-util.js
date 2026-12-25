import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { MIME } from './contract.js';

/** Error con código HTTP; su mensaje se muestra al cliente. */
export class HttpError extends Error {
  constructor(status, message, code = undefined) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function sendJson(res, status, body) {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': MIME['.json'],
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

export function sendError(req, res, error) {
  const status = error instanceof HttpError ? error.status : 500;
  if (status === 500) console.error(`[error] ${req.method} ${req.url?.split('?')[0]}:`, error);
  if (res.headersSent || res.destroyed) return res.destroy();
  // Si quedó cuerpo sin leer, la conexión no se puede reutilizar.
  if (!req.complete) res.setHeader('Connection', 'close');
  sendJson(res, status, { error: status === 500 ? 'Error interno del servidor' : error.message, code: error.code });
}

/** Cuerpo entero en memoria, solo si es del tipo pedido y cabe en `limit`. */
export async function readBody(req, type, limit) {
  if ((req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== type) {
    throw new HttpError(415, `Se esperaba ${type}`);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Cuerpo demasiado grande');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req, limit = 64 * 1024) {
  const body = await readBody(req, 'application/json', limit);
  try {
    const value = JSON.parse(body.toString('utf8'));
    if (value === null || typeof value !== 'object') throw new Error();
    return value;
  } catch {
    throw new HttpError(400, 'JSON no válido');
  }
}

/** null = sin rango; undefined = rango imposible. Los rangos múltiples se ignoran, como permite el estándar. */
export function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start;
  let end = size - 1;
  if (m[1] === '') {
    if (Number(m[2]) === 0) return undefined;
    start = Math.max(0, size - Number(m[2]));
  } else {
    start = Number(m[1]);
    if (m[2] !== '') {
      if (Number(m[2]) < start) return null;
      end = Math.min(end, Number(m[2]));
    }
  }
  return start >= size ? undefined : { start, end };
}

export async function sendFile(req, res, file) {
  let stat;
  try {
    stat = await fs.lstat(file);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw new HttpError(404, 'No existe');
    throw e;
  }
  if (!stat.isFile()) throw new HttpError(404, 'No existe');

  res.setHeader('Content-Type', MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'no-cache');
  const range = parseRange(req.headers.range, stat.size);
  if (range === undefined) {
    res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
    return res.end();
  }
  const { start, end } = range ?? { start: 0, end: stat.size - 1 };
  res.setHeader('Content-Length', end - start + 1);
  if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
  res.writeHead(range ? 206 : 200);
  if (req.method === 'HEAD' || stat.size === 0) return res.end();
  try {
    await pipeline(createReadStream(file, { start, end }), res);
  } catch (e) {
    // El navegador corta la descarga cada vez que se adelanta el video.
    if (!['ERR_STREAM_PREMATURE_CLOSE', 'ECONNRESET', 'EPIPE'].includes(e.code)) throw e;
  }
}
