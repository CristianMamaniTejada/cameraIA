// Gráfica de una sola serie: ejes, línea, cabezal y lectura del punto señalado.
import { nearest } from './result.js';
import { COLORS, fitCanvas, MONO } from './util.js';

const PAD = { left: 54, right: 12, top: 12, bottom: 24 };

/** Marcas redondas (1, 2 o 5 por potencia de diez) dentro del intervalo. */
export function ticks(min, max, count) {
  const span = max - min;
  if (!(span > 0)) return [min];
  const raw = span / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw);
  const out = [];
  for (let i = Math.ceil(min / step - 1e-9); i * step <= max + step * 1e-9; i++) out.push(i * step + 0);
  return out;
}

export function compact(v) {
  const abs = Math.abs(v);
  if (abs !== 0 && (abs >= 1e5 || abs < 1e-3)) return v.toExponential(1);
  return String(Number(v.toFixed(abs >= 100 ? 0 : abs >= 1 ? 2 : 3)));
}

/**
 * pts = [[x, y]] ordenados por x. Opciones: x0, x1 (dominio), y0, y1 (fijos), xLabel(v), head (x del cabezal),
 * hover (x señalado), unit, gap (separación en x a partir de la cual se corta la línea).
 */
export function drawChart(canvas, pts, o) {
  const { ctx, w, h } = fitCanvas(canvas);
  if (w < 80 || h < 60) return null;
  let { y0, y1 } = o;
  if (y0 === undefined) {
    y0 = Infinity;
    y1 = -Infinity;
    for (const p of pts) {
      if (p[1] < y0) y0 = p[1];
      if (p[1] > y1) y1 = p[1];
    }
    const margin = (y1 - y0) * 0.08 || Math.abs(y0) * 0.1 || 1;
    y0 -= margin;
    y1 += margin;
  }
  const area = { x: PAD.left, y: PAD.top, w: w - PAD.left - PAD.right, h: h - PAD.top - PAD.bottom };
  const spanX = o.x1 - o.x0 || 1;
  const X = (v) => area.x + ((v - o.x0) / spanX) * area.w;
  const Y = (v) => area.y + area.h - ((v - y0) / (y1 - y0)) * area.h;

  ctx.font = `12px ${MONO}`;
  ctx.lineWidth = 1;
  ctx.strokeStyle = COLORS.line;
  ctx.fillStyle = COLORS.soft;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  for (const t of ticks(y0, y1, 4)) {
    const y = Math.round(Y(t)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(area.x, y);
    ctx.lineTo(area.x + area.w, y);
    ctx.stroke();
    ctx.fillText(compact(t), area.x - 8, y);
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const t of ticks(o.x0, o.x1, Math.max(2, Math.floor(area.w / 90)))) {
    const label = o.xLabel(t);
    const half = ctx.measureText(label).width / 2;
    ctx.fillText(label, Math.min(Math.max(X(t), area.x + half), area.x + area.w - half), area.y + area.h + 8);
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(area.x, area.y, area.w, area.h);
  ctx.clip();
  ctx.strokeStyle = COLORS.accent;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  let last = null;
  for (const p of pts) {
    if (last === null || (o.gap && p[0] - last > o.gap)) ctx.moveTo(X(p[0]), Y(p[1]));
    else ctx.lineTo(X(p[0]), Y(p[1]));
    last = p[0];
  }
  ctx.stroke();
  if (pts.length === 1) {
    ctx.fillStyle = COLORS.accent;
    ctx.beginPath();
    ctx.arc(X(pts[0][0]), Y(pts[0][1]), 4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  const marker = o.hover ?? o.head;
  if (marker !== undefined && marker >= o.x0 && marker <= o.x1) {
    ctx.strokeStyle = COLORS.text;
    ctx.beginPath();
    ctx.moveTo(X(marker), area.y);
    ctx.lineTo(X(marker), area.y + area.h);
    ctx.stroke();
    // Solo se lee un valor que exista cerca; no se inventa uno entre muestras lejanas.
    const near = nearest(pts, marker, (p) => p[0], spanX / 40);
    if (near) {
      ctx.fillStyle = COLORS.text;
      ctx.beginPath();
      ctx.arc(X(near[0]), Y(near[1]), 3.5, 0, Math.PI * 2);
      ctx.fill();
      const label = `${compact(near[1])}${o.unit ? ` ${o.unit}` : ''}`;
      const width = ctx.measureText(label).width + 10;
      const x = X(near[0]) + 10 + width > area.x + area.w ? X(near[0]) - 10 - width : X(near[0]) + 10;
      const y = Math.min(Math.max(Y(near[1]) - 9, area.y), area.y + area.h - 18);
      ctx.fillStyle = COLORS.bg;
      ctx.fillRect(x, y, width, 18);
      ctx.fillStyle = COLORS.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + 5, y + 9);
    }
  }
  return { toX: (px) => o.x0 + ((px - area.x) / area.w) * spanX };
}

