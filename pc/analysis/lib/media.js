// Envoltorio de ffmpeg y ffprobe. Los argumentos van siempre en lista, nunca por una consola.
import { spawn } from 'node:child_process';
import { UserError } from './package.js';

/** Ejecuta un programa. `onData` recibe la salida por partes; sin él, se acumula. */
export function run(program, args, { onData, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true });
    const out = [];
    const err = [];
    let failure = null;
    child.stdout.on('data', (chunk) => {
      try {
        if (onData) onData(chunk);
        else out.push(chunk);
      } catch (e) {
        failure ??= e;
        child.kill();
      }
    });
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', (e) => reject(e.code === 'ENOENT' ? new UserError(`No se encontró ${program} en el PATH`) : e));
    child.on('close', (code) => {
      const stderr = Buffer.concat(err).toString('utf8');
      if (failure) reject(failure);
      else if (code !== 0) reject(new UserError(`${program} falló: ${stderr.trim().split('\n').slice(-3).join(' | ')}`));
      else resolve({ stdout: Buffer.concat(out), stderr });
    });
    if (input) {
      child.stdin.on('error', () => {}); // el código de salida ya explica el fallo
      child.stdin.end(input);
    }
  });
}

export async function probe(file) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-of', 'json', '-show_format', '-show_streams', file]);
  const info = JSON.parse(stdout.toString('utf8'));
  const video = info.streams.find((s) => s.codec_type === 'video');
  const audio = info.streams.find((s) => s.codec_type === 'audio');
  if (!video) throw new UserError(`${file} no tiene imagen`);
  const rotation = Number(video.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0);
  const turned = Math.abs(rotation) % 180 === 90;
  return {
    duration_ms: Number(info.format.duration) * 1000,
    width: turned ? video.height : video.width,
    height: turned ? video.width : video.height,
    rotation,
    codec: video.codec_name,
    audio: audio ? { codec: audio.codec_name, sample_rate: Number(audio.sample_rate), channels: audio.channels } : null,
  };
}

const even = (v) => Math.max(2, Math.round(v / 2) * 2);

/** Tamaño que cabe en la caja sin deformar ni ampliar más de `zoom` veces. */
export function fit(width, height, boxW, boxH, zoom = 1) {
  const k = Math.min(boxW / width, boxH / height, zoom);
  return { w: even(width * k), h: even(height * k) };
}

/**
 * Decodifica cuadros sin remuestrear. `onFrame(buffer, índice)` recibe píxeles válidos solo durante la llamada.
 * Devuelve los tiempos reales (ms) de todos los cuadros leídos, también los que descarta `select`.
 */
export async function decode(file, { w, h, format, onFrame, startMs = 0, durationMs, select, crop, maxFrames }) {
  const size = w * h * (format === 'gray' ? 1 : 3);
  const frame = Buffer.allocUnsafe(size);
  let used = 0;
  let index = 0;
  const filters = [];
  if (select && !select.timesAfter) filters.push('showinfo=checksum=0');
  if (select) filters.push(`select=${select.expr}`);
  if (!select || select.timesAfter) filters.push('showinfo=checksum=0');
  if (crop) filters.push(`crop=${crop.join(':')}:exact=1`);
  filters.push(`scale=${w}:${h}:flags=area`, `format=${format}`);
  const args = ['-hide_banner', '-nostats', '-loglevel', 'info', '-ss', String(startMs / 1000)];
  if (durationMs) args.push('-t', String(durationMs / 1000));
  args.push('-i', file, '-map', '0:v:0', '-vf', filters.join(','), '-fps_mode', 'passthrough');
  if (maxFrames) args.push('-frames:v', String(maxFrames));
  args.push('-f', 'rawvideo', 'pipe:1');
  const { stderr } = await run('ffmpeg', args, {
    onData(chunk) {
      let at = 0;
      while (at < chunk.length) {
        const n = Math.min(size - used, chunk.length - at);
        chunk.copy(frame, used, at, at + n);
        used += n;
        at += n;
        if (used === size) {
          onFrame(frame, index++);
          used = 0;
        }
      }
    },
  });
  const times = [];
  for (const m of stderr.matchAll(/ n: *\d+ pts: *\S+ pts_time:(\S+)/g)) times.push(startMs + Number(m[1]) * 1000);
  return { times, frames: index };
}

/** Audio mono de 16 bits, alineado con el inicio del video aunque la pista empiece más tarde. */
export async function decodeAudio(file, rate) {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-af', `aresample=${rate}:async=1:first_pts=0`, '-ac', '1', '-f', 's16le', 'pipe:1']);
  return new Int16Array(stdout.buffer, stdout.byteOffset, stdout.length >> 1);
}

export async function writeJpeg(file, rgb, w, h) {
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${h}`, '-i', 'pipe:0', '-frames:v', '1', '-q:v', '4', '-update', '1', file], { input: rgb });
}

export async function spectrogram(file, output) {
  await run('ffmpeg', ['-v', 'error', '-y', '-i', file, '-filter_complex', '[0:a:0]aformat=channel_layouts=mono,showspectrumpic=s=1100x360:legend=1:scale=log:drange=90[v]', '-map', '[v]', '-frames:v', '1', '-update', '1', output]);
}
