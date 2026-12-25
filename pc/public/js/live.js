// Vista en vivo: cuadros JPEG, esqueleto y métricas calculadas de lo que llega.
import { drawChart } from './chart.js';
import { nearest, parseTrack } from './result.js';
import { drawTrack } from './skeleton.js';
import { $, contain, el, fitCanvas, send, toast } from './util.js';

const LUMA_WINDOW = 15_000;
const DELAY_WINDOW = 60_000;
const TRACK_TOLERANCE = 120e6;
const MODES = {
  live: 'En vivo', skeleton: 'Esqueleto', inspect: 'Inspector', track: 'Rastrear', count: 'Contar', edges: 'Bordes', scan: 'Escaneo 3D',
};

export function createLive() {
  const canvas = $('live-canvas');
  const sample = new OffscreenCanvas(48, 86).getContext('2d', { willReadFrequently: true });
  let connected = false;
  let recording = false;
  let frame = null; // { bitmap, t_ns }
  let pending = null;
  let decoding = false;
  let tracks = [];
  let arrivals = []; // { at, bytes, lag }
  let luma = []; // [ms de llegada, valor]
  let visible = false;
  let painting = false;

  function reset() {
    frame?.bitmap.close();
    frame = null;
    pending = null;
    tracks = [];
    arrivals = [];
    luma = [];
    recording = false;
    $('live-mode').textContent = '';
    paint();
    metrics();
  }

  function setConnected(value) {
    if (connected && !value) reset();
    connected = value;
    $('live-empty').hidden = value && frame !== null;
    $('live-empty').firstElementChild.textContent = value ? 'Celular conectado. Esperando la primera imagen…' : 'El celular no está conectado';
    $('live-empty').lastElementChild.hidden = value;
    buttons();
  }

  function buttons() {
    const record = $('cmd-record');
    record.disabled = !connected;
    record.textContent = recording ? 'Detener' : 'Grabar';
    record.setAttribute('aria-pressed', String(recording));
    $('cmd-photo').disabled = !connected;
  }

  function onStatus(message) {
    recording = message.recording === true;
    $('live-mode').textContent = MODES[message.mode] ?? '';
    buttons();
  }

  function onTrack(message) {
    const track = parseTrack(message);
    if (!track) return;
    // Una marca menor que la última indica que el celular se reinició.
    if (tracks.length && track.t_ns < tracks.at(-1).t_ns) tracks = [];
    tracks.push(track);
    if (tracks.length > 60) tracks.shift();
    if (visible) schedule();
  }

  function onFrame(buffer) {
    if (buffer.byteLength < 11) return;
    const tNs = Number(new DataView(buffer).getBigInt64(0));
    const now = performance.now();
    arrivals.push({ at: now, bytes: buffer.byteLength, lag: now - tNs / 1e6 });
    while (arrivals.length && now - arrivals[0].at > DELAY_WINDOW) arrivals.shift();
    pending = { tNs, jpeg: new Blob([new Uint8Array(buffer, 8)], { type: 'image/jpeg' }) };
    decode();
  }

  /** Decodifica de a uno y siempre el más nuevo. */
  async function decode() {
    if (decoding || !pending) return;
    decoding = true;
    const { tNs, jpeg } = pending;
    pending = null;
    try {
      const bitmap = await createImageBitmap(jpeg);
      if (connected) {
        frame?.bitmap.close();
        frame = { bitmap, t_ns: tNs };
        measureLuma(bitmap);
        $('live-empty').hidden = true;
        if (visible) schedule();
      } else {
        bitmap.close();
      }
    } catch {
      // Un JPEG dañado se descarta: el siguiente cuadro llega en milisegundos.
    } finally {
      decoding = false;
      if (pending) decode();
    }
  }

  function measureLuma(bitmap) {
    const { width, height } = sample.canvas;
    sample.drawImage(bitmap, 0, 0, width, height);
    const { data } = sample.getImageData(0, 0, width, height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    const now = performance.now();
    luma.push([now, sum / (data.length / 4)]);
    while (now - luma[0][0] > LUMA_WINDOW) luma.shift();
  }

  function schedule() {
    if (painting) return;
    painting = true;
    requestAnimationFrame(() => {
      painting = false;
      paint();
    });
  }

  function paint() {
    const { ctx, w, h } = fitCanvas(canvas);
    if (!frame || w === 0) return;
    const box = contain(w, h, frame.bitmap.width, frame.bitmap.height);
    ctx.drawImage(frame.bitmap, box.x, box.y, box.w, box.h);
    const track = $('live-skeleton').checked ? nearest(tracks, frame.t_ns, (t) => t.t_ns, TRACK_TOLERANCE) : null;
    if (track) drawTrack(ctx, track, box);
  }

  function metrics() {
    const now = performance.now();
    const recent = arrivals.filter((a) => now - a.at <= 2000);
    const span = recent.length > 1 ? recent.at(-1).at - recent[0].at : 0;
    const flowing = span > 0 && now - recent.at(-1).at < 1500;
    const none = 'sin datos';
    $('m-fps').textContent = flowing ? `${((recent.length - 1) * 1000 / span).toFixed(1)} FPS` : none;
    $('m-size').textContent = flowing && frame ? `${frame.bitmap.width}×${frame.bitmap.height} px` : none;
    const bytes = recent.slice(1).reduce((sum, a) => sum + a.bytes, 0);
    $('m-rate').textContent = flowing ? `${(bytes * 8 / span / 1000).toFixed(1)} Mbit/s` : none;
    if (flowing) {
      const best = Math.min(...arrivals.map((a) => a.lag));
      const lags = recent.map((a) => a.lag - best).sort((a, b) => a - b);
      $('m-delay').textContent = `${lags[Math.floor(lags.length / 2)].toFixed(0)} ms (peor ${lags.at(-1).toFixed(0)} ms)`;
    } else {
      $('m-delay').textContent = none;
    }
    $('m-luma').textContent = flowing && luma.length ? luma.at(-1)[1].toFixed(1) : none;
    drawChart($('luma-chart'), luma, {
      x0: now - LUMA_WINDOW, x1: now, y0: 0, y1: 255, gap: 1000, xLabel: (v) => `${Math.round((v - now) / 1000)} s`,
    });
    detection(flowing);
  }

  function detection(flowing) {
    const track = flowing && frame ? nearest(tracks, frame.t_ns, (t) => t.t_ns, 700e6) : null;
    const rows = [];
    if (track) {
      const hands = track.hands.map((h) => `${side(h.side)}${h.score === null ? '' : ` ${h.score.toFixed(2)}`}`);
      rows.push(['Manos', hands.length ? hands.join(', ') : 'ninguna']);
      rows.push(['Cuerpo', track.pose ? `${track.pose.filter((p) => p.vis === null || p.vis >= 0.5).length} de 33 puntos visibles` : 'no detectado']);
      rows.push(['Rostro', track.face ? 'detectado' : 'no detectado']);
      const { blink_l: l, blink_r: r } = track.face ?? {};
      if (Number.isFinite(l) && Number.isFinite(r)) rows.push(['Cierre de párpados', `izq. ${l.toFixed(2)}  der. ${r.toFixed(2)}`]);
    }
    $('live-track').replaceChildren(...rows.map(([dt, dd]) => el('div', {}, el('dt', { text: dt }), el('dd', { text: dd }))));
    $('live-track-note').textContent = track
      ? 'Lo detecta un modelo en el celular, solo con lo que esté activado allí.'
      : 'Sin datos. En el celular activa el modo Esqueleto.';
  }
  const side = (s) => ({ left: 'izquierda', right: 'derecha' }[s.toLowerCase()] ?? (s || 'mano'));

  async function command(action, note) {
    try {
      await send('POST', '/api/command', { action });
      $('cmd-note').textContent = note;
    } catch (e) {
      toast(e.message, 'error');
    }
  }
  $('cmd-record').addEventListener('click', () => (recording
    ? command('record_stop', 'Orden enviada: detener. El celular guarda la grabación; mándala desde la app.')
    : command('record_start', 'Orden enviada: grabar.')));
  $('cmd-photo').addEventListener('click', () => command('snapshot', 'Orden enviada: tomar foto. Queda guardada en el celular.'));
  $('live-skeleton').addEventListener('change', schedule);
  new ResizeObserver(schedule).observe(canvas);
  setInterval(() => { if (visible) metrics(); }, 250);

  return {
    setConnected, onStatus, onTrack, onFrame,
    get recording() { return recording; },
    show(value) {
      visible = value;
      if (value) {
        schedule();
        metrics();
      }
    },
  };
}
