// Métricas por píxel: brillo, nitidez, movimiento, cortes y región que se mueve.
import { decode, fit } from './media.js';
import { limit, median, peaks, quantile, round, runs, speeds, spread } from './math.js';

const MAX_FRAMES = 12_000;
const CHANGED = 18; // niveles de gris: por encima del ruido normal de la cámara ya reducida

export async function analyzeVideo(file, info) {
  const { w, h } = fit(info.width, info.height, 640, 640);
  const total = w * h;
  const step = Math.max(1, Math.ceil((info.duration_ms / 1000) * info.expectedFps / MAX_FRAMES));
  let prev = new Uint8Array(total);
  let current = new Uint8Array(total);
  let prevHist = null;
  const rows = [];

  const { times } = await decode(file, {
    w, h, format: 'gray',
    select: step > 1 ? { expr: `not(mod(n\\,${step}))` } : undefined,
    onFrame(buffer) {
      current.set(buffer);
      const hist = new Uint32Array(32);
      let sum = 0;
      for (let i = 0; i < total; i++) {
        sum += current[i];
        hist[current[i] >> 3]++;
      }
      // Varianza del laplaciano: cae cuando la imagen está desenfocada o movida.
      let ls = 0;
      let ls2 = 0;
      for (let y = 1; y < h - 1; y++) {
        for (let i = y * w + 1, end = i + w - 2; i < end; i++) {
          const l = 4 * current[i] - current[i - 1] - current[i + 1] - current[i - w] - current[i + w];
          ls += l;
          ls2 += l * l;
        }
      }
      const inner = (w - 2) * (h - 2);
      const row = { brightness: sum / total, sharpness: ls2 / inner - (ls / inner) ** 2, motion: null, hist: null, area: 0, x: 0, y: 0 };
      if (prevHist) {
        let diff = 0;
        let count = 0;
        let sx = 0;
        let sy = 0;
        for (let y = 0, i = 0; y < h; y++) {
          for (let x = 0; x < w; x++, i++) {
            const d = Math.abs(current[i] - prev[i]);
            diff += d;
            if (d > CHANGED) {
              count++;
              sx += x;
              sy += y;
            }
          }
        }
        let hd = 0;
        for (let i = 0; i < 32; i++) hd += Math.abs(hist[i] - prevHist[i]);
        row.motion = diff / total;
        row.hist = hd / (2 * total);
        row.area = count / total;
        row.x = (sx / count + 0.5) / w;
        row.y = (sy / count + 0.5) / h;
      }
      rows.push(row);
      prevHist = hist;
      [prev, current] = [current, prev];
    },
  });
  rows.forEach((r, i) => { r.t = times[i * step]; });
  return summarize(rows, times, info, step);
}

export function timing(times) {
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  const typical = median(gaps);
  if (!typical) return { frames: times.length, fps_real: null, dropped_frames: null, longest_gap_ms: null, gaps: [] };
  const long = gaps.map((g, i) => ({ t_ms: Math.round(times[i]), missing: Math.round(g / typical) - 1, g })).filter((g) => g.g > 1.5 * typical);
  return {
    frames: times.length,
    fps_real: round(((times.length - 1) * 1000) / (times.at(-1) - times[0]), 2),
    fps_nominal: round(1000 / typical, 2),
    // Un cuadro que llega tarde y el siguiente pegado a él no es una pérdida: el total no puede superar lo que falta en conjunto.
    dropped_frames: Math.max(0, Math.min(
      long.reduce((s, g) => s + g.missing, 0),
      Math.round((times.at(-1) - times[0]) / typical) - (times.length - 1),
    )),
    longest_gap_ms: round(Math.max(...long.map((g) => g.g), typical), 1),
    gaps: long.sort((a, b) => b.g - a.g).slice(0, 20).map(({ t_ms, missing }) => ({ t_ms, missing })).sort((a, b) => a.t_ms - b.t_ms),
  };
}

function summarize(rows, times, info, step) {
  const moving = rows.filter((r) => r.motion !== null);
  const motions = moving.map((r) => r.motion);
  const cuts = moving.filter((r, i) => {
    if (r.hist < 0.35 || r.motion < 12) return false;
    const near = motions.slice(Math.max(0, i - 5), i).concat(motions.slice(i + 1, i + 6));
    return r.motion > 4 * (median(near) ?? 0);
  });
  const isCut = new Set(cuts);
  const usable = moving.filter((r) => !isCut.has(r));
  const motionMedian = median(usable.map((r) => r.motion)) ?? 0;
  const motionPeaks = peaks(usable.map((r) => ({ t: r.t, v: r.motion })), Math.max(1, motionMedian + 4 * (spread(usable.map((r) => r.motion)) ?? 0)), 300);

  // La diferencia entre dos cuadros ocupa la posición vieja y la nueva: su centro corresponde al instante medio.
  const region = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (r.area > 0.0004 && r.area < 0.35 && !isCut.has(r)) {
      region.push({ t: (r.t + rows[i - 1].t) / 2, x: r.x * info.width, y: r.y * info.height });
    }
  }
  const regionSpeed = speeds(region, { radius: 3 });
  const global = usable.filter((r) => r.area >= 0.35).length;

  const sharp = rows.map((r) => r.sharpness);
  const blurLimit = 0.35 * quantile(sharp, 0.75);
  const series = (name, unit, key, digits) => ({
    name, unit, origin: 'medido',
    pts: limit(rows.filter((r) => r[key] !== null).map((r) => [Math.round(r.t), round(r[key], digits)])),
  });
  return {
    rows,
    metrics: {
      ...timing(times),
      width: info.width, height: info.height, codec: info.codec, duration_ms: Math.round(info.duration_ms),
      analyzed_every: step,
      brightness_mean: round(rows.reduce((s, r) => s + r.brightness, 0) / rows.length, 1),
      brightness_min: round(Math.min(...rows.map((r) => r.brightness)), 1),
      brightness_max: round(Math.max(...rows.map((r) => r.brightness)), 1),
      sharpness_median: round(median(sharp), 1),
      blurry_segments: runs(rows, (r) => r.sharpness < blurLimit, 200),
      repeated_frames: usable.filter((r) => r.motion < 0.02).length,
      cuts: cuts.map((r) => ({ t_ms: Math.round(r.t) })),
      motion_median: round(motionMedian, 2),
      motion_peaks: motionPeaks.map((p) => ({ t_ms: Math.round(p.t), value: round(p.v, 2) })),
      moving_region: {
        note: 'Centro de los píxeles que cambian entre cuadros. Solo equivale a un objeto si se mueve uno y la cámara está quieta.',
        samples: region.length,
        whole_image_moving_frames: global,
        speed_median_px_s: round(median(regionSpeed.map((s) => s.v)), 1),
        speed_max_px_s: regionSpeed.length ? round(Math.max(...regionSpeed.map((s) => s.v)), 1) : null,
      },
    },
    series: [
      series('Brillo', '0-255', 'brightness', 1),
      series('Nitidez', 'varianza', 'sharpness', 1),
      series('Movimiento', '0-255', 'motion', 2),
      ...(regionSpeed.length ? [{ name: 'Velocidad de la región móvil', unit: 'px/s', origin: 'estimado', pts: limit(regionSpeed.map((s) => [Math.round(s.t), round(s.v, 1)])) }] : []),
    ],
    paths: region.length > 2 ? [{
      name: 'Región móvil', origin: 'medido',
      pts: limit(region.map((p) => [Math.round(p.t), round(p.x / info.width, 4), round(p.y / info.height, 4)])),
    }] : [],
  };
}
