// Celular simulado para probar y medir el enlace sin un teléfono. Habla el contrato de docs/ARQUITECTURA.md:
// manda H.264 en tiempo real desde un video, respeta los `ack`, atiende las órdenes y sube lo que graba.
//
//   node test-tools/celular.js <video> [--host 127.0.0.1] [--port 8443] [--certs .certs] [--fps 30] [--mbps 6]
//                              [--encoder libx264] [--jpeg] [--ancho] [--vieja] [--segundos 60]
//
// --jpeg usa el formato de respaldo, --ancho manda la imagen apaisada, --vieja se presenta como la app anterior.
// Se identifica siempre como "Celular simulado". No muestra el token ni la huella.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { WebSocket } from 'ws';

const { values: opt, positionals: [input] } = parseArgs({
  allowPositionals: true,
  options: {
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: process.env.CAMERAIA_PHONE_PORT ?? '8443' },
    certs: { type: 'string', default: path.resolve(import.meta.dirname, '../.certs') },
    fps: { type: 'string', default: '30' },
    mbps: { type: 'string', default: '6' },
    encoder: { type: 'string', default: 'libx264' },
    jpeg: { type: 'boolean', default: false },
    ancho: { type: 'boolean', default: false },
    vieja: { type: 'boolean', default: false },
    segundos: { type: 'string', default: '0' },
  },
});
if (!input) {
  console.error('Falta el video de entrada: node test-tools/celular.js <video>');
  process.exit(2);
}

const W = 1280;
const H = 720;
const FPS = Number(opt.fps);
const TURNS = opt.ancho ? 0 : 1;
const FRAME = W * H * 1.5;
/** Cuadros sin confirmar que se permiten antes de saltarse los nuevos. */
const WINDOW = 5;
const DEVICE = 'Celular simulado';

// El reloj de un celular cuenta desde que se encendió: aquí también empieza en un punto que la PC no conoce.
const bootOffset = BigInt(Math.floor(Math.random() * 1e6)) * 1_000_000_000n;
const nowNs = () => process.hrtime.bigint() + bootOffset;

const [ca, token] = await Promise.all(['cert.pem', 'token'].map((f) => fs.readFile(path.join(opt.certs, f), 'utf8')));
// Solo se acepta el certificado exacto de esta PC; el nombre no cuenta, igual que en la app.
const tls = { ca, checkServerIdentity: () => undefined, headers: { Authorization: `Bearer ${token.trim()}` } };

const children = new Set();
function ffmpeg(args) {
  const child = spawn('ffmpeg', ['-v', 'error', ...args], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  children.add(child);
  child.on('error', (e) => { console.error(`No se pudo usar ffmpeg: ${e.message}`); process.exit(1); });
  child.on('close', () => children.delete(child));
  child.stdin.on('error', () => {});
  return child;
}

// ---------- "Cámara": cuadros sin comprimir, uno por instante ----------

const box = TURNS ? [H, W] : [W, H];
const upright = `scale=${box[0]}:${box[1]}:force_original_aspect_ratio=increase,crop=${box[0]}:${box[1]}`;
const camera = ffmpeg(['-stream_loop', '-1', '-i', input, '-an', '-vf', `${upright}${TURNS ? ',transpose=2' : ''},fps=${FPS}`,
  '-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1']);
camera.on('close', () => { if (!closing) { console.error('El video de entrada terminó'); quit(1); } });

// ---------- Compresor ----------

let encoder = null;
let times = []; // instante de captura de cada cuadro que está dentro del compresor
let lastKeyAt = 0;

function startEncoder() {
  encoder?.kill();
  times = [];
  const rate = `${opt.mbps}M`;
  const x264 = opt.encoder === 'libx264' ? ['-preset', 'ultrafast', '-tune', 'zerolatency'] : [];
  const args = ['-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${W}x${H}`, '-r', String(FPS), '-i', 'pipe:0'];
  if (opt.jpeg) args.push('-vf', TURNS ? 'transpose=1' : 'null', '-c:v', 'mjpeg', '-q:v', '6', '-f', 'image2pipe', 'pipe:1');
  else {
    args.push('-c:v', opt.encoder, ...x264, '-b:v', rate, '-maxrate', rate, '-bufsize', `${opt.mbps / 4}M`, '-bf', '0', '-g', String(FPS * 2),
      '-flush_packets', '1', '-flvflags', 'no_duration_filesize', '-f', 'flv', 'pipe:1');
  }
  const mine = ffmpeg(args);
  encoder = mine;
  lastKeyAt = performance.now();
  let rest = Buffer.alloc(0);
  let header = true;
  let sets = null; // SPS y PPS, que FLV manda una sola vez aparte
  mine.stdout.on('data', (chunk) => {
    if (mine !== encoder) return;
    rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    if (opt.jpeg) {
      if (rest.at(-2) !== 0xff || rest.at(-1) !== 0xd9) return;
      sendFrame(rest, true);
      rest = Buffer.alloc(0);
      return;
    }
    // FLV dice dónde termina cada cuadro, así no hay que esperar al siguiente para saberlo.
    if (header && rest.length >= 13) {
      rest = rest.subarray(13);
      header = false;
    }
    while (!header && rest.length >= 15 && rest.length >= 15 + rest.readUIntBE(1, 3)) {
      const end = 15 + rest.readUIntBE(1, 3);
      const body = rest.subarray(11, end - 4);
      if (rest[0] === 9 && body[1] === 0) sets = parameterSets(body.subarray(5));
      if (rest[0] === 9 && body[1] === 1) {
        const key = body[0] >> 4 === 1;
        const data = annexB(body.subarray(5));
        sendFrame(key ? Buffer.concat([sets, data]) : data, key);
      }
      rest = rest.subarray(end);
    }
  });
}

const START = Buffer.from([0, 0, 0, 1]);

/** Cambia los largos de 4 bytes de cada NAL por códigos de inicio. */
function annexB(data) {
  const out = Buffer.from(data);
  for (let i = 0; i + 4 <= out.length;) {
    const size = out.readUInt32BE(i);
    START.copy(out, i);
    i += 4 + size;
  }
  return out;
}

/** SPS y PPS del registro avcC, en Annex B. */
function parameterSets(avcc) {
  const out = [];
  let at = 5;
  for (const mask of [31, 255]) {
    for (let n = avcc[at++] & mask; n > 0; n--) {
      const size = avcc.readUInt16BE(at);
      out.push(START, avcc.subarray(at + 2, at + 2 + size));
      at += 2 + size;
    }
  }
  return Buffer.from(Buffer.concat(out));
}

// ---------- Estado ----------

let socket = null;
let unacked = 0;
let acked = false;
let closing = false;
const count = { sent: 0, skipped: 0, keys: 0 };
const state = {
  type: 'status', mode: 'camera', recording: false, capture: null, lens: 'back', can_switch: true, has_torch: true, torch: false,
  zoom: 1, min_zoom: 1, max_zoom: 8, codec: opt.jpeg ? 'jpeg' : 'h264', width: W, height: H, fps: FPS, error: null, scan: null,
};
let recorded = null; // { id, startNs, frames, question }
let question = '';

const say = (message) => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); };
const status = (changes = {}) => say(Object.assign(state, changes));

function sendFrame(data, key) {
  const t = times.shift();
  if (t === undefined || socket?.readyState !== WebSocket.OPEN) return;
  if (opt.jpeg) {
    const head = Buffer.alloc(8);
    head.writeBigInt64BE(t);
    socket.send(Buffer.concat([head, data]));
  } else {
    const head = Buffer.alloc(16);
    head[0] = 1;
    head[1] = key ? 1 : 0;
    head[2] = TURNS;
    head.writeBigInt64BE(t, 4);
    head.writeUInt32BE(Number((nowNs() - t) / 1000n), 12);
    socket.send(Buffer.concat([head, data]));
    if (key) count.keys++;
    if (recorded && (key || recorded.frames.length)) {
      recorded.startNs ??= t;
      recorded.frames.push(Buffer.from(data));
    }
  }
  unacked++;
  count.sent++;
}

/** `tNs`: la hora en que el sensor habría tomado el cuadro, siempre pareja aunque aquí se atienda tarde. */
function capture(tNs) {
  const frame = camera.stdout.read(FRAME);
  if (!frame || state.mode === 'scan' || socket?.readyState !== WebSocket.OPEN) return;
  if (acked && unacked + times.length >= WINDOW) {
    count.skipped++;
    return;
  }
  times.push(tNs);
  encoder.stdin.write(frame);
}

// ---------- Grabar y subir ----------

function upload(method, url, body) {
  return new Promise((resolve, reject) => {
    const req = https.request({ ...tls, host: opt.host, port: opt.port, method, path: url, headers: { ...tls.headers, 'Content-Length': body.length } }, (res) => {
      res.resume();
      res.on('end', () => (res.statusCode === 200 ? resolve() : reject(new Error(`${url}: ${res.statusCode}`))));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function finish({ id, startNs, frames }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'celular-'));
  try {
    const raw = path.join(dir, 'video.h264');
    const mp4 = path.join(dir, 'video.mp4');
    await fs.writeFile(raw, Buffer.concat(frames));
    const mux = ffmpeg(['-y', '-r', String(FPS), ...(TURNS ? ['-display_rotation', '-90'] : []), '-i', raw, '-c', 'copy', mp4]);
    const code = await new Promise((resolve) => mux.on('close', resolve));
    if (code !== 0) throw new Error('ffmpeg no pudo armar el video');
    const meta = {
      schema: 1, id, mode: 'video', created_utc: new Date().toISOString(), video_start_ns: Number(startNs), duration_ms: frames.length * 1000 / FPS,
      width: box[0], height: box[1], fps: FPS, device: DEVICE, lens: state.lens, question, location_enabled: false,
    };
    await upload('PUT', `/captures/${id}/video.mp4`, await fs.readFile(mp4));
    await upload('PUT', `/captures/${id}/meta.json`, Buffer.from(JSON.stringify(meta)));
    await upload('POST', `/captures/${id}/complete`, Buffer.alloc(0));
    console.log(`Subida ${id}: ${frames.length} cuadros`);
  } catch (e) {
    console.error(`No se pudo subir ${id}: ${e.message}`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const captureId = () => {
  const d = new Date();
  const two = (v) => String(v).padStart(2, '0');
  return `cap_${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
};

const orders = {
  record_start() {
    if (recorded || opt.jpeg) return;
    recorded = { id: captureId(), startNs: null, frames: [] };
    startEncoder();
    status({ recording: true, capture: recorded.id });
  },
  record_stop() {
    if (!recorded) return;
    const done = recorded;
    recorded = null;
    status({ recording: false, capture: null });
    if (done.frames.length) finish(done);
  },
  snapshot() {},
  lens: () => status({ lens: state.lens === 'back' ? 'front' : 'back' }),
  torch: (value) => status({ torch: value }),
  zoom: (value) => status({ zoom: Math.min(Math.max(value, state.min_zoom), state.max_zoom) }),
  question: (value) => { question = value; },
  scan_start: () => status({ mode: 'scan', scan: { ready: true, tracking: true, points: 0, path_m: 0, message: 'Escaneo simulado: no hay datos reales' } }),
  scan_stop() {
    status({ mode: 'camera', scan: null });
    startEncoder();
  },
};

// ---------- Enlace ----------

function connect() {
  socket = new WebSocket(`wss://${opt.host}:${opt.port}/live`, tls);
  socket.on('open', () => {
    socket._socket.setNoDelay(true);
    unacked = 0;
    acked = false;
    say(opt.vieja ? { type: 'hello', device: DEVICE } : { type: 'hello', schema: 2, device: DEVICE, android: 'simulado', app: 'simulada' });
    startEncoder();
    status();
    console.log('Conectado');
  });
  socket.on('message', (raw) => {
    const message = JSON.parse(raw.toString('utf8'));
    if (message.type === 'ping') say({ type: 'pong', t: message.t, phone_ns: Number(nowNs()) });
    if (message.type === 'ack') {
      acked = true;
      unacked = Math.max(0, unacked - 1);
    }
    // El compresor de ffmpeg no acepta pedidos: se reinicia, y su primer cuadro es clave. Si acaba de empezar, ya viene uno.
    if (message.type === 'keyframe' && !opt.jpeg && performance.now() - lastKeyAt > 400) startEncoder();
    if (message.type === 'command') {
      console.log(`Orden: ${message.action}${message.value === undefined ? '' : ` ${message.value}`}`);
      orders[message.action]?.(message.value);
    }
  });
  socket.on('error', (e) => console.error(`Enlace: ${e.message}`));
  socket.on('close', () => { if (!closing) setTimeout(connect, 1000); });
}

function quit(code = 0) {
  closing = true;
  socket?.terminate();
  for (const child of children) child.kill();
  process.exit(code);
}

connect();
const started = performance.now();
const startedNs = nowNs();
let ticks = 0;
// Reloj propio: setInterval se atrasa y no daría la cadencia pedida.
setInterval(() => {
  const due = Math.floor((performance.now() - started) * FPS / 1000);
  if (due <= ticks) return;
  ticks = due;
  capture(startedNs + BigInt(Math.round(due * 1e9 / FPS)));
}, 2);
setInterval(() => {
  console.log(`${(count.sent / 5).toFixed(1)} FPS, ${count.skipped} saltados, ${count.keys} claves, ${unacked} sin confirmar`);
  count.sent = count.skipped = count.keys = 0;
  if (state.mode === 'scan') status({ scan: { ...state.scan, points: state.scan.points + 900, path_m: state.scan.path_m + 0.4 } });
}, 5000);
if (Number(opt.segundos) > 0) setTimeout(quit, Number(opt.segundos) * 1000);
process.on('SIGINT', () => quit());
process.on('SIGTERM', () => quit());
