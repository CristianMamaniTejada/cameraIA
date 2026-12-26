// Une las dos escuchas: panel (solo esta PC) y celular (red local, con TLS y token).
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import QRCode from 'qrcode';
import { WebSocketServer } from 'ws';
import { Captures } from './captures.js';
import { openClaude } from './claude.js';
import { isCommand, isId } from './contract.js';
import { HttpError, readBody, readJson, sendError, sendFile, sendJson } from './http-util.js';
import { loadIdentity, tokenChecker } from './identity.js';
import { createLive } from './live.js';
import { lanHost } from './net.js';

const HEARTBEAT_MS = 10_000;
const MAX_IMAGE = 32 * 1024 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const VENDOR = new Map([
  ['three.module.js', ['threeDir', 'three.module.js']],
  ['three.core.js', ['threeDir', 'three.core.js']],
  ['mediapipe/vision_bundle.mjs', ['mediapipeDir', 'vision_bundle.mjs']],
  ...['vision_wasm_internal', 'vision_wasm_module_internal'].flatMap((name) => ['js', 'wasm'].map(
    (ext) => [`mediapipe/wasm/${name}.${ext}`, ['mediapipeDir', 'wasm', `${name}.${ext}`]],
  )),
]);
const MODELS = new Set(['hand_landmarker.task', 'pose_landmarker_lite.task', 'face_landmarker.task', 'efficientdet_lite0.tflite']);

/** Lectura de texto con el OCR de Windows. Si el módulo falla al cargar, el resto del servidor sigue funcionando. */
async function readImageText(png) {
  let ocr;
  try {
    ocr = await import('./ocr.js');
  } catch (e) {
    console.error('[error] lectura de texto:', e.message);
    throw new HttpError(501, 'La lectura de texto no está disponible en esta PC');
  }
  return ocr.readText(png);
}

const listen = (server, port, host) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, host, () => {
    server.off('error', reject);
    resolve(server.address().port);
  });
});

function rejectUpgrade(socket, status) {
  socket.on('error', () => {});
  socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** Rutas decodificadas una sola vez; un `%2f` o `\` dentro de un segmento nunca llega al disco. */
function segments(url) {
  try {
    return url.split('?')[0].split('/').slice(1).map((s) => {
      const text = decodeURIComponent(s);
      if (/[\\/\0]/.test(text) || text === '..' || text === '.') throw new Error();
      return text;
    });
  } catch {
    throw new HttpError(400, 'Ruta no válida');
  }
}

/** Descarta sockets que dejaron de responder (wifi perdido) sin esperar al límite de TCP. */
function heartbeat(wss) {
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate();
      else {
        ws.alive = false;
        ws.ping();
      }
    }
  }, HEARTBEAT_MS);
  timer.unref();
  wss.on('connection', (ws) => {
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => ws.terminate());
  });
  return timer;
}

export async function startServer(config) {
  const captures = new Captures(config);
  await captures.init();
  const identity = await loadIdentity(config.certsDir);
  const authorized = tokenChecker(identity.token);

  const phoneWss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
  const panelWss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const live = createLive(panelWss.clients);
  const { announce } = live;
  let panelPort = config.panelPort;
  let phonePort = config.phonePort;

  // ---------- Celular ----------
  async function handlePhone(req, res, expectsContinue) {
    if (!authorized(req.headers.authorization)) throw new HttpError(401, 'Token no válido');
    const [root, id, name, extra] = segments(req.url);
    if (root !== 'captures' || !id || !name || extra !== undefined) throw new HttpError(404, 'No existe');
    if (req.method === 'PUT') {
      const bytes = await captures.upload(id, name, req, () => { if (expectsContinue) res.writeContinue(); });
      return sendJson(res, 200, { ok: true, bytes });
    }
    if (req.method === 'POST' && name === 'complete') {
      await captures.complete(id);
      console.log(`Captura completa: ${id}`);
      return sendJson(res, 200, { ok: true });
    }
    throw new HttpError(405, 'Método no permitido');
  }
  const phoneServer = https.createServer({
    key: identity.key,
    cert: identity.cert,
    minVersion: 'TLSv1.2',
    headersTimeout: 15_000,
    requestTimeout: 0, // un video grande tarda más que cualquier límite fijo; vigila la inactividad
  });
  const onPhone = (expectsContinue) => (req, res) => {
    req.setTimeout(60_000, () => req.destroy());
    handlePhone(req, res, expectsContinue).catch((e) => sendError(req, res, e));
  };
  phoneServer.on('request', onPhone(false));
  phoneServer.on('checkContinue', onPhone(true));
  phoneServer.on('tlsClientError', () => {});
  phoneServer.on('upgrade', (req, socket, head) => {
    if (!authorized(req.headers.authorization)) return rejectUpgrade(socket, 401);
    if (req.url !== '/live') return rejectUpgrade(socket, 404);
    socket.setNoDelay(true); // un cuadro o un ack no debe esperar a que se junten más datos
    phoneWss.handleUpgrade(req, socket, head, (ws) => phoneWss.emit('connection', ws, req));
  });
  const phoneTimer = heartbeat(phoneWss);
  phoneWss.on('connection', live.addPhone);

  // ---------- Panel ----------
  const hosts = () => [`127.0.0.1:${panelPort}`, `localhost:${panelPort}`];
  const hostOk = (req) => hosts().includes((req.headers.host ?? '').toLowerCase());
  const originOk = (req) => hosts().some((h) => req.headers.origin === `http://${h}`);

  function securityHeaders(res) {
    const sockets = hosts().map((h) => `ws://${h}`).join(' ');
    res.setHeader('Content-Security-Policy', [
      "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "style-src 'self'", "font-src 'self'",
      "img-src 'self' data: blob:", "media-src 'self' blob:", `connect-src 'self' ${sockets}`,
      "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    ].join('; '));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  }

  async function handleApi(req, res, [, resource, id, action, extra]) {
    const route = `${req.method} ${resource}`;
    if (route === 'GET pairing' && id === undefined) {
      const host = await lanHost(config.host);
      if (!host) throw new HttpError(503, 'La PC no tiene una red local activa');
      const text = `cameraia://pair?host=${host}&port=${phonePort}&token=${identity.token}&fp=${identity.fp}`;
      const svg = await QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
      return sendJson(res, 200, { qr_svg: svg, host, port: phonePort, connected: live.connected });
    }
    if (route === 'GET captures' && id === undefined) return sendJson(res, 200, await captures.list());
    if (route === 'PUT captures' && action === 'question' && extra === undefined) {
      await captures.setQuestion(id, (await readJson(req)).question);
      return sendJson(res, 200, { ok: true });
    }
    if (route === 'PUT captures' && action === 'track' && extra === undefined) {
      return sendJson(res, 200, { ok: true, bytes: await captures.saveTrack(id, req) });
    }
    if (route === 'DELETE captures' && id && action === undefined) {
      await captures.remove(id);
      return sendJson(res, 200, { ok: true });
    }
    if (route === 'POST command' && id === undefined) {
      const { action: command, value } = await readJson(req);
      if (!isCommand(command, value)) throw new HttpError(400, 'Acción no válida');
      if (!live.toPhone({ type: 'command', action: command, value })) throw new HttpError(409, 'El celular no está conectado');
      return sendJson(res, 200, { ok: true });
    }
    if (route === 'POST ocr' && id === undefined) {
      const image = await readBody(req, 'image/png', MAX_IMAGE);
      if (!image.subarray(0, PNG.length).equals(PNG)) throw new HttpError(400, 'La imagen no es un PNG');
      return sendJson(res, 200, { text: await (config.readText ?? readImageText)(image) });
    }
    if (route === 'POST claude' && id === undefined) {
      await openClaude(config.launcher);
      return sendJson(res, 200, { ok: true });
    }
    throw new HttpError(404, 'No existe');
  }

  async function handlePanel(req, res) {
    securityHeaders(res);
    if (!hostOk(req)) throw new HttpError(421, 'Host no permitido');
    const reading = req.method === 'GET' || req.method === 'HEAD';
    // Los navegadores siempre mandan Origin al modificar: si falta o es ajeno, se rechaza.
    if ((req.headers.origin !== undefined || !reading) && !originOk(req)) throw new HttpError(403, 'Origen no permitido');
    if (req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] !== 'navigate') {
      throw new HttpError(403, 'Origen no permitido');
    }
    const parts = segments(req.url);
    if (parts[0] === 'api') return handleApi(req, res, parts);
    if (!reading) throw new HttpError(405, 'Método no permitido');
    if (parts[0] === 'captures') {
      if (parts.length !== 3) throw new HttpError(404, 'No existe');
      return sendFile(req, res, captures.file(parts[1], parts[2]));
    }
    if (parts[0] === 'vendor') {
      const found = VENDOR.get(parts.slice(1).join('/'));
      if (!found) throw new HttpError(404, 'No existe');
      return sendFile(req, res, path.join(config[found[0]], ...found.slice(1)));
    }
    if (parts[0] === 'models') {
      if (parts.length !== 2 || !MODELS.has(parts[1])) throw new HttpError(404, 'No existe');
      return sendFile(req, res, path.join(config.modelsDir, parts[1]));
    }
    if (parts.some((p) => p.startsWith('.'))) throw new HttpError(404, 'No existe');
    if (parts.at(-1) === '') parts[parts.length - 1] = 'index.html';
    const file = path.resolve(config.publicDir, ...parts);
    if (!file.startsWith(path.resolve(config.publicDir) + path.sep)) throw new HttpError(404, 'No existe');
    return sendFile(req, res, file);
  }
  const panelServer = http.createServer((req, res) => {
    handlePanel(req, res).catch((e) => sendError(req, res, e));
  });
  panelServer.on('upgrade', (req, socket, head) => {
    if (!hostOk(req) || !originOk(req)) return rejectUpgrade(socket, 403);
    if (req.url !== '/panel') return rejectUpgrade(socket, 404);
    socket.setNoDelay(true);
    panelWss.handleUpgrade(req, socket, head, (ws) => panelWss.emit('connection', ws, req));
  });
  const panelTimer = heartbeat(panelWss);
  panelWss.on('connection', live.addPanel);

  // ---------- Cambios en disco (subidas, borrados y resultados del analista) ----------
  let changeTimer = null;
  const changedResults = new Set();
  const watcher = fs.watch(config.capturesDir, { recursive: true }, (_event, name) => {
    const [id, file] = (name ?? '').split(path.sep);
    if (!isId(id) || file === 'analysis' || file?.endsWith('.part')) return;
    if (file === 'result.json') changedResults.add(id);
    changeTimer ??= setTimeout(() => {
      changeTimer = null;
      announce({ type: 'captures_changed' });
      for (const changed of changedResults) announce({ type: 'result_changed', id: changed });
      changedResults.clear();
    }, 250);
  });
  watcher.on('error', (e) => console.error('[error] vigilancia de capturas:', e.message));

  async function close() {
    clearInterval(phoneTimer);
    clearInterval(panelTimer);
    live.close();
    clearTimeout(changeTimer);
    watcher.close();
    for (const ws of [...phoneWss.clients, ...panelWss.clients]) ws.terminate();
    await Promise.all([panelServer, phoneServer].map((s) => new Promise((resolve) => {
      if (!s.listening) return resolve();
      s.close(resolve);
      s.closeAllConnections();
    })));
  }

  try {
    panelPort = await listen(panelServer, config.panelPort, '127.0.0.1');
    phonePort = await listen(phoneServer, config.phonePort, config.phoneBind);
  } catch (e) {
    await close();
    throw e;
  }
  return { panelPort, phonePort, identity, close };
}
