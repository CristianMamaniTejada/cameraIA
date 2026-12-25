// Transcripción opcional con un whisper que ya esté instalado. No descarga programas ni modelos.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run } from './media.js';
import { UserError } from './package.js';

const installed = (program, args) => {
  const r = spawnSync(program, args, { stdio: 'ignore', windowsHide: true, timeout: 60_000 });
  return !r.error && r.status === 0;
};

export async function transcribe(pkg) {
  if (!pkg.has('video.mp4')) throw new UserError('Falta video.mp4');
  const dir = path.join(pkg.dir, 'analysis');
  await fs.mkdir(dir, { recursive: true });
  const wav = path.join(os.tmpdir(), `cameraia_${pkg.id}_${process.pid}.wav`);
  const extract = () => run('ffmpeg', ['-v', 'error', '-y', '-i', pkg.path('video.mp4'), '-map', '0:a:0', '-ac', '1', '-ar', '16000', wav]);
  const target = path.join(dir, 'transcripcion');
  try {
    if (installed('whisper-cli', ['--help'])) {
      const model = process.env.WHISPER_MODEL;
      if (!model) throw new UserError('whisper-cli está instalado, pero falta WHISPER_MODEL con la ruta de un modelo ggml', 3);
      await extract();
      await run('whisper-cli', ['-m', model, '-f', wav, '-l', 'auto', '-oj', '-of', target]);
      return `${target}.json`;
    }
    if (installed('whisper', ['--help'])) {
      const cache = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'whisper');
      const model = (await fs.readdir(cache).catch(() => [])).find((f) => f.endsWith('.pt'));
      if (!model) throw new UserError(`whisper está instalado, pero no hay modelos en ${cache} y no se descargan sin permiso`, 3);
      await extract();
      await run('whisper', [wav, '--model', model.slice(0, -3), '--output_format', 'json', '--output_dir', dir, '--fp16', 'False']);
      await fs.rename(path.join(dir, `${path.basename(wav, '.wav')}.json`), `${target}.json`);
      return `${target}.json`;
    }
    throw new UserError('No hay whisper en esta PC: no se puede transcribir. El resto del análisis no lo necesita.', 3);
  } finally {
    await fs.rm(wav, { force: true });
  }
}
