// Utilidades del panel. Los datos del celular y del analista entran siempre como texto, nunca como HTML.
export const $ = (id) => document.getElementById(id);

/** Crea un elemento. `props` admite `class`, `text`, `on<evento>`, propiedades del DOM y atributos `data-`/`aria-`. */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key.includes('-')) node.setAttribute(key, value);
    else node[key] = value;
  }
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(url, options) {
  let res;
  try {
    res = await fetch(url, { cache: 'no-store', ...options });
  } catch {
    throw new ApiError('El servidor de la PC no responde. Revisa que siga abierto.', 0);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(typeof body?.error === 'string' ? body.error : `El servidor respondió ${res.status}`, res.status);
  }
  return res;
}

export const getJson = async (url, signal) => (await request(url, { signal })).json();
export const getText = async (url, signal) => (await request(url, { signal })).text();
export const sendRaw = (method, url, type, body) => request(url, { method, headers: { 'Content-Type': type }, body });
export const send = (method, url, body) => request(url, {
  method,
  headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});
export const fileUrl = (id, name) => `/captures/${encodeURIComponent(id)}/${encodeURIComponent(name)}`;

let toastTimer = 0;
export function toast(text, kind = 'ok') {
  const node = $('toast');
  node.textContent = text;
  node.dataset.kind = kind;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, 5000);
}

/** Pregunta antes de algo irreversible. Devuelve true solo si se pulsa el botón de confirmar. */
export function confirmDialog(title, text) {
  const dialog = $('confirm');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  dialog.showModal();
  $('confirm-no').focus();
  return new Promise((resolve) => {
    let answer = false;
    $('confirm-yes').onclick = () => { answer = true; dialog.close(); };
    $('confirm-no').onclick = () => dialog.close();
    dialog.addEventListener('close', () => resolve(answer), { once: true });
  });
}

/** Copia sin permisos especiales, para navegadores que bloquean la API del portapapeles. */
function copyBySelection(text) {
  const field = el('textarea', { value: text, readOnly: true, 'aria-hidden': 'true' });
  const focused = document.activeElement;
  document.body.append(field);
  field.select();
  const done = document.execCommand('copy');
  field.remove();
  focused?.focus({ preventScroll: true });
  return done;
}

export async function copyOrder(id) {
  const order = `analiza ${id}`;
  const copied = await navigator.clipboard.writeText(order).then(() => true, () => copyBySelection(order));
  const text = copied ? `Copiado: ${order}. Pégalo en Claude con Ctrl+V.` : `El navegador no dejó copiar. Escribe en Claude: ${order}`;
  await showClaude(text, copied ? 'ok' : 'error');
}

let openingClaude = false;
/** Coloca la app de Claude a la derecha del panel. `text` se muestra al terminar, también si Claude no abrió. */
export async function showClaude(text = '', kind = 'ok') {
  if (text) toast(text, kind);
  if (openingClaude) return;
  openingClaude = true;
  $('claude').disabled = true;
  try {
    await send('POST', '/api/claude');
    if (text) toast(text, kind);
  } catch (e) {
    toast(`${text} ${e.message}`.trim(), 'error');
  } finally {
    openingClaude = false;
    $('claude').disabled = false;
  }
}

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
export const seconds = (ms) => `${(ms / 1000).toFixed(3)} s`;

export function duration(ms) {
  if (!isNum(ms) || ms < 0) return 'duración desconocida';
  const total = Math.round(ms / 1000);
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** Fecha del id (`cap_yyyyMMdd_HHmmss`), que ya está en hora local del celular. */
export function captureDate(id) {
  const m = /^cap_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})$/.exec(id);
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}:${m[6]}` : id;
}

/** Texto corto con lo que dice meta.json; omite lo que falta. */
export function metaFacts(meta) {
  if (!meta) return 'Sin meta.json';
  const parts = [meta.mode === 'scan' ? 'Escaneo 3D' : 'Video', duration(meta.duration_ms)];
  if (isNum(meta.width) && isNum(meta.height) && meta.width > 0) parts.push(`${meta.width}×${meta.height}`);
  if (isNum(meta.fps) && meta.fps > 0) parts.push(`${Number(meta.fps.toFixed(1))} FPS`);
  if (typeof meta.device === 'string') parts.push(meta.device.slice(0, 60));
  if (meta.location_enabled === true) parts.push('con ubicación');
  return parts.join(' · ');
}

/** Ajusta un lienzo a su tamaño en pantalla y devuelve su contexto en píxeles CSS. */
export function fitCanvas(canvas) {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const pw = Math.round(w * ratio);
  const ph = Math.round(h * ratio);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

/** Rectángulo de una imagen encajada entera (object-fit: contain). */
export function contain(w, h, imageW, imageH) {
  const scale = Math.min(w / imageW, h / imageH);
  return { x: (w - imageW * scale) / 2, y: (h - imageH * scale) / 2, w: imageW * scale, h: imageH * scale };
}

export const COLORS = {
  bg: '#050B14', line: '#17324A', accent: '#5EEAD4', second: '#38BDF8', warn: '#FBBF24', text: '#E6F1F5', soft: '#8AA4B5',
};
export const MONO = '"Cascadia Mono", Consolas, monospace';
