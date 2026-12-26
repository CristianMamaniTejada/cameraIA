// Vista de análisis: video con superposiciones, línea de tiempo, afirmaciones, series y espacio 3D.
import { drawChart } from './chart.js';
import { lastBefore, nearest, ORIGIN_LABEL, parsePathFile, parsePly, parseResult, parseTrackFile } from './result.js';
import { drawTrack } from './skeleton.js';
import { blend } from './vision/math.js';
import {
  $, ApiError, COLORS, contain, copyOrder, el, fileUrl, fitCanvas, getJson, getText, isNum, metaFacts, MONO, seconds, send, toast,
} from './util.js';

const TRACK_TOLERANCE = 100e6;
const tag = (origin) => el('span', { class: 'tag', 'data-origin': origin, text: ORIGIN_LABEL[origin] });

export function createAnalysis(library) {
  const video = $('an-video');
  const overlay = $('an-overlay');
  const seek = $('an-seek');
  let id = null;
  let capture = null;
  let result = null;
  let track = null; // null = sin pedir
  let space = null; // { cloud, path }
  let viewer = null;
  let abort = new AbortController();
  let mode = 'video';
  let lengthMs = 0;
  let clockMs = 0; // posición cuando no hay video
  let clockTimer = 0;
  let charts = [];
  let marks = [];

  const has = (name) => capture?.files?.includes(name) ?? false;
  const hasVideo = () => has('video.mp4');
  const now = () => (hasVideo() ? video.currentTime * 1000 : clockMs);
  const startNs = () => (isNum(capture?.meta?.video_start_ns) ? capture.meta.video_start_ns : null);
  const playing = () => (hasVideo() ? !video.paused : clockTimer !== 0);

  // ---------- Abrir ----------

  async function open(next) {
    close();
    id = next;
    const signal = abort.signal;
    $('an-title').textContent = next;
    $('an-facts').textContent = 'Cargando…';
    banner('');
    renderResult(null, 'Cargando el resultado…');
    let found;
    try {
      found = (await library.load()).find((c) => c.id === next);
    } catch (e) {
      if (signal.aborted) return;
      $('an-facts').textContent = '';
      banner(e.message);
      return;
    }
    if (signal.aborted) return;
    if (!found) {
      $('an-facts').textContent = '';
      banner('Esta grabación no está en la PC. Puede que se haya borrado.');
      renderResult(null, '');
      return;
    }
    capture = found;
    const meta = found.meta;
    $('an-facts').textContent = metaFacts(meta);
    $('question').value = typeof meta?.question === 'string' ? meta.question : '';
    $('question-note').textContent = '';
    $('question-save').disabled = !meta;
    renderFiles();
    if (!found.complete) banner('El celular no terminó de enviar esta grabación: pueden faltar archivos.');

    setLength(isNum(meta?.duration_ms) ? meta.duration_ms : 0);
    $('an-video-empty').hidden = hasVideo();
    $('an-video-empty').textContent = meta?.mode === 'scan' ? 'Los escaneos 3D no tienen video.' : 'Falta video.mp4 en este paquete.';
    $('show-video').disabled = !hasVideo();
    $('layer-track').disabled = !has('track.jsonl');
    $('layer-track').checked = false;
    if (hasVideo()) video.src = fileUrl(id, 'video.mp4');
    show(hasVideo() ? 'video' : '3d');
    await loadResult();
    tick();
  }

  function close() {
    abort.abort();
    abort = new AbortController();
    stopClock();
    video.pause();
    video.removeAttribute('src');
    video.load();
    $('an-image').hidden = true;
    $('an-image').removeAttribute('src');
    id = null;
    capture = null;
    result = null;
    track = null;
    space = null;
    clockMs = 0;
    lengthMs = 0;
    charts = [];
    marks = [];
  }

  function banner(text) {
    $('an-banner').textContent = text;
    $('an-banner').hidden = !text;
  }

  function renderFiles() {
    $('files').replaceChildren(...capture.files.map((name) => el('li', {}, el('a', { href: fileUrl(id, name), target: '_blank', rel: 'noreferrer', text: name }))));
  }

  // ---------- Resultado ----------

  async function loadResult(announce = false) {
    const signal = abort.signal;
    const mine = id;
    const pending = `Todavía no hay análisis. Pulsa Preguntar a Claude, pega la orden en el chat y el resultado aparecerá aquí: analiza ${mine}`;
    if (!announce && !capture.has_result) {
      renderResult(null, pending);
      return;
    }
    try {
      const parsed = parseResult(await getJson(fileUrl(mine, 'result.json'), signal));
      if (signal.aborted) return;
      if (!has('result.json')) {
        capture.files.push('result.json');
        renderFiles();
      }
      renderResult(parsed);
      if (announce) toast('Llegó un resultado nuevo');
    } catch (e) {
      if (signal.aborted) return;
      if (e instanceof ApiError && e.status === 404) {
        renderResult(null, pending);
      } else {
        renderResult(null, `No se pudo leer result.json: ${e.message}`);
      }
    }
    if (space) await showSpace(true);
    tick();
  }

  function renderResult(next, message = '') {
    result = next;
    const problems = next?.dropped ? `\n\nElementos omitidos de result.json por formato no válido: ${next.dropped}.` : '';
    $('an-summary').textContent = next ? (next.summary || 'El análisis no incluye un resumen.') + problems : message;
    marks = [];
    $('claims').replaceChildren(...(next?.claims ?? []).map((claim, i) => el('li', {},
      el('div', { class: 'claim-head' },
        el('span', { class: 'mono', text: String(i + 1) }), tag(claim.origin),
        el('span', { class: 'note', text: claim.confidence === null ? 'sin confianza declarada' : `confianza ${claim.confidence.toFixed(2)}` })),
      el('p', { class: 'claim-text', text: claim.text }),
      claim.evidence.length
        ? el('div', { class: 'evidence' }, ...claim.evidence.map((e) => evidenceButton(e, i, claim)))
        : el('p', { class: 'note', text: 'Sin evidencia adjunta.' }))));
    renderSeries();
    renderLanes();
  }

  function evidenceButton(evidence, index, claim) {
    const image = /^kf_[0-9]{1,6}\.jpg$/.test(evidence.file) && has(evidence.file);
    const can = evidence.t_ms !== null || image;
    if (evidence.t_ms !== null) marks.push({ t: evidence.t_ms, index, claim, evidence });
    return el('button', { class: 'jump', type: 'button', disabled: !can, onclick: () => goTo(evidence, image) },
      el('span', { class: 'mono', text: evidence.t_ms !== null ? seconds(evidence.t_ms) : evidence.file || 'sin tiempo' }),
      el('span', { text: evidence.note || evidence.file || 'Ver en la grabación' }));
  }

  function goTo(evidence, image) {
    pause();
    if (evidence.t_ms !== null) setTime(evidence.t_ms);
    if (image) {
      show('video');
      $('an-image').src = fileUrl(id, evidence.file);
      $('an-image').alt = evidence.note || evidence.file;
      $('an-image').hidden = false;
      $('an-video-empty').hidden = true;
      paintOverlay(now());
    } else if (hasVideo()) show('video');
  }

  // ---------- Tiempo ----------

  function setLength(ms) {
    lengthMs = Math.max(0, ms);
    seek.max = String(Math.round(lengthMs));
    seek.disabled = lengthMs === 0;
    renderLanes();
  }

  function hideImage() {
    $('an-image').hidden = true;
    $('an-video-empty').hidden = hasVideo();
  }

  function setTime(ms) {
    const t = Math.min(Math.max(0, ms), lengthMs || ms);
    hideImage();
    if (hasVideo()) video.currentTime = t / 1000;
    else clockMs = t;
    tick(t);
  }

  function stopClock() {
    cancelAnimationFrame(clockTimer);
    clockTimer = 0;
  }

  function play() {
    hideImage();
    if (hasVideo()) {
      video.play().catch((e) => { if (e.name !== 'AbortError') banner(`El navegador no pudo reproducir el video: ${e.message}`); });
      return;
    }
    if (!lengthMs) return;
    if (clockMs >= lengthMs) clockMs = 0;
    let last = performance.now();
    const step = (at) => {
      clockMs = Math.min(lengthMs, clockMs + (at - last) * Number($('an-speed').value));
      last = at;
      clockTimer = clockMs < lengthMs ? requestAnimationFrame(step) : 0;
      tick();
    };
    clockTimer = requestAnimationFrame(step);
  }

  function pause() {
    if (hasVideo()) video.pause();
    stopClock();
    tick();
  }

  /** Repinta todo lo que depende de la posición actual. */
  function tick(t = now()) {
    $('an-time').textContent = `${seconds(t)}${lengthMs ? ` de ${seconds(lengthMs)}` : ''}`;
    if (document.activeElement !== seek || playing()) seek.value = String(Math.round(t));
    seek.setAttribute('aria-valuetext', seconds(t));
    $('an-play').textContent = playing() ? 'Pausar' : 'Reproducir';
    $('an-play').disabled = !hasVideo() && !lengthMs;
    paintOverlay(t);
    for (const chart of charts) chart.draw(t);
    if (mode === '3d' && viewer && startNs() !== null) viewer.setTime(startNs() + t * 1e6);
  }

  function paintOverlay(t) {
    const { ctx, w, h } = fitCanvas(overlay);
    if (mode !== 'video' || !video.videoWidth || !$('an-image').hidden) return;
    const box = contain(w, h, video.videoWidth, video.videoHeight);
    if ($('layer-track').checked && track && startNs() !== null) {
      const ns = startNs() + t * 1e6;
      const i = lastBefore(track, ns, (r) => r.t_ns);
      const [a, b] = [track[i], track[i + 1]];
      const near = a && b && b.t_ns - a.t_ns <= TRACK_TOLERANCE;
      const row = near ? blend(a, b, (ns - a.t_ns) / (b.t_ns - a.t_ns)) : nearest(track, ns, (r) => r.t_ns, TRACK_TOLERANCE);
      if (row) drawTrack(ctx, row, box);
    }
    if (!$('layer-result').checked || !result) return;
    const X = (v) => box.x + v * box.w;
    const Y = (v) => box.y + v * box.h;
    ctx.font = `13px ${MONO}`;
    for (const o of result.overlays) {
      if (t < o.t0 || t > o.t1) continue;
      const name = o.confidence === null ? o.label : `${o.label} ${o.confidence.toFixed(2)}`.trim();
      if (o.type === 'box') {
        corners(ctx, X(o.x), Y(o.y), o.w * box.w, o.h * box.h);
        label(ctx, name, X(o.x), Y(o.y) - 20, w, h);
      } else if (o.type === 'text') {
        label(ctx, o.label, X(o.x), Y(o.y), w, h);
      } else {
        const end = lastBefore(o.pts, t, (p) => p[0]);
        if (end < 0) continue;
        ctx.strokeStyle = COLORS.second;
        ctx.lineWidth = 2.5;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        for (let i = 0; i <= end; i++) ctx.lineTo(X(o.pts[i][1]), Y(o.pts[i][2]));
        ctx.stroke();
        const p = o.pts[end];
        ctx.fillStyle = COLORS.accent;
        ctx.beginPath();
        ctx.arc(X(p[1]), Y(p[2]), 4.5, 0, Math.PI * 2);
        ctx.fill();
        label(ctx, name, X(p[1]) + 10, Y(p[2]) - 9, w, h);
      }
    }
  }

  function corners(ctx, x, y, w, h) {
    const n = Math.min(16, w / 2, h / 2);
    ctx.strokeStyle = COLORS.accent;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    for (const [cx, cy, sx, sy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]]) {
      ctx.moveTo(cx + sx * n, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + sy * n);
    }
    ctx.stroke();
  }

  function label(ctx, text, x, y, w, h) {
    if (!text) return;
    const width = ctx.measureText(text).width + 10;
    const left = Math.min(Math.max(0, x), Math.max(0, w - width));
    const top = Math.min(Math.max(0, y), Math.max(0, h - 19));
    ctx.fillStyle = 'rgba(5, 11, 20, .82)';
    ctx.fillRect(left, top, width, 19);
    ctx.fillStyle = COLORS.text;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(text, left + 5, top + 10);
  }

  // ---------- Línea de tiempo y series ----------

  function renderLanes() {
    const lanes = $('lanes');
    lanes.replaceChildren();
    if (!lengthMs || !result) return;
    const at = (ms) => `${Math.min(100, Math.max(0, (ms / lengthMs) * 100))}%`;
    // Las marcas que se pisan bajan a otra fila, para que todas se puedan pulsar.
    const width = lanes.clientWidth || 600;
    const rows = [];
    for (const mark of [...marks].sort((a, b) => a.t - b.t)) {
      const x = (mark.t / lengthMs) * width;
      let row = rows.find((r) => x - r.last >= 30);
      if (!row) {
        row = { last: 0, node: el('div', { class: 'lane' }) };
        rows.push(row);
      }
      row.last = x;
      const button = el('button', {
        class: 'mark', type: 'button', 'data-origin': mark.claim.origin, text: String(mark.index + 1),
        title: mark.evidence.note || mark.claim.text,
        'aria-label': `Afirmación ${mark.index + 1}, ${ORIGIN_LABEL[mark.claim.origin]}, ${seconds(mark.t)}`,
        onclick: () => goTo(mark.evidence, false),
      });
      button.style.left = at(mark.t);
      row.node.append(button);
    }
    lanes.append(...rows.map((r) => r.node));
    if (result.overlays.length) {
      const lane = el('div', { class: 'lane' });
      for (const o of result.overlays.slice(0, 500)) {
        const span = el('div', { class: 'span', title: o.label });
        span.style.left = at(o.t0);
        span.style.width = `calc(${at(o.t1)} - ${at(o.t0)})`;
        lane.append(span);
      }
      lanes.append(lane);
    }
  }

  function renderSeries() {
    charts = [];
    $('series').replaceChildren(...(result?.series ?? []).map((s) => {
      const canvas = el('canvas', { class: 'chart', role: 'img' });
      const values = s.pts.map((p) => p[1]);
      const min = values.reduce((a, b) => Math.min(a, b));
      const max = values.reduce((a, b) => Math.max(a, b));
      canvas.setAttribute('aria-label', `${s.name}: de ${min} a ${max} ${s.unit}, ${s.pts.length} muestras`);
      let hover;
      let scale = null;
      let head = 0;
      const draw = (t) => {
        head = t;
        scale = drawChart(canvas, s.pts, {
          x0: Math.min(0, s.pts[0][0]), x1: Math.max(lengthMs, s.pts.at(-1)[0]), head: t, hover, unit: s.unit,
          xLabel: (v) => `${Number((v / 1000).toFixed(2))} s`,
        });
      };
      canvas.addEventListener('pointermove', (e) => { hover = scale?.toX(e.offsetX); draw(head); });
      canvas.addEventListener('pointerleave', () => { hover = undefined; draw(head); });
      canvas.addEventListener('click', (e) => { if (scale) setTime(scale.toX(e.offsetX)); });
      new ResizeObserver(() => draw(head)).observe(canvas);
      charts.push({ draw });
      return el('div', { class: 'panel' },
        el('h2', { class: 'panel-head' }, el('span', { text: s.unit ? `${s.name} (${s.unit})` : s.name }), tag(s.origin)), canvas);
    }));
  }

  // ---------- Capas y espacio 3D ----------

  async function show(next) {
    mode = next;
    $('show-video').setAttribute('aria-pressed', String(next === 'video'));
    $('show-3d').setAttribute('aria-pressed', String(next === '3d'));
    $('an-video-stage').hidden = next !== 'video';
    $('an-3d-stage').hidden = next !== '3d';
    $('an-layers').hidden = next !== 'video';
    if (next === '3d') await showSpace(false);
    tick();
  }

  async function showSpace(keepView) {
    const signal = abort.signal;
    const mine = id;
    const empty = $('an-3d-empty');
    const legend = $('an-3d-legend');
    const problems = [];
    if (!space) {
      empty.hidden = false;
      empty.textContent = 'Cargando la nube de puntos…';
      legend.hidden = true;
      const load = async (name, parse) => {
        if (!has(name)) return null;
        try {
          return parse(await getText(fileUrl(mine, name), signal));
        } catch (e) {
          if (!signal.aborted) problems.push(`${name}: ${e.message}`);
          return null;
        }
      };
      const [cloud, path] = await Promise.all([load('cloud.ply', parsePly), load('path.jsonl', parsePathFile)]);
      if (signal.aborted) return;
      space = { cloud, path: path?.rows ?? null };
    }
    try {
      viewer ??= (await import('./viewer3d.js')).createViewer($('an-3d'), $('an-3d-labels'));
    } catch (e) {
      empty.hidden = false;
      empty.textContent = `No se pudo abrir el visor 3D: ${e.message}`;
      return;
    }
    if (signal.aborted) return;
    const some = viewer.set({ ...space, objects: result?.objects3d }, keepView);
    empty.hidden = some && !problems.length;
    empty.textContent = problems.length ? problems.join('\n') : 'Esta grabación no tiene datos 3D. Usa el modo Escaneo 3D del celular para crearlos.';
    legend.hidden = !some;
    const parts = ['Cuadros de 1 m'];
    if (space.cloud) parts.push(`${space.cloud.total.toLocaleString('es')} puntos, más claros con más confianza`);
    if (space.path?.length) parts.push('línea: recorrido del celular');
    legend.textContent = parts.join(' · ');
  }

  $('layer-track').addEventListener('change', async (e) => {
    if (e.target.checked && !track) {
      const signal = abort.signal;
      try {
        const { rows, bad } = parseTrackFile(await getText(fileUrl(id, 'track.jsonl'), signal));
        if (signal.aborted) return;
        track = rows;
        if (!rows.length) toast('El archivo del esqueleto no tiene detecciones', 'error');
        else if (bad) toast(`Líneas dañadas que se omitieron del esqueleto: ${bad}`, 'error');
      } catch (error) {
        if (signal.aborted) return;
        e.target.checked = false;
        toast(`No se pudo leer el esqueleto: ${error.message}`, 'error');
      }
    }
    tick();
  });
  $('layer-result').addEventListener('change', () => tick());
  $('show-video').addEventListener('click', () => show('video'));
  $('show-3d').addEventListener('click', () => show('3d'));
  $('an-copy').addEventListener('click', () => { if (id) copyOrder(id); });
  $('an-play').addEventListener('click', () => (playing() ? pause() : play()));
  const step = (n) => {
    pause();
    const fps = capture?.meta?.fps;
    setTime(now() + (n * 1000) / (isNum(fps) && fps > 0 ? fps : 30));
  };
  $('an-prev').addEventListener('click', () => step(-1));
  $('an-next').addEventListener('click', () => step(1));
  $('an-speed').addEventListener('change', (e) => { video.playbackRate = Number(e.target.value); });
  seek.addEventListener('input', () => setTime(Number(seek.value)));

  $('question-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!capture?.meta) return;
    const question = $('question').value.trim();
    try {
      await send('PUT', `/api/captures/${id}/question`, { question });
      capture.meta.question = question;
      $('question-note').textContent = 'Pregunta guardada';
    } catch (error) {
      $('question-note').textContent = `No se guardó: ${error.message}`;
    }
  });
  $('question').addEventListener('input', () => { $('question-note').textContent = ''; });

  video.addEventListener('loadedmetadata', () => {
    video.playbackRate = Number($('an-speed').value);
    if (Number.isFinite(video.duration)) setLength(video.duration * 1000);
    tick();
  });
  for (const event of ['play', 'pause', 'seeked', 'ended']) video.addEventListener(event, () => { if (id) tick(); });
  video.addEventListener('error', () => {
    if (id && video.error) banner(`El navegador no puede mostrar video.mp4 (error ${video.error.code}). El archivo sigue en la PC.`);
  });
  // mediaTime es la marca exacta del cuadro en pantalla: las superposiciones no se adelantan al video.
  if ('requestVideoFrameCallback' in video) {
    const onFrame = (_at, info) => {
      if (id && !video.paused) tick(info.mediaTime * 1000);
      video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
  } else {
    video.addEventListener('timeupdate', () => { if (id) tick(); });
  }
  new ResizeObserver(() => { if (id) tick(); }).observe(overlay);
  let lanesWidth = 0;
  new ResizeObserver(([entry]) => {
    if (entry.contentRect.width === lanesWidth) return;
    lanesWidth = entry.contentRect.width;
    renderLanes();
  }).observe($('lanes'));

  return {
    open, close,
    onResult(changed) { if (changed === id) loadResult(true); },
    get id() { return id; },
    /** Abierta antes de que el celular terminara de enviarla. */
    get waiting() { return capture !== null && !capture.complete; },
  };
}
