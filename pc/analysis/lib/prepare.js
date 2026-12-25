import fs from 'node:fs/promises';
import path from 'node:path';
import { analyzeAudio } from './audio.js';
import { analyzeTrack } from './body.js';
import { probe, spectrogram } from './media.js';
import { metaProblems, sha256File } from './package.js';
import { analyzeCloud, analyzeLocation, analyzePath, analyzeSensors } from './phone.js';
import { chooseFrames, sheetsAt } from './sheets.js';
import { analyzeVideo } from './video.js';

const SOURCES = ['video.mp4', 'track.jsonl', 'sensors.jsonl', 'location.jsonl', 'path.jsonl', 'cloud.ply', 'keyframes.jsonl'];

export async function prepare(pkg, { maxFrames = 24 } = {}) {
  const warnings = metaProblems(pkg);
  const out = {
    schema: 1, id: pkg.id, mode: pkg.meta.mode, generated_utc: new Date().toISOString(), question: pkg.meta.question ?? '',
    duration_ms: pkg.meta.duration_ms, inputs: {}, warnings, sheets: [], spectrogram: null,
    video: null, audio: null, body: null, phone: null, location: null, path: null, cloud: null, paths: [], series: [],
  };
  const artifacts = path.join(pkg.dir, 'analysis');
  await fs.rm(artifacts, { recursive: true, force: true });
  await fs.mkdir(artifacts);
  const relative = (file) => path.relative(pkg.dir, file).replaceAll('\\', '/');
  const take = (key, result) => {
    if (!result) return;
    out[key] = result.metrics;
    out.series.push(...(result.series ?? []));
    out.paths.push(...(result.paths ?? []));
  };
  for (const name of SOURCES) if (pkg.has(name)) out.inputs[name] = { sha256: await sha256File(pkg.path(name)) };

  const events = [];
  const event = (tag, score) => (e) => events.push({ t: e.t_ms, tag, score: score(e) });
  let video = null;
  let info = null;
  if (pkg.has('video.mp4')) {
    const file = pkg.path('video.mp4');
    info = await probe(file);
    video = await analyzeVideo(file, { ...info, expectedFps: pkg.meta.fps || 30 });
    take('video', video);
    out.duration_ms = out.video.duration_ms;
    if (Math.abs(info.duration_ms - pkg.meta.duration_ms) > 250) warnings.push(`El video dura ${Math.round(info.duration_ms)} ms y meta.json dice ${Math.round(pkg.meta.duration_ms)} ms`);
    if (info.width !== pkg.meta.width || info.height !== pkg.meta.height) warnings.push(`El video mide ${info.width}x${info.height} y meta.json dice ${pkg.meta.width}x${pkg.meta.height}`);
    if (out.video.dropped_frames > 0.05 * out.video.frames) warnings.push(`Faltan ${out.video.dropped_frames} cuadros: los movimientos rápidos pueden no verse`);
    if (out.video.analyzed_every > 1) warnings.push(`Video largo: se midió 1 de cada ${out.video.analyzed_every} cuadros`);
    out.video.cuts.forEach(event('CORTE', () => 1));
    out.video.motion_peaks.forEach(event('MOV', (e) => e.value));
    if (info.audio) {
      take('audio', await analyzeAudio(file));
      if (out.audio) {
        const image = path.join(artifacts, 'espectrograma.png');
        await spectrogram(file, image);
        out.spectrogram = relative(image);
        out.audio.onsets.filter((o) => o.kind === 'golpe').forEach(event('GOLPE', (e) => e.rise_db));
        if (out.audio.clipped_samples > 50) warnings.push('El audio está saturado: los niveles máximos no son fiables');
      }
    } else warnings.push('El video no tiene audio');
  } else if (pkg.meta.mode !== 'scan') warnings.push('Falta video.mp4');

  if (pkg.has('track.jsonl')) {
    const width = info?.width ?? pkg.meta.width;
    const height = info?.height ?? pkg.meta.height;
    if (width > 0 && height > 0) {
      const track = await analyzeTrack(pkg, width, height);
      take('body', track);
      const { body } = out;
      if (body.bad_lines) warnings.push(`track.jsonl tiene ${body.bad_lines} líneas rotas`);
      if (body.frames && (body.first_ms < -2000 || body.last_ms > out.duration_ms + 2000)) warnings.push('track.jsonl no coincide en el tiempo con el video: no uses sus tiempos');
      const main = body.joints.toSorted((a, b) => b.repetitions - a.repetitions)[0];
      main?.repetition_times.forEach((r) => events.push({ t: r.extreme_ms, tag: 'REP', score: 1 }));
      body.face?.blinks.forEach(event('PARPADEO', (e) => e.duration_ms));
    } else warnings.push('Sin ancho y alto no se puede analizar track.jsonl');
  }
  if (pkg.has('sensors.jsonl')) {
    take('phone', await analyzeSensors(pkg));
    if (out.phone.bad_lines) warnings.push(`sensors.jsonl tiene ${out.phone.bad_lines} líneas rotas`);
    out.phone.jolts.forEach(event('SACUDIDA', (e) => e.change_m_s2));
  }
  if (pkg.has('location.jsonl')) out.location = await analyzeLocation(pkg);
  if (pkg.has('path.jsonl')) take('path', await analyzePath(pkg));
  if (pkg.has('cloud.ply')) out.cloud = await analyzeCloud(pkg);

  if (video) {
    const inside = events.filter((e) => e.t >= 0 && e.t <= out.duration_ms);
    const chosen = chooseFrames(video.rows, inside, maxFrames);
    const gap = 1000 / (out.video.fps_nominal || 30);
    const files = await sheetsAt(pkg.path('video.mp4'), info, chosen, gap, (n) => path.join(artifacts, `hoja_${String(n).padStart(2, '0')}.jpg`));
    out.sheets = files.map(relative);
  }
  // Se escribe al final y de una vez: verify nunca lee un metrics.json a medias.
  const tmp = path.join(artifacts, 'metrics.tmp');
  await fs.writeFile(tmp, JSON.stringify(out));
  await fs.rename(tmp, pkg.path('metrics.json'));
  return out;
}

const times = (list, max = 12) => list.slice(0, max).map((t) => (t / 1000).toFixed(2)).join(' ') + (list.length > max ? ` … (${list.length})` : '');

/** Resumen corto: solo lo que cambia lo que el analista va a mirar. */
export function summary(m, pkg) {
  const lines = [`${m.id} (${m.mode}) ${(m.duration_ms / 1000).toFixed(1)} s`, `Pregunta: ${m.question || '(ninguna)'}`];
  const add = (text) => lines.push(text);
  const { video: v, audio: a, body: b, phone: p } = m;
  if (v) {
    add(`Video: ${v.width}x${v.height}, ${v.fps_real} FPS reales, ${v.dropped_frames} cuadros perdidos, brillo ${v.brightness_mean}/255, ${v.blurry_segments.length} tramos borrosos, ${v.cuts.length} cortes`);
    if (v.motion_peaks.length) add(`Movimiento, picos (s): ${times(v.motion_peaks.map((e) => e.t_ms))}`);
    if (v.moving_region.samples > 5) add(`Región móvil: mediana ${v.moving_region.speed_median_px_s} px/s, máximo ${v.moving_region.speed_max_px_s} px/s`);
  }
  if (a) {
    add(`Audio: pico ${a.peak_dbfs} dBFS, fondo ${a.noise_floor_dbfs} dBFS, ${a.hit_count} golpes, ${a.onset_count - a.hit_count} inicios, ${a.pauses_measurable ? `${a.pause_count} pausas` : 'pausas no medibles (sin contraste)'}`);
    if (a.hit_count) add(`Golpes (s): ${times(a.onsets.filter((o) => o.kind === 'golpe').map((o) => o.t_ms))}`);
  }
  if (b?.frames) {
    add(`Modelos: ${b.frames} cuadros, pose en ${b.frames_with_pose}, cara en ${b.frames_with_face}`);
    for (const j of b.joints.filter((x) => x.repetitions)) add(`  ${j.name}: ${j.repetitions} repeticiones, ${j.min_deg}° a ${j.max_deg}°`);
    for (const h of b.hands) add(`  Mano ${h.side}: ${(h.tracked_ms / 1000).toFixed(1)} s vista, máximo ${h.speed_max_px_s} px/s (≈${h.speed_max_m_s} m/s)`);
    if (b.face) add(`  Ojos: ${b.face.blink_count} parpadeos en ${(b.face.tracked_ms / 1000).toFixed(1)} s`);
  }
  if (p?.lines) add(`Teléfono: ${p.jolt_count} sacudidas, giro máximo ${p.gyro_max_deg_s} °/s`);
  if (m.path) add(`Recorrido: ${m.path.length_m} m, seguimiento ${Math.round((m.path.tracking_fraction ?? 0) * 100)} %`);
  if (m.cloud) add(`Nube: ${m.cloud.points} puntos`);
  if (m.location?.samples) add(`GPS: ${m.location.samples} muestras, error mediano ${m.location.accuracy_median_m} m`);
  for (const w of m.warnings) add(`AVISO: ${w}`);
  add(`Mira: ${[...m.sheets, m.spectrogram].filter(Boolean).map((f) => path.join(pkg.dir, f)).join('\n      ') || 'los kf_*.jpg del paquete'}`);
  add(`Datos: ${pkg.path('metrics.json')}`);
  return lines.join('\n');
}
