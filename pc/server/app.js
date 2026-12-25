// Une las dos escuchas: panel (solo esta PC) y celular (red local, con TLS y token).
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import QRCode from 'qrcode';
import { WebSocket, WebSocketServer } from 'ws';
import { Captures } from './captures.js';
import { openClaude } from './claude.js';
import { COMMANDS, isId, PHONE_MESSAGES } from './contract.js';
import { HttpError, readJson, sendError, sendFile, sendJson } from './http-util.js';
import { loadIdentity, tokenChecker } from './identity.js';
import { lanHost } from './net.js';

const PANEL_BACKLOG = 1024 * 1024;
const HEARTBEAT_MS = 10_000;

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
  let phone = null;
  let device = null;
  let panelPort = config.panelPort;
  let phonePort = config.phonePort;

  const toPanel = (data, binary = false) => {
    for (const ws of panelWss.clients) {
      // La vista previa se descarta si el navegador no da abasto; los avisos siempre se envían.
      if (ws.readyState === WebSocket.OPEN && (!binary || ws.bufferedAmount < PANEL_BACKLOG)) ws.send(data, { binary });
    }
  };
  const announce = (message) => toPanel(JSON.stringify(message));
  const connection = () => ({ type: 'connection', connected: phone !== null, device });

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
    phoneWss.handleUpgrade(req, socket, head, (ws) => phoneWss.emit('connection', ws, req));
  });
  const phoneTimer = heartbeat(phoneWss);
  phoneWss.on('connection', (ws) => {
    phone?.close(4000, 'Otro celular tomó la conexión');
    phone = ws;
    device = null;
    announce(connection());
    ws.on('message', (data, isBinary) => {
      if (phone !== ws) return;
      if (isBinary) {
        // 8 bytes de tiempo + JPEG
        if (data.length > 10 && data[8] === 0xff && data[9] === 0xd8) toPanel(data, true);
        return;
      }
      let message;
      try {
        message = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }
      if (!PHONE_MESSAGES.has(message?.type)) return;
      if (message.type === 'hello' && typeof message.device === 'string') {
        device = message.device.slice(0, 80);
        announce(connection());
      }
      toPanel(JSON.stringify(message));
    });
    ws.on('close', () => {
      if (phone !== ws) return;
      phone = null;
      device = null;
      announce(connection());
    });
  });

  // ---------- Panel ----------
  const hosts = () => [`127.0.0.1:${panelPort}`, `localhost:${panelPort}`];
  const hostOk = (req) => hosts().includes((req.headers.host ?? '').toLowerCase());
  const originOk = (req) => hosts().some((h) => req.headers.origin === `http://${h}`);

  function securityHeaders(res) {
    const sockets = hosts().map((h) => `ws://${h}`).join(' ');
    res.setHeader('Content-Security-Policy', [
      "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'",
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
      return sendJson(res, 200, { qr_svg: svg, host, port: phonePort, connected: phone !== null });
    }
    if (route === 'GET captures' && id === undefined) return sendJson(res, 200, await captures.list());
    if (route === 'PUT captures' && action === 'question' && extra === undefined) {
      await captures.setQuestion(id, (await readJson(req)).question);
      return sendJson(res, 200, { ok: true });
    }
    if (route === 'DELETE captures' && id && action === undefined) {
      await captures.remove(id);
      return sendJson(res, 200, { ok: true });
    }
    if (route === 'POST command' && id === undefined) {
      const { action: command } = await readJson(req);
      if (!COMMANDS.has(command)) throw new HttpError(400, 'Acción no válida');
      if (phone?.readyState !== WebSocket.OPEN) throw new HttpError(409, 'El celular no está conectado');
      phone.send(JSON.stringify({ type: 'command', action: command }));
      return sendJson(res, 200, { ok: true });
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
      if (parts.length !== 2 || !['three.module.js', 'three.core.js'].includes(parts[1])) throw new HttpError(404, 'No existe');
      return sendFile(req, res, path.join(config.threeDir, parts[1]));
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
    panelWss.handleUpgrade(req, socket, head, (ws) => panelWss.emit('connection', ws, req));
  });
  const panelTimer = heartbeat(panelWss);
  panelWss.on('connection', (ws) => ws.send(JSON.stringify(connection())));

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
