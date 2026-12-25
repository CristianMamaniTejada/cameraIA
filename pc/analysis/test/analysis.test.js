import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { analyzeSamples } from '../lib/audio.js';
import { angle, blinks, repetitions } from '../lib/body.js';
import { probe } from '../lib/media.js';
import { chooseFrames, layout } from '../lib/sheets.js';
import { insideBox } from '../lib/verify.js';
import { BLINKS, HAND_SPEED, HITS, ID, JOLTS, makeCapture, REPS, SPEED } from './fixture.js';

let capture;
let metrics;
const file = (name) => path.join(capture.dir, name);
const cli = (args, env = {}) => {
  const r = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../cli.js'), ...args], {
    encoding: 'utf8', env: { ...process.env, CAMERAIA_CAPTURES: capture.root, ...env },
  });
  return { code: r.status, out: r.stdout + r.stderr };
};
const near = (actual, expected, margin, label) => assert.ok(Math.abs(actual - expected) <= margin, `${label ?? ''} ${actual}, se esperaba ${expected} ± ${margin}`);
const nearAll = (actual, expected, margin, label) => {
  assert.equal(actual.length, expected.length, `${label}: ${JSON.stringify(actual)}`);
  actual.forEach((v, i) => near(v, expected[i], margin, label));
};

before(async () => {
  capture = await makeCapture();
  const r = cli(['prepare', ID]);
  assert.equal(r.code, 0, r.out);
  console.log(r.out);
  metrics = JSON.parse(await fs.readFile(file('metrics.json'), 'utf8'));
});
after(() => capture && fs.rm(capture.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

test('golpes en sus instantes exactos', () => {
  nearAll(metrics.audio.onsets.filter((o) => o.kind === 'golpe').map((o) => o.t_ms), HITS, 5, 'golpe');
  assert.equal(metrics.audio.onset_count, HITS.length);
});

test('FPS real y cuadros perdidos', () => {
  assert.equal(metrics.video.frames, 175);
  assert.equal(metrics.video.dropped_frames, 5);
  assert.equal(metrics.video.fps_nominal, 30);
  near(metrics.video.fps_real, (174 * 30) / 179, 0.05);
  near(metrics.video.gaps[0].t_ms, 2967, 2);
});

test('velocidad y posición de un objeto que se mueve a velocidad conocida', () => {
  near(metrics.video.moving_region.speed_median_px_s, SPEED, 0.08 * SPEED);
  const [t, x, y] = metrics.paths.find((p) => p.name === 'Región móvil').pts.find((p) => p[0] >= 2000);
  near(x * 640, 100 + (SPEED * t) / 1000 + 20, 4);
  near(y * 360, 180, 4);
});

test('el corte se detecta una vez y no se confunde con movimiento', () => {
  nearAll(metrics.video.cuts.map((c) => c.t_ms), [5000], 2, 'corte');
});

test('ángulos, repeticiones, mano y parpadeos', () => {
  const elbow = metrics.body.joints.find((j) => j.name === 'Codo derecho');
  near(elbow.min_deg, 60, 2);
  near(elbow.max_deg, 160, 2);
  assert.equal(elbow.repetitions, REPS);
  assert.equal(metrics.body.joints.length, 1);
  const [hand] = metrics.body.hands;
  assert.equal(hand.side, 'derecha');
  near(hand.speed_median_px_s, HAND_SPEED, 1);
  nearAll(metrics.body.face.blinks.map((b) => b.t_ms), BLINKS, 40, 'parpadeo');
  assert.equal(metrics.body.face.eyes_closed.length, 1);
  assert.equal(metrics.body.face.blinks_per_minute, null);
});

test('sensores, recorrido y nube', () => {
  nearAll(metrics.phone.jolts.map((j) => j.t_ms), JOLTS, 15, 'sacudida');
  near(metrics.phone.rates_hz.accel, 100, 0.1);
  near(metrics.phone.gyro_median_deg_s, 28.65, 0.01);
  near(metrics.path.length_m, 3, 0.01);
  assert.equal(metrics.cloud.points, 200);
});

test('hojas y espectrograma existen, son imágenes y están limitadas', async () => {
  assert.ok(metrics.sheets.length >= 1 && metrics.sheets.length <= 2);
  for (const name of [...metrics.sheets, metrics.spectrogram]) {
    const info = await probe(file(name));
    assert.ok(info.width > 300 && info.width <= 1600 && info.height <= 1600, `${name} ${info.width}x${info.height}`);
  }
  assert.ok(!metrics.warnings.some((w) => /meta\.json|completo/.test(w)), metrics.warnings.join());
});

test('frames: tiempos reales, recorte y errores claros', () => {
  const r = cli(['frames', ID, '--at', '2000', '--window', '400', '--fps', '10', '--crop', '0.2,0.3,0.4,0.4']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^4 cuadros, de 1800 a 2100 ms/);
  assert.match(cli(['frames', ID, '--at', '99999']).out, /--at debe estar entre/);
  assert.match(cli(['frames', ID, '--at', '10', '--crop', '0.8,0,0.5,1']).out, /--crop/);
  assert.equal(cli(['frames', 'cap_../..', '--at', '1']).code, 2);
  assert.equal(cli(['nada', ID]).code, 2);
});

test('verify acepta un resultado correcto y rechaza cada falsedad', async () => {
  const elbow = metrics.series.find((s) => s.name === 'Codo derecho');
  const good = () => ({
    schema: 1, summary: 'Cuatro golpes. No se puede saber si la persona miente.',
    claims: [
      { id: 'c1', text: 'Hay 4 golpes', origin: 'medido', confidence: 0.95, evidence: [{ t_ms: 1000, file: 'video.mp4', note: 'metrics.audio.hit_count=4' }] },
      { id: 'c2', text: 'El codo sube 5 veces', origin: 'estimado', confidence: 0.8, evidence: [{ t_ms: 600, file: 'track.jsonl', note: 'metrics.body.joints.0.repetitions=5; metrics.video.fps_real=29±0.5' }] },
      { id: 'c3', text: 'No se distingue la marca', origin: 'no_concluyente', confidence: 0.2, evidence: [] },
    ],
    overlays: [
      { type: 'box', t0_ms: 0, t1_ms: 5000, x: 0.1, y: 0.4, w: 0.3, h: 0.2, label: 'cuadrado', confidence: 0.9 },
      { type: 'path', t0_ms: 0, t1_ms: 1000, pts: [[0, 0.1, 0.5], [1000, 0.2, 0.5]], label: 'ruta' },
      { type: 'text', t0_ms: 0, t1_ms: 1000, x: 0.5, y: 0.5, label: 'inicio' },
    ],
    series: [{ name: 'Codo derecho', unit: '°', origin: 'estimado', pts: elbow.pts.slice(0, 60) }],
    objects3d: [{ label: 'mesa', kind: 'box', p: [1.5, 0.7, 2.3], size: [1, 0.2, 0.8], q: [0, 0, 0, 1], origin: 'estimado' }],
  });
  const run = async (value) => {
    await fs.writeFile(file('result.json'), typeof value === 'string' ? value : JSON.stringify(value));
    return cli(['verify', ID]);
  };
  const ok = await run(good());
  assert.equal(ok.code, 0, ok.out);

  const lies = {
    'sin evidencia de sensor o de píxel': (r) => { r.claims[0].evidence[0].file = 'track.jsonl'; },
    'fuera de la grabación': (r) => { r.claims[0].evidence[0].t_ms = 60_000; },
    'no existe en el paquete': (r) => { r.claims[0].evidence[0].file = 'kf_7.jpg'; },
    'fuera de 0\\.\\.1': (r) => { r.claims[0].confidence = 1.4; },
    'pero vale 4': (r) => { r.claims[0].evidence[0].note = 'metrics.audio.hit_count=6'; },
    'no existe o no es un número': (r) => { r.claims[0].evidence[0].note = 'metrics.audio.risas=6'; },
    'afirma algo sin evidencia': (r) => { r.claims[1].evidence = []; },
    'origin "seguro" no válido': (r) => { r.claims[1].origin = 'seguro'; },
    'id vacío o repetido': (r) => { r.claims[1].id = 'c1'; },
    'veredicto': (r) => { r.claims[1].text = 'La persona mintió al hablar'; },
    'PIN': (r) => { r.claims[1].text = 'El PIN es 1234'; },
    'se sale de la imagen': (r) => { r.overlays[0].x = 0.9; },
    'orden de tiempo': (r) => { r.overlays[1].pts.reverse(); },
    '1 de 60 puntos no coinciden': (r) => { r.series[0].pts = r.series[0].pts.with(3, [r.series[0].pts[3][0], 12]); },
    'metrics.json la da como "estimado"': (r) => { r.series[0].origin = 'medido'; },
    'pero no existe en metrics.json': (r) => { Object.assign(r.series[0], { name: 'Pulso', origin: 'medido' }); },
    'puntos de la nube caen dentro': (r) => { r.objects3d[0].p = [9, 9, 9]; },
    'cuaternión': (r) => { r.objects3d[0].q = [1, 1, 0, 0]; },
  };
  for (const [message, spoil] of Object.entries(lies)) {
    const value = good();
    spoil(value);
    const r = await run(value);
    assert.equal(r.code, 1, `${message}\n${r.out}`);
    assert.match(r.out, new RegExp(message), r.out);
  }
  assert.equal((await run('{')).code, 1);

  await run(good());
  const sensors = await fs.readFile(file('sensors.jsonl'));
  await fs.appendFile(file('sensors.jsonl'), '\n');
  assert.match(cli(['verify', ID]).out, /sensors\.jsonl cambió después de prepare/);
  await fs.writeFile(file('sensors.jsonl'), sensors);
});

test('transcribe sin whisper lo dice y no falla en silencio', async () => {
  const empty = path.join(capture.root, 'vacio');
  await fs.mkdir(empty);
  const r = cli(['transcribe', ID], { PATH: empty, Path: empty });
  assert.equal(r.code, 3, r.out);
  assert.match(r.out, /No hay whisper/);
});

test('audio: pausas medidas, y ninguna inventada con ruido constante', () => {
  const rate = 16_000;
  const tone = (on) => Int16Array.from({ length: rate * 4 }, (_, i) => (on(i / rate) ? 9000 : 6) * Math.sin(i * 0.3));
  const a = analyzeSamples(tone((t) => t < 1 || (t >= 1.8 && t < 3) || t >= 3.2), rate).metrics;
  assert.equal(a.pause_count, 1);
  near(a.pauses[0].t0_ms, 1000, 25);
  near(a.pauses[0].t1_ms, 1800, 25);
  const flat = analyzeSamples(tone(() => true), rate).metrics;
  assert.deepEqual([flat.pauses_measurable, flat.pause_count, flat.hit_count], [false, 0, 0]);
  assert.equal(analyzeSamples(new Int16Array(rate), rate).metrics.onset_count, 0);
});

test('funciones puras', () => {
  near(angle([0, 0], [0, 1], [1, 1], 100, 100), 90, 1e-9);
  near(angle([0, 0], [0.5, 0.5], [1, 0], 200, 100), 126.87, 0.01);
  const still = Array.from({ length: 100 }, (_, i) => ({ t: i * 33, v: 90 + 5 * Math.sin(i / 3) }));
  assert.equal(repetitions(still).count, 0);
  assert.equal(blinks([0, 1, 2].map((i) => ({ t: i * 33, v: 0.9 }))).blinks.length, 0);
  const box = { p: [1, 0, 0], size: [2, 0.2, 0.2], q: [0, Math.SQRT1_2, 0, Math.SQRT1_2] }; // 90° sobre Y: el largo queda en Z
  assert.equal(insideBox([1, 0, 0.9], box, 0), true);
  assert.equal(insideBox([1.9, 0, 0], box, 0), false);
  const rows = Array.from({ length: 300 }, (_, i) => ({ t: i * 33, sharpness: i % 7 }));
  const chosen = chooseFrames(rows, [{ t: 5000, tag: 'CORTE', score: 1 }, ...Array.from({ length: 50 }, (_, i) => ({ t: i * 190, tag: 'GOLPE', score: i }))], 24);
  assert.ok(chosen.length <= 24 && chosen.length > 16);
  assert.ok(chosen.some((c) => c.tag === 'CORTE'));
  assert.ok(layout(12, 1080, 1920).tile.w > 200);
});
