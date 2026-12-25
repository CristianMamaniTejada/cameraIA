// Arranque del panel: rutas, enlace con el servidor y estado de conexión.
import { createAnalysis } from './analysis.js';
import { createLibrary } from './library.js';
import { createLive } from './live.js';
import { $, el, getJson, showClaude } from './util.js';

let socket = null;
const VIEWS = ['vivo', 'grabaciones', 'analisis', 'conexion'];
const live = createLive({
  sendKeyframe: () => { if (socket?.readyState === WebSocket.OPEN) socket.send('{"type":"keyframe"}'); },
});
const library = createLibrary();
const analysis = createAnalysis(library);
let current = null;
let retryMs = 500;
const OFFLINE = { online: false, device: null, app: null };
const text = (v) => (typeof v === 'string' ? v.slice(0, 80) : null);
let phone = OFFLINE;

// ---------- Rutas ----------

function route() {
  const [, name, id] = location.hash.split('/');
  const view = VIEWS.includes(name) ? name : 'vivo';
  if (view === 'analisis' && !/^cap_[0-9]{8}_[0-9]{6}$/.test(id ?? '')) {
    location.replace('#/grabaciones');
    return;
  }
  const moved = current !== null && current !== view;
  for (const v of VIEWS) $(`view-${v}`).hidden = v !== view;
  for (const link of document.querySelectorAll('nav a')) {
    const active = link.dataset.view === (view === 'analisis' ? 'grabaciones' : view);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (analysis.id && (view !== 'analisis' || analysis.id !== id)) analysis.close();
  current = view;
  live.show(view === 'vivo');
  if (view === 'grabaciones') library.refresh();
  if (view === 'conexion') showPairing();
  if (view === 'analisis' && analysis.id !== id) analysis.open(id);
  if (moved) $('main').focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

// ---------- Emparejar ----------

async function showPairing() {
  try {
    const data = await getJson('/api/pairing');
    // Como imagen, el SVG no puede ejecutar nada ni entrar al documento.
    const image = el('img', { alt: 'Código QR para conectar el celular', width: 328, height: 328 });
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(String(data.qr_svg))}`;
    $('qr').replaceChildren(image);
    $('con-host').textContent = `Dirección de esta PC en la red: ${data.host}:${data.port}`;
  } catch (e) {
    $('qr').replaceChildren(el('p', { class: 'note', text: e.message }), el('button', { class: 'button', type: 'button', text: 'Reintentar', onclick: showPairing }));
    $('con-host').textContent = '';
  }
}

// ---------- Enlace con el servidor ----------

function showLink() {
  const online = socket?.readyState === WebSocket.OPEN;
  const node = $('link');
  node.dataset.state = !online ? 'error' : live.recording ? 'rec' : phone.online ? 'on' : 'off';
  const name = phone.device ?? 'Celular';
  const label = !online ? 'Sin conexión con el servidor' : !phone.online ? 'Celular sin conectar'
    : live.recording ? `${name} grabando` : `${name} conectado`;
  if ($('link-text').textContent !== label) $('link-text').textContent = label;
}

async function reopenWhenComplete() {
  const id = analysis.id;
  const done = await library.load().then((all) => all.some((c) => c.id === id && c.complete), () => false);
  if (done && analysis.id === id && analysis.waiting) analysis.open(id);
}

function onMessage(message) {
  switch (message.type) {
    case 'connection':
      if (message.connected === true && !phone.online && current === 'conexion') location.hash = '#/vivo';
      phone = { online: message.connected === true, device: text(message.device), app: text(message.app) };
      live.onConnection(phone);
      break;
    case 'status':
      live.onStatus(message);
      break;
    case 'clock':
      live.onClock(message);
      return;
    case 'captures_changed':
      live.onCaptures();
      if (current === 'grabaciones') library.refresh();
      if (current === 'analisis' && analysis.waiting) reopenWhenComplete();
      break;
    case 'result_changed':
      analysis.onResult(message.id);
      break;
    default:
      return;
  }
  showLink();
}

function connect() {
  socket = new WebSocket(`ws://${location.host}/panel`);
  socket.binaryType = 'arraybuffer';
  socket.onopen = () => {
    retryMs = 500;
    showLink();
  };
  socket.onmessage = ({ data }) => {
    if (typeof data !== 'string') {
      live.onFrame(data);
      return;
    }
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (message && typeof message === 'object') onMessage(message);
  };
  socket.onclose = () => {
    phone = OFFLINE;
    live.onConnection(phone);
    showLink();
    setTimeout(connect, retryMs);
    retryMs = Math.min(retryMs * 2, 8000);
  };
}

$('claude').addEventListener('click', () => showClaude());
window.addEventListener('hashchange', route);
route();
connect();
