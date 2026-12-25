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
import { rankHosts } from '../net.js';

const ID = 'cap_20260102_030405';
let dir;
let server;
let panel;
let free = 1e12;
let launcher = 'no-existe.exe';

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
  server = await startServer({
    panelPort: 0, phonePort: 0, phoneBind: '127.0.0.1', host: '192.168.1.50',
    capturesDir: captures(), certsDir: path.join(dir, 'certs'), publicDir: path.join(dir, 'public'),
    threeDir: path.resolve(import.meta.dirname, '../../node_modules/three/build'),
    maxFileBytes: 1_000_000, reserveBytes: 1000, freeBytes: async () => free,
    get launcher() { return launcher; },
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
  assert.deepEqual((await fs.readdir(dir)).sort(), ['captures', 'certs', 'public', 'secreto.txt']);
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
  assert.doesNotMatch(home.headers['content-security-policy'], /unsafe/);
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

test('three se sirve desde /vendor y nada más', async () => {
  for (const f of ['three.module.js', 'three.core.js']) {
    const res = await local('GET', `/vendor/${f}`);
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /javascript/);
  }
  assert.equal((await local('GET', '/vendor/three.cjs')).status, 404);
});

test('en vivo: reenvío de cuadros, JSON, órdenes y avisos', { timeout: 10_000 }, async () => {
  const view = new WebSocket(`ws://${panel}/panel`, { origin: `http://${panel}` });
  const next = inbox(view);
  assert.equal((await next((m) => m.type === 'connection')).connected, false);

  const live = new WebSocket(`wss://127.0.0.1:${server.phonePort}/live`, {
    rejectUnauthorized: false, headers: { Authorization: `Bearer ${server.identity.token}` },
  });
  const orders = inbox(live);
  await once(live, 'open');
  assert.equal((await next((m) => m.type === 'connection')).connected, true);
  live.send(JSON.stringify({ type: 'hello', device: 'Prueba' }));
  assert.equal((await next((m) => m.type === 'connection')).device, 'Prueba');

  live.send(Buffer.from('basura sin cabecera JPEG'));
  live.send(JSON.stringify({ type: 'captures_changed', falso: true }));
  const frame = Buffer.concat([Buffer.alloc(8), Buffer.from([0xff, 0xd8, 1, 2, 3])]);
  frame.writeBigUInt64BE(123456789n);
  live.send(frame);
  live.send(JSON.stringify({ type: 'track', t_ns: 5, hands: [] }));
  assert.deepEqual(await next(Buffer.isBuffer), frame);
  assert.equal((await next((m) => m.type === 'track')).t_ns, 5);

  assert.equal((await change('POST', '/api/command', { action: 'record_start' })).status, 200);
  assert.deepEqual(await orders(() => true), { type: 'command', action: 'record_start' });

  const id = 'cap_20260102_000006';
  await uploadCapture(id);
  assert.equal((await next((m) => m.type === 'captures_changed')).falso, undefined);
  await fs.writeFile(captures(id, 'result.json'), '{}');
  assert.equal((await next((m) => m.type === 'result_changed')).id, id);

  live.terminate();
  assert.equal((await next((m) => m.type === 'connection')).connected, false);
  view.terminate();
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
