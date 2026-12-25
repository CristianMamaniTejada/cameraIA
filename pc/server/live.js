// Vivo: une el celular con los paneles abiertos. Confirma cada cuadro, mide el reloj del celular y nunca acumula video.
import { WebSocket } from 'ws';
import { PHONE_MESSAGES, readFrame } from './contract.js';

/** Lo que puede esperar en la salida de un panel antes de saltar cuadros: menos de un segundo de video. */
const PANEL_BACKLOG = 512 * 1024;
const PING_MS = 2000;
/** Muestras de reloj que se comparan: un minuto. Más tiempo dejaría entrar la deriva entre los dos relojes. */
const CLOCK_SAMPLES = 30;
/** Microsegundos enteros: vuelven iguales aunque el celular lea `t` como entero. */
const micros = () => Math.round(performance.now() * 1000);
/** Un cuadro clave pedido que no llegó en este tiempo se vuelve a pedir. */
const KEY_RETRY_MS = 1000;

const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

export function createLive(panels) {
  let phone = null; // { ws, device, app, status, clock, samples, timer, keyAskedAt }

  const open = (ws) => ws.readyState === WebSocket.OPEN;
  const announce = (message) => {
    const data = JSON.stringify(message);
    for (const ws of panels) if (open(ws)) ws.send(data);
  };
  const connection = () => ({
    type: 'connection', connected: phone !== null, device: phone?.device ?? null, app: phone?.app ?? null,
  });

  function toPhone(message) {
    if (!phone || !open(phone.ws)) return false;
    phone.ws.send(JSON.stringify(message));
    return true;
  }

  function askKey() {
    if (!phone || performance.now() - phone.keyAskedAt < KEY_RETRY_MS) return;
    phone.keyAskedAt = performance.now();
    toPhone({ type: 'keyframe' });
  }

  /**
   * Un panel atrasado no recibe cuadros sueltos: cada cuadro H.264 depende del anterior, así que se salta todo hasta el
   * siguiente cuadro clave, y se pide uno.
   */
  function relay(data, frame) {
    if (frame.key) phone.keyAskedAt = -Infinity;
    for (const ws of panels) {
      if (!open(ws)) continue;
      const late = ws.bufferedAmount > PANEL_BACKLOG;
      if (frame.kind === 1) {
        if (late) ws.needsKey = true;
        if (ws.needsKey && (late || !frame.key)) {
          askKey();
          continue;
        }
        ws.needsKey = false;
      } else if (late) {
        continue;
      }
      ws.send(data, { binary: true });
    }
  }

  /** La muestra con menos ida y vuelta es la que menos se equivoca al suponer que los dos trayectos duran igual. */
  function onPong(current, { t, phone_ns: phoneNs }) {
    const rtt = (micros() - t) / 1000;
    if (!Number.isFinite(rtt) || rtt < 0 || rtt > 10_000 || !Number.isFinite(phoneNs)) return;
    current.samples.push({ rtt_ms: rtt, offset_ms: Date.now() - rtt / 2 - phoneNs / 1e6 });
    if (current.samples.length > CLOCK_SAMPLES) current.samples.shift();
    const best = current.samples.reduce((a, b) => (b.rtt_ms < a.rtt_ms ? b : a));
    current.clock = { type: 'clock', ...best };
    announce(current.clock);
  }

  function addPhone(ws) {
    phone?.ws.close(4000, 'Otro celular tomó la conexión');
    clearInterval(phone?.timer);
    const current = { ws, device: null, app: null, status: null, clock: null, samples: [], keyAskedAt: -Infinity };
    phone = current;
    for (const panel of panels) panel.needsKey = true;
    announce(connection());
    const ping = () => { if (phone === current) toPhone({ type: 'ping', t: micros() }); };
    current.timer = setInterval(ping, PING_MS);
    current.timer.unref();
    ping();

    ws.on('message', (data, isBinary) => {
      if (phone !== current) return;
      if (isBinary) {
        const frame = readFrame(data);
        if (!frame) return;
        ws.send(`{"type":"ack","t_ns":${frame.tNs}}`);
        relay(data, frame);
        return;
      }
      let message;
      try {
        message = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }
      if (!PHONE_MESSAGES.has(message?.type)) return;
      if (message.type === 'pong') {
        onPong(current, message);
      } else if (message.type === 'hello') {
        current.device = text(message.device, 80) ?? 'Celular';
        current.app = message.schema >= 2 ? text(message.app, 20) : null;
        announce(connection());
      } else {
        current.status = message;
        announce(message);
      }
    });
    ws.on('close', () => {
      clearInterval(current.timer);
      if (phone !== current) return;
      phone = null;
      announce(connection());
    });
  }

  function addPanel(ws) {
    ws.needsKey = true;
    ws.send(JSON.stringify(connection()));
    if (phone?.status) ws.send(JSON.stringify(phone.status));
    if (phone?.clock) ws.send(JSON.stringify(phone.clock));
    askKey();
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      try {
        if (JSON.parse(data.toString('utf8'))?.type !== 'keyframe') return;
      } catch {
        return;
      }
      ws.needsKey = true;
      askKey();
    });
  }

  return {
    addPhone, addPanel, announce, toPhone,
    get connected() { return phone !== null; },
    close: () => clearInterval(phone?.timer),
  };
}
