// Paquetes en disco: subir, completar, listar, preguntar y borrar.
import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isId, isPackageFile, isPhoneFile } from './contract.js';
import { HttpError } from './http-util.js';

const COMPLETE = '.complete';
/** Una hora larga de esqueleto con manos y cuerpo; con el rostro, unos veinte minutos. */
const MAX_TRACK = 512 * 1024 * 1024;
const mb = (bytes) => `${Math.round(bytes / 1048576)} MB`;

async function exists(file) {
  return fs.access(file).then(() => true, () => false);
}

/** En Windows el renombrado falla un instante si otro proceso (antivirus, reproductor) tiene abierto el destino. */
async function replace(from, to) {
  for (let i = 0; ; i++) {
    try {
      return await fs.rename(from, to);
    } catch (e) {
      if (i >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      await new Promise((r) => setTimeout(r, 40 * 2 ** i));
    }
  }
}

export class Captures {
  #busy = new Map();

  constructor({ capturesDir, maxFileBytes, reserveBytes, freeBytes }) {
    this.dir = capturesDir;
    this.maxFileBytes = maxFileBytes;
    this.reserveBytes = reserveBytes;
    this.freeBytes = freeBytes ?? (async () => {
      const s = await fs.statfs(this.dir);
      return s.bavail * s.bsize;
    });
  }

  /** Crea la carpeta y borra restos de subidas interrumpidas por un cierre anterior. */
  async init() {
    await fs.mkdir(this.dir, { recursive: true });
    for (const id of await this.#ids()) {
      for (const name of await fs.readdir(path.join(this.dir, id))) {
        if (name.endsWith('.part')) await fs.rm(path.join(this.dir, id, name), { force: true });
      }
    }
  }

  async #ids() {
    const entries = await fs.readdir(this.dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() && isId(e.name)).map((e) => e.name).sort().reverse();
  }

  #folder(id) {
    if (!isId(id)) throw new HttpError(400, 'Identificador de captura no válido');
    return path.join(this.dir, id);
  }

  file(id, name) {
    const folder = this.#folder(id);
    if (!isPackageFile(name)) throw new HttpError(404, 'Archivo no permitido');
    return path.join(folder, name);
  }

  async #existing(id) {
    const folder = this.#folder(id);
    if (!(await exists(folder))) throw new HttpError(404, 'La captura no existe');
    return folder;
  }

  async #meta(folder) {
    let text;
    try {
      text = await fs.readFile(path.join(folder, 'meta.json'), 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
    try {
      const meta = JSON.parse(text);
      return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : null;
    } catch {
      return null;
    }
  }

  async list() {
    return Promise.all((await this.#ids()).map(async (id) => {
      const folder = path.join(this.dir, id);
      const names = await fs.readdir(folder).catch(() => []);
      return {
        id,
        meta: await this.#meta(folder),
        complete: names.includes(COMPLETE),
        has_result: names.includes('result.json'),
        files: names.filter(isPackageFile).sort(),
      };
    }));
  }

  /** `proceed` avisa al cliente de que ya puede mandar el cuerpo (Expect: 100-continue). */
  async upload(id, name, req, proceed) {
    const folder = this.#folder(id);
    if (!isPhoneFile(name)) throw new HttpError(400, 'Archivo no permitido');
    return this.#receive(id, name, req, {
      limit: this.maxFileBytes,
      proceed,
      ready: async () => {
        if (await exists(path.join(folder, COMPLETE))) {
          throw new HttpError(409, 'La captura ya está completa', 'already_complete');
        }
      },
    });
  }

  /** Esqueleto que detectó la PC durante la grabación. Nunca reemplaza al que ya tenga la captura. */
  async saveTrack(id, req) {
    const folder = await this.#existing(id);
    return this.#receive(id, 'track.jsonl', req, {
      limit: Math.min(this.maxFileBytes, MAX_TRACK),
      ready: async () => {
        if (await exists(path.join(folder, 'track.jsonl'))) {
          throw new HttpError(409, 'La captura ya tiene su esqueleto', 'already_exists');
        }
      },
    });
  }

  /** Guarda el cuerpo en un archivo temporal y solo al final lo pone en su sitio. `ready` rechaza antes y después. */
  async #receive(id, name, req, { limit, ready, proceed = () => {} }) {
    const folder = this.#folder(id);
    const length = /^\d+$/.test(req.headers['content-length'] ?? '') ? Number(req.headers['content-length']) : null;
    if (length === null) throw new HttpError(411, 'Falta Content-Length');
    if (length > limit) throw new HttpError(413, `El archivo supera el límite de ${mb(limit)}`);
    await ready();
    const free = await this.freeBytes();
    if (free - length < this.reserveBytes) {
      throw new HttpError(507, `No hay espacio en la PC: quedan ${mb(free)}, el archivo ocupa ${mb(length)} y se reservan ${mb(this.reserveBytes)}`);
    }

    await fs.mkdir(folder, { recursive: true });
    const tmp = path.join(folder, `.${name}.${randomBytes(6).toString('hex')}.part`);
    this.#busy.set(id, (this.#busy.get(id) ?? 0) + 1);
    try {
      proceed();
      let received = 0;
      const count = new Transform({
        transform(chunk, _enc, done) {
          received += chunk.length;
          done(received > length ? new HttpError(400, 'Llegaron más datos de los anunciados') : null, chunk);
        },
      });
      try {
        await pipeline(req, count, createWriteStream(tmp, { flags: 'wx', flush: true }));
      } catch (e) {
        if (req.destroyed && !(e instanceof HttpError) && e.code !== 'ENOSPC') {
          throw new HttpError(400, 'La subida se cortó', 'interrupted');
        }
        if (e.code === 'ENOSPC') throw new HttpError(507, 'Se llenó el disco de la PC');
        throw e;
      }
      if (received !== length) throw new HttpError(400, 'La subida llegó incompleta', 'interrupted');
      await ready();
      await replace(tmp, path.join(folder, name));
      return received;
    } catch (e) {
      await fs.rm(tmp, { force: true });
      await fs.rmdir(folder).catch(() => {}); // solo se borra si quedó vacía
      throw e;
    } finally {
      const left = this.#busy.get(id) - 1;
      if (left) this.#busy.set(id, left);
      else this.#busy.delete(id);
    }
  }

  async complete(id) {
    const folder = await this.#existing(id);
    const meta = await this.#meta(folder);
    if (!meta) throw new HttpError(409, 'Falta meta.json o no es válido', 'incomplete');
    if (meta.id !== id) throw new HttpError(409, 'meta.json pertenece a otra captura', 'incomplete');
    const needed = meta.mode === 'scan' ? 'path.jsonl' : 'video.mp4';
    if (!(await exists(path.join(folder, needed)))) throw new HttpError(409, `Falta ${needed}`, 'incomplete');
    await fs.writeFile(path.join(folder, COMPLETE), new Date().toISOString());
  }

  async setQuestion(id, question) {
    if (typeof question !== 'string' || question.length > 2000) {
      throw new HttpError(400, 'La pregunta debe ser un texto de hasta 2000 caracteres');
    }
    const folder = await this.#existing(id);
    const meta = await this.#meta(folder);
    if (!meta) throw new HttpError(409, 'La captura todavía no tiene meta.json');
    meta.question = question.trim();
    const tmp = path.join(folder, `.meta.json.${randomBytes(6).toString('hex')}.part`);
    await fs.writeFile(tmp, JSON.stringify(meta, null, 2));
    await replace(tmp, path.join(folder, 'meta.json'));
  }

  async remove(id) {
    const folder = await this.#existing(id);
    if (this.#busy.has(id)) throw new HttpError(409, 'La captura se está subiendo');
    await fs.rm(folder, { recursive: true, maxRetries: 5, retryDelay: 100 });
  }
}
