import assert from 'node:assert/strict';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import tls from 'node:tls';
import { WebSocket } from 'ws';
import { startServer } from '../app.js';
import { HttpError } from '../http-util.js';
import { rankHosts } from '../net.js';

const ID = 'cap_20260102_030405';
let dir;
let server;
let panel;
let free = 1e12;
let launcher = 'no-existe.exe';
let readText = async () => 'hola';

const captures = (...p) => path.join(dir, 'captures', ...p);
const exists = (file) => fs.access(file).then(() => true, () => false);
const meta = (id, extra = {}) => JSON.stringify({ schema: 1, id, mode: 'video', question: '', ...extra });

function request(lib, options, body) {
  return new Promise((resolve, reject) => {
    const req = lib.request(options, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const phone = (method, url, body = '', headers = {}) => request(https, {
  host: '127.0.0.1', port: server.phonePort, method, path: url, rejectUnauthorized: false, agent: false,
  headers: { Authorization: `Bearer ${server.identity.token}`, 'Content-Length': Buffer.byteLength(body), ...headers },
}, body);
const local = (method, url, { headers = {}, body } = {}) => request(http, {
  host: '127.0.0.1', port: server.panelPort, method, path: url, agent: false,
  headers: { Host: panel, ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }), ...headers },
}, body);
const change = (method, url, value) => local(method, url, {
  headers: { Origin: `http://${panel}`, 'Content-Type': 'application/json' }, body: JSON.stringify(value ?? {}),
});
const uploadCapture = async (id, video = Buffer.from('0123456789')) => {
  assert.equal((await phone('PUT', `/captures/${id}/video.mp4`, video)).status, 200);
  assert.equal((await phone('PUT', `/captures/${id}/meta.json`, meta(id))).status, 200);
};
async function upgradeStatus(url, options) {
  const ws = new WebSocket(url, options);
  ws.on('error', () => {});
  return Promise.race([
    once(ws, 'open').then(() => { ws.terminate(); return 101; }),
    once(ws, 'unexpected-response').then(([, res]) => { ws.terminate(); return res.statusCode; }),
  ]);
}
function inbox(ws) {
  const items = [];
  const waiting = [];
  ws.on('message', (data, binary) => {
    items.push(binary ? data : JSON.parse(data));
    waiting.splice(0).forEach((f) => f());
  });
  return async (match) => {
    for (;;) {
      const i = items.findIndex(match);
      if (i >= 0) return items.splice(i, 1)[0];
      await new Promise((r) => waiting.push(r));
    }
  };
}

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cameraia-srv-'));
  await fs.mkdir(path.join(dir, 'public'));
  await fs.writeFile(path.join(dir, 'public', 'index.html'), '<h1>panel</h1>');
  await fs.writeFile(path.join(dir, 'secreto.txt'), 'no');
  await fs.mkdir(path.join(dir, 'mediapipe', 'wasm'), { recursive: true });
  await fs.mkdir(path.join(dir, 'models'));
  await fs.writeFile(path.join(dir, 'mediapipe', 'vision_bundle.mjs'), 'export {}');
  await fs.writeFile(path.join(dir, 'mediapipe', 'package.json'), '{}');
  await fs.writeFile(path.join(dir, 'mediapipe', 'wasm', 'vision_wasm_internal.wasm'), 'wasm');
  await fs.writeFile(path.join(dir, 'models', 'hand_landmarker.task'), 'modelo');
  await fs.writeFile(path.join(dir, 'models', 'otro.task'), 'modelo');
  server = await startServer({
    panelPort: 0, phonePort: 0, phoneBind: '127.0.0.1', host: '192.168.1.50',
    capturesDir: captures(), certsDir: path.join(dir, 'certs'), publicDir: path.join(dir, 'public'),
    threeDir: path.resolve(import.meta.dirname, '../../node_modules/three/build'),
    maxFileBytes: 1_000_000, reserveBytes: 1000, freeBytes: async () => free,
    get launcher() { return launcher; },
    readText: (png) => readText(png),
    mediapipeDir: path.join(dir, 'mediapipe'), modelsDir: path.join(dir, 'models'),
  });
  panel = `127.0.0.1:${server.panelPort}`;
});
after(async () => {
  await server?.close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('el celular necesita el token exacto', async () => {
  for (const Authorization of ['', 'Bearer ', 'Bearer x', `Bearer ${server.identity.token}x`, server.identity.token]) {
    const res = await phone('PUT', `/captures/${ID}/meta.json`, '{}', { Authorization });
    assert.equal(res.status, 401, Authorization);
  }
  assert.equal(await exists(captures(ID)), false);
  const url = `wss://127.0.0.1:${server.phonePort}/live`;
  assert.equal(await upgradeStatus(url, { rejectUnauthorized: false }), 401);
});

test('el puerto del celular no sirve panel, API ni descargas', async () => {
  for (const url of ['/', '/index.html', '/api/captures', '/api/pairing', '/vendor/three.module.js']) {
    assert.equal((await phone('GET', url)).status, 404, url);
  }
  assert.equal((await phone('GET', `/captures/${ID}/meta.json`)).status, 405);
});

test('la huella del QR es la del certificado que se presenta', async () => {
  const socket = tls.connect({ host: '127.0.0.1', port: server.phonePort, rejectUnauthorized: false });
  await once(socket, 'secureConnect');
  const { raw } = socket.getPeerCertificate();
  socket.destroy();
  assert.equal(createHash('sha256').update(raw).digest('hex'), server.identity.fp);
  assert.ok(new X509Certificate(raw).validTo);
  const res = await local('GET', '/api/pairing');
  const body = JSON.parse(res.body);
  assert.deepEqual([body.host, body.port, body.connected], ['192.168.1.50', server.phonePort, false]);
  assert.match(body.qr_svg, /^<svg/);
});

test('subida, completar, listar, pregunta, no sobrescribir y borrar', async () => {
  const id = 'cap_20260102_000001';
  assert.equal((await phone('POST', `/captures/${id}/complete`)).status, 404);
  await uploadCapture(id);
  assert.equal((await phone('POST', `/captures/${id}/complete`)).status, 200);
  const again = await phone('PUT', `/captures/${id}/video.mp4`, 'otro');
  assert.equal(again.status, 409);
  assert.equal(JSON.parse(again.body).code, 'already_complete');

  const asked = await change('PUT', `/api/captures/${id}/question`, { question: '¿Cuántos golpes?' });
  assert.equal(asked.status, 200, asked.body.toString());
  assert.equal((await change('PUT', `/api/captures/${id}/question`, { question: 7 })).status, 400);
  const item = JSON.parse((await local('GET', '/api/captures')).body).find((c) => c.id === id);
  assert.deepEqual([item.complete, item.has_result, item.files], [true, false, ['meta.json', 'video.mp4']]);
  assert.equal(item.meta.question, '¿Cuántos golpes?');

  assert.equal((await change('DELETE', `/api/captures/${id}`)).status, 200);
  assert.equal(await exists(captures(id)), false);
});

test('completar exige los archivos del modo', async () => {
  const id = 'cap_20260102_000002';
  await phone('PUT', `/captures/${id}/meta.json`, meta(id));
  assert.equal((await phone('POST', `/captures/${id}/complete`)).status, 409);
  await phone('PUT', `/captures/${id}/meta.json`, meta(id, { mode: 'scan' }));
  await phone('PUT', `/captures/${id}/path.jsonl`, '');
  assert.equal((await phone('POST', `/captures/${id}/complete`)).status, 200);
});

test('traversal y nombres fuera de la lista', async () => {
  const names = ['..%2f..%2fsecreto.txt', '..%5csecreto.txt', 'x.exe', 'result.json', 'metrics.json', 'kf_1.jpg.exe', '.complete', 'video.mp4%00.jpg', 'VIDEO.MP4'];
  for (const name of names) assert.equal((await phone('PUT', `/captures/${ID}/${name}`, 'x')).status, 400, name);
  for (const id of ['..', '%2e%2e', 'cap_1', `${ID}x`, 'cap_20260102_030405%0a']) {
    assert.ok([400, 404].includes((await phone('PUT', `/captures/${id}/meta.json`, 'x')).status), id);
  }
  const reads = ['/../secreto.txt', '/%2e%2e/secreto.txt', '/..%2fsecreto.txt', '/..%5csecreto.txt', `/captures/${ID}/..%2f..%2fsecreto.txt`, '/captures/../certs/token', '/C:%5cWindows%5cwin.ini', '/C:/Windows/win.ini'];
  for (const url of reads) assert.ok([400, 404].includes((await local('GET', url)).status), url);
  assert.deepEqual((await fs.readdir(dir)).sort(), ['captures', 'certs', 'mediapipe', 'models', 'public', 'secreto.txt']);
});

test('Range', async () => {
  const id = 'cap_20260102_000003';
  await uploadCapture(id);
  const get = (Range) => local('GET', `/captures/${id}/video.mp4`, { headers: Range ? { Range } : {} });
  const cases = [
    [undefined, 200, '0123456789', undefined],
    ['bytes=2-4', 206, '234', 'bytes 2-4/10'],
    ['bytes=7-', 206, '789', 'bytes 7-9/10'],
    ['bytes=-3', 206, '789', 'bytes 7-9/10'],
    ['bytes=5-999', 206, '56789', 'bytes 5-9/10'],
    ['bytes=10-', 416, '', 'bytes */10'],
    ['bytes=0-1,3-4', 200, '0123456789', undefined],
  ];
  for (const [range, status, body, contentRange] of cases) {
    const res = await get(range);
    assert.deepEqual([res.status, res.body.toString(), res.headers['content-range']], [status, body, contentRange], range);
  }
});

test('una subida cortada no deja restos ni archivo final', async () => {
  const id = 'cap_20260102_000004';
  const req = https.request({
    host: '127.0.0.1', port: server.phonePort, method: 'PUT', path: `/captures/${id}/video.mp4`,
    rejectUnauthorized: false, agent: false,
    headers: { Authorization: `Bearer ${server.identity.token}`, 'Content-Length': 5000 },
  });
  req.on('error', () => {});
  req.write('a'.repeat(1000));
  for (let i = 0; i < 100 && !(await fs.readdir(captures(id)).catch(() => [])).length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.match((await fs.readdir(captures(id)))[0], /\.part$/);
  req.destroy();
  for (let i = 0; i < 100 && await exists(captures(id)); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(await exists(captures(id)), false);
});

test('límites de tamaño y de disco, también con Expect: 100-continue', async () => {
  const id = 'cap_20260102_000005';
  const headers = { Authorization: `Bearer ${server.identity.token}`, 'Content-Length': 2_000_000, Expect: '100-continue' };
  const status = await new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port: server.phonePort, method: 'PUT', path: `/captures/${id}/video.mp4`, rejectUnauthorized: false, agent: false, headers });
    req.on('continue', () => reject(new Error('el servidor pidió el cuerpo')));
    req.on('response', (res) => { resolve(res.statusCode); req.destroy(); });
    req.on('error', () => {});
    req.flushHeaders();
  });
  assert.equal(status, 413);
  free = 1500;
  assert.equal((await phone('PUT', `/captures/${id}/video.mp4`, 'a'.repeat(600))).status, 507);
  free = 1e12;
  assert.equal((await phone('PUT', `/captures/${id}/video.mp4`, 'abc', { Expect: '100-continue' })).status, 200);
});

test('panel: Host, Origin y cabeceras', async () => {
  const home = await local('GET', '/');
  assert.equal(home.status, 200);
  assert.match(home.headers['content-security-policy'], /default-src 'none'.*img-src 'self' data: blob:/);
  // Los modelos necesitan compilar WebAssembly. Ninguna otra excepción: ni código en línea ni eval.
  assert.doesNotMatch(home.headers['content-security-policy'].replace("script-src 'self' 'wasm-unsafe-eval';", ''), /unsafe/);
  assert.equal((await local('GET', '/api/captures', { headers: { Host: 'malo.example' } })).status, 421);
  assert.equal((await local('GET', '/api/captures', { headers: { Origin: 'http://malo.example' } })).status, 403);
  assert.equal((await local('GET', '/api/pairing', { headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors' } })).status, 403);
  const json = { 'Content-Type': 'application/json' };
  const body = '{"action":"snapshot"}';
  assert.equal((await local('POST', '/api/command', { headers: json, body })).status, 403);
  assert.equal((await local('POST', '/api/command', { headers: { ...json, Origin: 'null' }, body })).status, 403);
  assert.equal((await local('POST', '/api/command', { headers: { Origin: `http://${panel}`, 'Content-Type': 'text/plain' }, body })).status, 415);
  assert.equal((await change('POST', '/api/command', { action: 'snapshot' })).status, 409);
  assert.equal((await change('POST', '/api/command', { action: 'rm' })).status, 400);
  assert.equal(await upgradeStatus(`ws://${panel}/panel`, {}), 403);
  assert.equal(await upgradeStatus(`ws://${panel}/panel`, { origin: 'http://malo.example' }), 403);
  assert.equal(await upgradeStatus(`ws://${panel}/panel`, { origin: `http://${panel}` }), 101);
});

test('modelos y MediaPipe: solo los archivos de la lista', async () => {
  const types = [
    ['/vendor/mediapipe/vision_bundle.mjs', 'text/javascript; charset=utf-8'],
    ['/vendor/mediapipe/wasm/vision_wasm_internal.wasm', 'application/wasm'],
    ['/models/hand_landmarker.task', 'application/octet-stream'],
  ];
  for (const [url, type] of types) {
    const res = await local('GET', url);
    assert.deepEqual([res.status, res.headers['content-type']], [200, type], url);
  }
  for (const url of ['/vendor/mediapipe/package.json', '/vendor/mediapipe/wasm', '/vendor/mediapipe', '/models/otro.task', '/models', '/models/hand_landmarker.task/x']) {
    assert.equal((await local('GET', url)).status, 404, url);
  }
});

test('three se sirve desde /vendor y nada más', async () => {
  for (const f of ['three.module.js', 'three.core.js']) {
    const res = await local('GET', `/vendor/${f}`);
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /javascript/);
  }
  assert.equal((await local('GET', '/vendor/three.cjs')).status, 404);
});

const openPanel = () => new WebSocket(`ws://${panel}/panel`, { origin: `http://${panel}` });
const openPhone = () => new WebSocket(`wss://127.0.0.1:${server.phonePort}/live`, {
  rejectUnauthorized: false, headers: { Authorization: `Bearer ${server.identity.token}` },
});
const type = (name) => (m) => m.type === name;
/** Cuadro H.264 mínimo: cabecera del contrato y un NAL con código de inicio. */
function h264(tNs, key, size = 8) {
  const data = Buffer.alloc(16 + size);
  data[0] = 1;
  data[1] = key ? 1 : 0;
  data[2] = 1;
  data.writeBigInt64BE(tNs, 4);
  data.writeUInt32BE(9000, 12);
  data.set([0, 0, 0, 1, key ? 0x67 : 0x41], 16);
  return data;
}

test('en vivo: reenvío de cuadros, JSON, órdenes y avisos', { timeout: 10_000 }, async () => {
  const view = openPanel();
  const next = inbox(view);
  assert.equal((await next(type('connection'))).connected, false);

  const live = openPhone();
  const orders = inbox(live);
  await once(live, 'open');
  assert.equal((await next(type('connection'))).connected, true);
  live.send(JSON.stringify({ type: 'hello', schema: 2, device: 'Prueba', app: '2.0' }));
  assert.deepEqual(await next(type('connection')), { type: 'connection', connected: true, device: 'Prueba', app: '2.0' });

  live.send(Buffer.from('basura sin cabecera JPEG'));
  live.send(JSON.stringify({ type: 'captures_changed', falso: true }));
  const frame = Buffer.concat([Buffer.alloc(8), Buffer.from([0xff, 0xd8, 1, 2, 3])]);
  frame.writeBigUInt64BE(123456789n);
  live.send(frame);
  live.send(JSON.stringify({ type: 'status', mode: 'camera', recording: false }));
  assert.deepEqual(await next(Buffer.isBuffer), frame);
  assert.equal((await orders(type('ack'))).t_ns, 123456789);
  assert.equal((await next(type('status'))).mode, 'camera');

  assert.equal((await change('POST', '/api/command', { action: 'record_start' })).status, 200);
  assert.deepEqual(await orders(type('command')), { type: 'command', action: 'record_start' });
  assert.equal((await change('POST', '/api/command', { action: 'torch', value: false })).status, 200);
  assert.deepEqual(await orders(type('command')), { type: 'command', action: 'torch', value: false });
  const wrong = [['torch', 1], ['torch', undefined], ['zoom', '2'], ['zoom', 0], ['record_start', true], ['question', 'a'.repeat(2001)], ['track', undefined], ['toString', undefined]];
  for (const [action, value] of wrong) {
    assert.equal((await change('POST', '/api/command', { action, value })).status, 400, `${action} ${value}`);
  }

  const late = openPanel(); // un panel que se abre después recibe el último estado
  const lateNext = inbox(late);
  assert.equal((await lateNext(type('connection'))).app, '2.0');
  assert.equal((await lateNext(type('status'))).mode, 'camera');
  late.terminate();

  const id = 'cap_20260102_000006';
  await uploadCapture(id);
  assert.equal((await next(type('captures_changed'))).falso, undefined);
  await fs.writeFile(captures(id, 'result.json'), '{}');
  assert.equal((await next(type('result_changed'))).id, id);

  live.send(JSON.stringify({ type: 'hello', device: 'Vieja', app: 'x' }));
  assert.equal((await next((m) => m.device === 'Vieja')).app, null);
  live.terminate();
  assert.equal((await next((m) => m.type === 'connection' && !m.connected)).device, null);
  view.terminate();
});

test('en vivo: H.264 empieza en un cuadro clave y se confirma con el tiempo exacto', { timeout: 10_000 }, async () => {
  const live = openPhone();
  const orders = inbox(live);
  await once(live, 'open');
  const view = openPanel();
  const next = inbox(view);
  await orders(type('keyframe')); // lo pide el servidor al abrirse el panel

  const big = 9_007_199_254_740_993n; // no cabe en un número de JavaScript
  const raw = new Promise((resolve) => {
    live.on('message', (data) => { if (data.toString().includes('"ack"')) resolve(data.toString()); });
  });
  live.send(h264(big, false));
  assert.equal(await raw, `{"type":"ack","t_ns":${big}}`);
  live.send(h264(20n, true));
  live.send(h264(30n, false));
  assert.equal((await next(Buffer.isBuffer)).readBigInt64BE(4), 20n);
  assert.equal((await next(Buffer.isBuffer)).readBigInt64BE(4), 30n);

  const broken = [h264(40n, true), h264(40n, true), h264(40n, true), h264(40n, true).subarray(0, 18), h264(-1n, true)];
  broken[0][1] = 2;
  broken[1][2] = 4;
  broken[2][19] = 7;
  for (const data of broken) live.send(data);
  live.send(h264(50n, false));
  assert.equal((await next(Buffer.isBuffer)).readBigInt64BE(4), 50n);

  view.send('{"type":"keyframe"}'); // el decodificador se reinició: nada hasta el siguiente cuadro clave
  await orders(type('keyframe'));
  live.send(h264(60n, false));
  live.send(h264(70n, true));
  assert.equal((await next(Buffer.isBuffer)).readBigInt64BE(4), 70n);
  live.terminate();
  view.terminate();
});

test('en vivo: a un panel atrasado se le salta hasta un cuadro clave', { timeout: 20_000 }, async () => {
  const live = openPhone();
  const orders = inbox(live);
  await once(live, 'open');
  const view = openPanel();
  const got = [];
  view.on('message', (data, binary) => { if (binary) got.push({ t: data.readBigInt64BE(4), key: data[1] === 1 }); });
  await orders(type('keyframe'));
  live.send(h264(0n, true));
  while (!got.length) await new Promise((r) => setTimeout(r, 10));
  view.pause();
  const total = 200;
  for (let i = 1; i <= total; i++) {
    live.send(h264(BigInt(i), false, 200_000));
    await orders(type('ack'));
  }
  await orders(type('keyframe'));
  view.resume();
  await new Promise((r) => setTimeout(r, 500));
  live.send(h264(1000n, true));
  live.send(h264(1001n, false));
  while (got.at(-1).t !== 1001n) await new Promise((r) => setTimeout(r, 10));
  assert.ok(got.length < total, `llegaron ${got.length}`);
  for (let i = 1; i < got.length; i++) assert.ok(got[i].key || got[i].t === got[i - 1].t + 1n, `cuadro suelto ${got[i].t}`);
  live.terminate();
  view.terminate();
});

test('en vivo: el reloj usa la respuesta más rápida y empieza de cero en cada conexión', { timeout: 20_000 }, async () => {
  const view = openPanel();
  const next = inbox(view);
  for (const [ahead, slow] of [[5000, 60], [90_000, 0]]) {
    const live = openPhone();
    const orders = inbox(live);
    await once(live, 'open');
    const phoneNs = () => Math.round((Date.now() - ahead) * 1e6);
    const first = await orders(type('ping'));
    if (slow) await new Promise((r) => setTimeout(r, slow)); // respuesta lenta: la estimación sale corrida
    live.send(JSON.stringify({ type: 'pong', t: first.t, phone_ns: phoneNs() }));
    let clock = await next(type('clock'));
    live.send(JSON.stringify({ type: 'pong', t: 'x', phone_ns: 1 }));
    if (slow) {
      assert.ok(clock.rtt_ms >= slow - 5);
      const second = await orders(type('ping'));
      live.send(JSON.stringify({ type: 'pong', t: second.t, phone_ns: phoneNs() }));
      clock = await next(type('clock'));
    }
    assert.ok(clock.rtt_ms < 50, `${clock.rtt_ms} ms`);
    assert.ok(Math.abs(clock.offset_ms - ahead) < 30, `${clock.offset_ms} ms`);
    live.terminate();
    await next((m) => m.type === 'connection' && !m.connected);
  }
  view.terminate();
});

test('el esqueleto de la PC se guarda una vez y no pisa el del celular', async () => {
  const id = 'cap_20260102_000007';
  const put = (body, headers = {}) => local('PUT', `/api/captures/${id}/track`, {
    headers: { Origin: `http://${panel}`, 'Content-Type': 'application/x-ndjson', ...headers }, body,
  });
  assert.equal((await put('{}\n')).status, 404);
  assert.equal(await exists(captures(id)), false);
  await uploadCapture(id);
  assert.equal((await phone('POST', `/captures/${id}/complete`)).status, 200);
  assert.equal((await put('{}\n', { Origin: 'http://malo.example' })).status, 403);
  assert.equal((await put('a', { 'Content-Length': 1_000_001 })).status, 413);
  assert.equal((await put('{"t_ns":1}\n')).status, 200);
  assert.equal(await fs.readFile(captures(id, 'track.jsonl'), 'utf8'), '{"t_ns":1}\n');
  assert.equal((await put('{"t_ns":2}\n')).status, 409);
  assert.equal(await fs.readFile(captures(id, 'track.jsonl'), 'utf8'), '{"t_ns":1}\n');
});

test('lectura de texto: solo PNG y con el error del lector', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
  const send = (body, headers = {}) => local('POST', '/api/ocr', { headers: { Origin: `http://${panel}`, 'Content-Type': 'image/png', ...headers }, body });
  const res = await send(png);
  assert.deepEqual([res.status, JSON.parse(res.body)], [200, { text: 'hola' }]);
  assert.equal((await send('no es un png')).status, 400);
  assert.equal((await send(png, { 'Content-Type': 'image/jpeg' })).status, 415);
  assert.equal((await send(png, { Origin: 'http://malo.example' })).status, 403);
  readText = async () => { throw new HttpError(503, 'Sin idioma'); };
  assert.equal((await send(png)).status, 503);
});

test('elección de IP: evita adaptadores virtuales', () => {
  const ip = (address, mac = 'aa:bb:cc:dd:ee:ff') => [{ address, mac, family: 'IPv4', internal: false }];
  const interfaces = {
    'vEthernet (WSL)': ip('172.20.0.1', '00:15:5d:00:00:01'),
    'Ethernet 3': ip('192.168.56.1', '0a:00:27:00:00:05'),
    Tailscale: ip('100.90.1.2'),
    'Wi-Fi': ip('192.168.0.17'),
    'Ethernet 2': ip('169.254.10.1'),
    Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
  };
  assert.equal(rankHosts(interfaces)[0].address, '192.168.0.17');
  assert.equal(rankHosts(interfaces, '100.90.1.2')[0].address, '192.168.0.17');
  assert.equal(rankHosts({}).length, 0);
});

test('abrir Claude: solo desde el panel y con un error que se entienda', async () => {
  const foreign = await local('POST', '/api/claude', { headers: { Origin: 'http://otro.example' }, body: '{}' });
  assert.equal(foreign.status, 403);
  assert.equal((await local('POST', '/api/claude', { body: '{}' })).status, 403);
  const missing = await change('POST', '/api/claude');
  assert.equal(missing.status, 501);
  assert.match(JSON.parse(missing.body).error, /cameraIA\.exe/);
  launcher = process.execPath; // node no conoce --claude: termina con un código que no es de los nuestros
  assert.equal((await change('POST', '/api/claude')).status, 502);
});
