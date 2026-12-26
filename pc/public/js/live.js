// Vista en vivo: pinta los cuadros del celular a ritmo parejo, los reparte a la visión, manda las órdenes y mide el retraso real.
import { drawChart } from './chart.js';
import { createDecoder, readFrame } from './decoder.js';
import { createEnhancer } from './enhance.js';
import { createGestures } from './gestures.js';
import { createPacer } from './pacer.js';
import { $, contain, el, fitCanvas, getJson, isNum, send, sendRaw, toast } from './util.js';

const LUMA_WINDOW = 15_000;
const LUMA_EVERY = 200;
const WINDOW = 5_000;
/** Lado mayor de la imagen que reciben los modelos: más grande no detecta mejor y cuesta más. */
const VISION_SIDE = 640;
const ZOOM_EVERY = 100;
const NONE = 'sin datos';

const sizeOf = (image) => [image.displayWidth ?? image.width, image.displayHeight ?? image.height];
/** Tamaño con la imagen ya vertical. */
const upright = ({ image, turns }) => (turns % 2 ? sizeOf(image).reverse() : sizeOf(image));
const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const ms = (v) => `${Math.max(0, v).toFixed(0)} ms`;

/** Dibuja el cuadro girado a su posición vertical dentro de la caja. */
function drawUpright(ctx, { image, turns }, x, y, w, h) {
  if (turns === 0) {
    ctx.drawImage(image, x, y, w, h);
    return;
  }
  const [dw, dh] = turns % 2 ? [h, w] : [w, h];
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate(turns * Math.PI / 2);
  ctx.drawImage(image, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
}

/** `sendKeyframe` pide un cuadro clave por el socket del panel. */
export function createLive({ sendKeyframe }) {
  const canvas = $('live-canvas');
  const reduced = new OffscreenCanvas(1, 1);
  const reducedCtx = reduced.getContext('2d', { alpha: false });
  const sample = new OffscreenCanvas(48, 86).getContext('2d', { willReadFrequently: true });
  let connected = false;
  let status = {};
  let clock = null; // { offset_ms, rtt_ms }
  let shown = null; // { image, turns, tNs, sendUs, gotAt, painted }
  let box = null;
  let received = []; // { at, bytes, phone, net }
  let paints = []; // { at, total, pc }
  let luma = []; // [ms de llegada, valor]
  let lumaBusy = false;
  let visible = false;
  let painting = false;
  let stale = false; // hay algo nuevo que pintar aunque el cuadro sea el mismo
  let vision = null;
  let recordingId = null;
  const tracks = new Map(); // esqueletos de grabaciones que el celular todavía no terminó de subir

  const decoder = createDecoder({ onImage, needKey: sendKeyframe, onFail: (text) => toast(text, 'error') });
  const enhancer = createEnhancer();
  const look = { sharpen: 0, light: 0 };
  const pacer = createPacer({ drop: (frame) => frame.image.close() });

  // ---------- Visión ----------

  /** Cuadro mostrado, entero y vertical. Quien lo pide lo cierra. */
  async function snapshot() {
    if (!shown) return null;
    const [w, h] = upright(shown);
    const full = new OffscreenCanvas(w, h);
    drawUpright(full.getContext('2d', { alpha: false }), shown, 0, 0, w, h);
    return full.transferToImageBitmap();
  }

  // Con carga aparte, un fallo de la visión no deja sin video al panel.
  import('./vision/index.js').then(({ createVision }) => {
    vision = createVision({ mount: $('vision'), snapshot });
    vision.onRepaint = schedule;
    vision.onGesture = (g) => { if (connected && $('gestures').checked) gestures.update(g); };
    if (recordingId) vision.recording(recordingId);
  }).catch((e) => {
    console.error(e);
    $('vision').replaceChildren(el('p', { class: 'note', text: 'No se pudieron cargar las herramientas de análisis. El video y la cámara siguen funcionando.' }));
  });

  function feedVision(frame) {
    const watching = visible && !document.hidden;
    if (!vision || !(watching || recordingId) || !vision.wants(frame.tNs)) return;
    const [w, h] = upright(frame);
    const scale = Math.min(1, VISION_SIDE / Math.max(w, h));
    reduced.width = Math.round(w * scale);
    reduced.height = Math.round(h * scale);
    drawUpright(reducedCtx, frame, 0, 0, reduced.width, reduced.height);
    vision.push(reduced.transferToImageBitmap(), frame.tNs);
  }

  for (const [event, kind] of [['pointerdown', 'down'], ['pointermove', 'move'], ['pointerup', 'up'], ['pointercancel', 'cancel']]) {
    canvas.addEventListener(event, (e) => {
      if (!vision || !box) return;
      const x = (e.offsetX - box.x) / box.w;
      const y = (e.offsetY - box.y) / box.h;
      if (kind === 'down') {
        if (e.button !== 0 || x < 0 || x > 1 || y < 0 || y > 1) return;
        canvas.setPointerCapture(e.pointerId);
      }
      vision.pointer(kind, Math.min(Math.max(x, 0), 1), Math.min(Math.max(y, 0), 1));
    });
  }

  // ---------- Video ----------

  /** Milisegundos desde la captura en el celular, con el reloj de la PC. */
  const age = (tNs) => Date.now() - (tNs / 1e6 + clock.offset_ms);

  function onFrame(buffer) {
    const frame = readFrame(buffer);
    if (!frame) return;
    const now = performance.now();
    const phone = frame.sendUs === null ? null : frame.sendUs / 1000;
    received.push({ at: now, bytes: buffer.byteLength, phone, net: clock && phone !== null ? age(frame.tNs) - phone : null });
    frame.gotAt = now;
    frame.codec = frame.kind === 1 ? 'H.264' : 'JPEG';
    decoder.push(frame);
  }

  function onImage(image, head) {
    if (!connected) {
      image.close();
      return;
    }
    const frame = { ...head, image, painted: false };
    // La visión lo recibe ya, sin esperar su turno en pantalla: así el esqueleto llega antes.
    feedVision(frame);
    measureLuma(frame);
    if (visible && !document.hidden) {
      pacer.push(frame, performance.now());
      nextRefresh();
    } else {
      pacer.clear();
      put(frame);
    }
  }

  /** Deja `frame` como el cuadro mostrado. */
  function put(frame) {
    shown?.image.close();
    shown = frame;
    if ($('live-empty').hidden === false) $('live-empty').hidden = true;
    const [w, h] = upright(shown);
    const shape = w > h ? 'wide' : 'tall';
    if ($('live-stage').dataset.shape !== shape) $('live-stage').dataset.shape = shape;
  }

  /** Vuelve a pintar en el siguiente refresco, haya o no un cuadro nuevo. */
  function schedule() {
    stale = true;
    nextRefresh();
  }

  function nextRefresh() {
    if (painting) return;
    painting = true;
    requestAnimationFrame((now) => {
      painting = false;
      const frame = pacer.take(now);
      if (frame) put(frame);
      if (frame || stale) paint();
      stale = false;
      if (pacer.waiting) nextRefresh();
    });
  }

  function paint() {
    const { ctx, w, h } = fitCanvas(canvas);
    box = null;
    if (!shown || w === 0) return;
    box = contain(w, h, ...upright(shown));
    const ratio = canvas.width / w;
    const [across, down] = shown.turns % 2 ? [box.h, box.w] : [box.w, box.h];
    const better = enhancer.apply(shown.image, across * ratio, down * ratio, look);
    drawUpright(ctx, better ? { image: better, turns: shown.turns } : shown, box.x, box.y, box.w, box.h);
    vision?.draw(ctx, box, shown.tNs);
    if (shown.painted) return;
    shown.painted = true;
    const now = performance.now();
    paints.push({ at: now, total: clock ? age(shown.tNs) : null, pc: now - shown.gotAt });
  }

  async function measureLuma(frame) {
    const now = performance.now();
    if (!visible || lumaBusy || (luma.length && now - luma.at(-1)[0] < LUMA_EVERY)) return;
    lumaBusy = true;
    const { width, height } = sample.canvas;
    try {
      const small = await createImageBitmap(frame.image, { resizeWidth: width, resizeHeight: height, resizeQuality: 'low' });
      sample.drawImage(small, 0, 0);
      small.close();
      const { data } = sample.getImageData(0, 0, width, height);
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      luma.push([now, sum / (data.length / 4)]);
      while (now - luma[0][0] > LUMA_WINDOW) luma.shift();
    } catch {
      // El cuadro se cerró antes de poder leerlo: se mide el siguiente.
    } finally {
      lumaBusy = false;
    }
  }

  // ---------- Medidas ----------

  function metrics() {
    const now = performance.now();
    const recent = (list) => list.filter((a) => now - a.at <= WINDOW);
    received = recent(received);
    paints = recent(paints);
    const flowing = received.length > 1 && now - received.at(-1).at < 1500;
    const span = flowing ? received.at(-1).at - received[0].at : 0;
    const rate = (list) => (list.length > 1 ? ((list.length - 1) * 1000 / (list.at(-1).at - list[0].at)).toFixed(1) : '0');
    const values = (list, key) => (flowing ? list.map((a) => a[key]).filter((v) => v !== null) : []);
    const middle = (list, key) => {
      const v = values(list, key);
      return v.length ? ms(median(v)) : NONE;
    };
    const totals = values(paints, 'total');
    $('m-total').textContent = totals.length ? ms(median(totals)) : NONE;
    $('m-worst').textContent = totals.length ? `peor ${ms(Math.max(...totals))}` : '';
    $('m-phone').textContent = middle(received, 'phone');
    $('m-net').textContent = middle(received, 'net');
    $('m-pc').textContent = middle(paints, 'pc');
    $('m-fps').textContent = flowing ? `${rate(received)} recibidos · ${rate(paints)} pintados` : NONE;
    $('m-size').textContent = flowing && shown ? `${upright(shown).join('×')} · ${shown.codec}` : NONE;
    const bytes = received.slice(1).reduce((sum, a) => sum + a.bytes, 0);
    $('m-rate').textContent = span > 0 ? `${(bytes * 8 / span / 1000).toFixed(1)} Mbit/s` : NONE;
    const stats = flowing ? vision?.stats() : null;
    $('m-vision').textContent = stats ? `${ms(stats.ms)} · ${stats.fps.toFixed(1)} por segundo · ${stats.delegate}` : NONE;
    showLook();
    $('m-clock').textContent = clock ? `±${(clock.rtt_ms / 2).toFixed(1)} ms` : NONE;
    $('m-luma').textContent = flowing && luma.length ? luma.at(-1)[1].toFixed(1) : NONE;
    drawChart($('luma-chart'), luma, {
      x0: now - LUMA_WINDOW, x1: now, y0: 0, y1: 255, gap: 1000, xLabel: (v) => `${Math.round((v - now) / 1000)} s`,
    });
  }

  // ---------- Órdenes ----------

  async function command(action, value) {
    try {
      await send('POST', '/api/command', { action, value });
      return true;
    } catch (e) {
      toast(e.message, 'error');
      return false;
    }
  }
  const note = (...content) => $('cmd-note').replaceChildren(...content);
  const toggleRecording = () => command(status.recording ? 'record_stop' : 'record_start');
  async function photo() {
    if (await command('snapshot')) note('Foto pedida. Queda guardada en el celular.');
  }

  let zoomWanted = null;
  let zoomTimer = 0;
  let zoomAt = -Infinity; // tras mover el zoom, el celular tarda un instante en confirmarlo
  /** Manda el último zoom pedido, como mucho diez veces por segundo. */
  function setZoom(value) {
    if (!isNum(status.min_zoom) || !isNum(status.max_zoom)) return;
    zoomWanted = Number(Math.min(Math.max(value, status.min_zoom), status.max_zoom).toFixed(2));
    zoomAt = performance.now();
    showZoom(zoomWanted);
    if (zoomTimer) return;
    command('zoom', zoomWanted);
    const sent = zoomWanted;
    zoomTimer = setTimeout(() => {
      zoomTimer = 0;
      if (zoomWanted !== sent) setZoom(zoomWanted);
    }, ZOOM_EVERY);
  }
  function showZoom(value) {
    $('cmd-zoom').value = value;
    $('zoom-value').textContent = `${value.toFixed(1)}×`;
  }
  const gestures = createGestures({
    photo, toggleRecording, setZoom, zoom: () => (isNum(status.zoom) ? status.zoom : 1),
  });

  $('cmd-record').addEventListener('click', toggleRecording);
  $('cmd-photo').addEventListener('click', photo);
  $('cmd-lens').addEventListener('click', () => command('lens'));
  $('cmd-torch').addEventListener('click', () => command('torch', status.torch !== true));
  $('cmd-scan').addEventListener('click', () => command(status.mode === 'scan' ? 'scan_stop' : 'scan_start'));
  $('cmd-zoom').addEventListener('input', (e) => setZoom(Number(e.target.value)));
  $('gestures').checked = localStorage.getItem('gestos') === 'si';
  $('gestures').addEventListener('change', (e) => {
    localStorage.setItem('gestos', e.target.checked ? 'si' : 'no');
    gestures.reset();
  });

  for (const key of Object.keys(look)) {
    const input = $(`see-${key}`);
    const update = () => {
      look[key] = Number(input.value);
      $(`${key}-value`).textContent = look[key] ? `${Math.round(look[key] * 100)} %` : 'no';
      schedule();
    };
    input.value = localStorage.getItem(`imagen.${key}`) ?? 0;
    input.addEventListener('input', () => {
      localStorage.setItem(`imagen.${key}`, input.value);
      update();
    });
    update();
  }
  function showLook() {
    const text = enhancer.error && (look.sharpen || look.light) ? enhancer.error : '';
    if ($('see-error').textContent !== text) $('see-error').textContent = text;
    $('see-error').hidden = text === '';
  }

  function controls() {
    const recording = status.recording === true;
    const scanning = status.mode === 'scan';
    const known = connected && status.mode !== undefined;
    const record = $('cmd-record');
    record.disabled = !connected || scanning;
    record.textContent = recording ? 'Detener' : 'Grabar';
    record.setAttribute('aria-pressed', String(recording));
    $('cmd-photo').disabled = !connected || scanning;
    $('cmd-lens').disabled = !known || scanning || recording || status.can_switch !== true;
    $('cmd-torch').disabled = !known || scanning || status.has_torch !== true;
    $('cmd-torch').setAttribute('aria-pressed', String(status.torch === true));
    $('cmd-scan').disabled = !known || recording || status.scan === undefined;
    $('cmd-scan').textContent = scanning ? 'Terminar escaneo' : 'Escanear en 3D';
    $('cmd-scan').setAttribute('aria-pressed', String(scanning));
    const zoom = $('cmd-zoom');
    const zoomable = known && !scanning && isNum(status.min_zoom) && isNum(status.max_zoom) && status.max_zoom > status.min_zoom;
    zoom.disabled = !zoomable;
    if (zoomable) {
      zoom.min = status.min_zoom;
      zoom.max = status.max_zoom;
      if (isNum(status.zoom) && performance.now() - zoomAt > 700) showZoom(status.zoom);
    } else {
      $('zoom-value').textContent = '';
    }
    $('live-mode').textContent = !known ? '' : scanning ? 'Escaneo 3D' : status.lens === 'front' ? 'Cámara frontal' : 'Cámara trasera';
    $('cmd-error').textContent = typeof status.error === 'string' ? status.error.slice(0, 300) : '';
    $('cmd-error').hidden = $('cmd-error').textContent === '';
    showScan(scanning ? status.scan : null);
  }

  function showScan(scan) {
    $('scan').hidden = !scan;
    if (!scan) return;
    const rows = [
      ['Seguimiento', scan.tracking === true ? 'activo' : scan.ready === true ? 'perdido' : 'preparando'],
      ['Puntos', isNum(scan.points) ? scan.points.toLocaleString('es') : NONE],
      ['Recorrido', isNum(scan.path_m) ? `${scan.path_m.toFixed(2)} m` : NONE],
    ];
    $('scan-facts').replaceChildren(...rows.map(([dt, dd]) => el('div', {}, el('dt', { text: dt }), el('dd', { text: dd }))));
    $('scan-message').textContent = typeof scan.message === 'string' ? scan.message.slice(0, 300) : '';
  }

  // ---------- Grabación y su esqueleto ----------

  function setRecording(id) {
    if (id === recordingId) return;
    if (recordingId) {
      vision?.recording(null);
      const track = vision?.takeTrack(recordingId);
      // Si el enlace se cortó a mitad de la grabación, el esqueleto llega en varios tramos.
      if (track) tracks.set(recordingId, (tracks.get(recordingId) ?? '') + track);
      if (connected) note('Grabación terminada. El celular la está mandando a esta PC.');
      awaited.add(recordingId);
      onCaptures();
    }
    recordingId = id;
    if (id) {
      vision?.recording(id);
      note('Grabando en el celular.');
    }
  }

  const awaited = new Set();
  let checking = false;
  let again = false;
  /** El esqueleto se manda cuando la grabación ya está completa en la PC; así nunca se cruza con la subida. */
  async function onCaptures() {
    if (!awaited.size) return;
    if (checking) {
      again = true;
      return;
    }
    checking = true;
    do {
      again = false;
      const list = await getJson('/api/captures').catch(() => []);
      for (const { id } of list.filter((c) => c.complete && awaited.has(c.id))) {
        if (id === recordingId) continue;
        awaited.delete(id);
        const track = tracks.get(id);
        tracks.delete(id);
        try {
          if (track) await sendRaw('PUT', `/api/captures/${id}/track`, 'application/x-ndjson', track);
        } catch (e) {
          if (e.status !== 409) toast(`No se guardó el esqueleto de ${id}: ${e.message}`, 'error'); // 409: ya tenía uno
        }
        note('Grabación recibida. ', el('a', { href: `#/analisis/${id}`, text: 'Abrirla' }));
      }
    } while (again);
    checking = false;
  }

  // ---------- Conexión ----------

  function reset() {
    setRecording(null);
    pacer.clear();
    shown?.image.close();
    shown = null;
    clock = null;
    status = {};
    received = [];
    paints = [];
    luma = [];
    decoder.reset();
    gestures.reset();
    vision?.reset();
    schedule();
    metrics();
  }

  /** `app` es null si la app del celular es anterior a este panel. `device` es null hasta que el celular se presenta. */
  function onConnection({ online, device, app }) {
    // Sin nombre todavía: es una conexión nueva, quizá de otro celular y con otro reloj.
    if (!online || device === null) reset();
    connected = online;
    if (!shown) $('live-empty').hidden = false;
    $('live-empty').firstElementChild.textContent = online ? 'Celular conectado. Esperando la primera imagen…' : 'El celular no está conectado';
    $('live-empty').lastElementChild.hidden = online;
    $('old-app').hidden = !(online && device !== null && app === null);
    if (!online) note();
    controls();
  }

  new ResizeObserver(schedule).observe(canvas);
  setInterval(() => { if (visible) metrics(); }, 250);

  return {
    onConnection, onFrame, onCaptures,
    onStatus(message) {
      status = message;
      const id = message.recording === true && /^cap_[0-9]{8}_[0-9]{6}$/.test(message.capture) ? message.capture : null;
      setRecording(id);
      controls();
    },
    onClock(message) {
      if (isNum(message.offset_ms) && isNum(message.rtt_ms)) clock = message;
    },
    get recording() { return status.recording === true; },
    show(value) {
      visible = value;
      if (value) {
        schedule();
        metrics();
      }
    },
  };
}
