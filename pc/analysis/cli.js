#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { probe } from './lib/media.js';
import { openPackage, UserError } from './lib/package.js';
import { prepare, summary } from './lib/prepare.js';
import { sheetsWindow } from './lib/sheets.js';
import { transcribe } from './lib/transcribe.js';
import { verify } from './lib/verify.js';

const HELP = `Uso: node pc/analysis/cli.js <orden> <id | ultima> [opciones]
  prepare <id> [--max 24]                    mide todo, escribe metrics.json y las hojas de fotogramas
  frames <id> --at ms [--window ms] [--fps n] [--crop x,y,w,h]
                                             detalle de un momento (window total, centrada; crop en 0..1)
  verify <id>                                contrasta result.json con la evidencia (sale con 1 si algo falla)
  transcribe <id>                            texto del audio, solo si hay whisper instalado`;

function number(values, name, fallback, min, max) {
  if (values[name] === undefined && fallback !== undefined) return fallback;
  const v = Number(values[name]);
  if (values[name] === undefined || values[name] === '' || !(v >= min && v <= max)) throw new UserError(`--${name} debe estar entre ${min} y ${max}`);
  return v;
}

const commands = {
  async prepare(pkg, values) {
    console.log(summary(await prepare(pkg, { maxFrames: number(values, 'max', 24, 4, 48) }), pkg));
  },
  async frames(pkg, values) {
    if (!pkg.has('video.mp4')) throw new UserError('Esta captura no tiene video; mira los kf_*.jpg');
    const info = await probe(pkg.path('video.mp4'));
    const at = number(values, 'at', undefined, 0, Math.ceil(info.duration_ms));
    const window = number(values, 'window', 500, 1, 60_000);
    const fps = number(values, 'fps', 12, 0.1, 240);
    let crop;
    if (values.crop !== undefined) {
      const c = values.crop.split(',').map(Number);
      if (c.length !== 4 || !c.every((v) => v >= 0 && v <= 1) || !(c[2] > 0 && c[3] > 0) || c[0] + c[2] > 1.0001 || c[1] + c[3] > 1.0001) {
        throw new UserError('--crop debe ser x,y,w,h entre 0 y 1, sin salirse de la imagen');
      }
      const x = Math.floor(c[0] * info.width);
      const y = Math.floor(c[1] * info.height);
      crop = [Math.max(2, Math.min(info.width - x, Math.round(c[2] * info.width))), Math.max(2, Math.min(info.height - y, Math.round(c[3] * info.height))), x, y];
    }
    const max = 36;
    const startMs = Math.max(0, at - window / 2);
    const dir = path.join(pkg.dir, 'analysis');
    await fs.mkdir(dir, { recursive: true });
    const base = `detalle_${Math.round(at)}${crop ? `_${crop.join('-')}` : ''}`;
    const { files, times } = await sheetsWindow(pkg.path('video.mp4'), info, { startMs, durationMs: at + window / 2 - startMs, fps, crop, max }, (n) => path.join(dir, `${base}_${n}.jpg`));
    if (!times.length) throw new UserError('No hay cuadros en esa ventana: amplía --window');
    console.log(`${times.length} cuadros, de ${times[0].toFixed(0)} a ${times.at(-1).toFixed(0)} ms${times.length === max ? ` (límite de ${max}: reduce --window o --fps)` : ''}`);
    files.forEach((f) => console.log(f));
  },
  async verify(pkg) {
    const { errors, notes, checked } = await verify(pkg);
    errors.forEach((e) => console.log(`NO SE SOSTIENE  ${e}`));
    notes.forEach((n) => console.log(`REVISAR         ${n}`));
    console.log(errors.length ? `${errors.length} fallos en ${checked} comprobaciones` : `Sin fallos en ${checked} comprobaciones`);
    if (errors.length) process.exitCode = 1;
  },
  async transcribe(pkg) {
    console.log(await transcribe(pkg));
  },
};

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: Object.fromEntries(['max', 'at', 'window', 'fps', 'crop'].map((k) => [k, { type: 'string' }]).concat([['help', { type: 'boolean' }]])),
  });
  const [command, id] = positionals;
  if (values.help || !Object.hasOwn(commands, command ?? '')) {
    console.log(HELP);
    process.exitCode = values.help ? 0 : 2;
  } else await commands[command](await openPackage(id), values);
} catch (e) {
  const known = e instanceof UserError || e.code?.startsWith?.('ERR_PARSE_ARGS');
  console.error(known ? `Error: ${e.message}` : e);
  process.exitCode = e.exitCode ?? 2;
}
