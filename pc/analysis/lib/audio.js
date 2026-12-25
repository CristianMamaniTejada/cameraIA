// Onda, golpes y pausas de sonido.
import { decodeAudio } from './media.js';
import { mean, quantile, round, runs } from './math.js';

const RATE = 16_000;
const dB = (power) => (power > 0 ? Math.max(-90, 10 * Math.log10(power)) : -90);

export async function analyzeAudio(file) {
  return analyzeSamples(await decodeAudio(file, RATE));
}

export function analyzeSamples(samples, rate = RATE) {
  const perMs = rate / 1000;
  const ms = Math.floor(samples.length / perMs);
  if (ms < 50) return null;

  // Potencia por milisegundo de la señal preenfatizada: un golpe tiene agudos que un zumbido o el viento no tienen.
  const attack = new Float32Array(ms);
  const level = new Float32Array(ms);
  let peak = 0;
  let clipped = 0;
  for (let i = 0; i < ms; i++) {
    let a = 0;
    let l = 0;
    for (let k = Math.round(i * perMs), end = Math.round((i + 1) * perMs); k < end; k++) {
      const s = samples[k] / 32768;
      const d = s - 0.95 * (k ? samples[k - 1] / 32768 : 0);
      a += d * d;
      l += s * s;
      const abs = Math.abs(s);
      if (abs > peak) peak = abs;
      if (abs > 0.999) clipped++;
    }
    attack[i] = a / perMs;
    level[i] = l / perMs;
  }

  const block = 20;
  const blocks = [];
  for (let i = 0; i + block <= ms; i += block) blocks.push({ t: i + block / 2, v: dB(mean(Array.from(level.subarray(i, i + block)))) });
  const levels = blocks.map((b) => b.v);
  const lo = quantile(levels, 0.1);
  const hi = quantile(levels, 0.95);

  const onsets = detectOnsets(attack);
  // Sin diferencia clara entre voz o sonido y fondo no se puede hablar de pausas.
  const contrast = hi - lo >= 12;
  const limit = lo + 0.35 * (hi - lo);
  const sounding = blocks.filter((b) => b.v >= limit);
  const pauses = contrast && sounding.length
    ? runs(blocks.filter((b) => b.t > sounding[0].t && b.t < sounding.at(-1).t), (b) => b.v < limit, 380)
      .map((p) => ({ t0_ms: p.t0_ms - block / 2, t1_ms: p.t1_ms + block / 2 }))
    : [];

  const bucket = Math.max(10, Math.ceil(ms / 1500));
  const wave = [];
  for (let i = 0; i < ms; i += bucket) {
    let top = 0;
    for (let k = Math.round(i * perMs), end = Math.min(samples.length, Math.round((i + bucket) * perMs)); k < end; k++) top = Math.max(top, Math.abs(samples[k]));
    wave.push([Math.round(i + bucket / 2), round(top / 32768, 4)]);
  }
  return {
    metrics: {
      duration_ms: ms,
      peak_dbfs: round(20 * Math.log10(Math.max(peak, 1e-5)), 1),
      noise_floor_dbfs: round(lo, 1),
      loud_dbfs: round(hi, 1),
      clipped_samples: clipped,
      onset_count: onsets.length,
      hit_count: onsets.filter((o) => o.kind === 'golpe').length,
      onsets,
      pauses_measurable: contrast,
      pause_count: pauses.length,
      pauses,
    },
    series: [{ name: 'Onda de audio', unit: 'pico 0-1', origin: 'medido', pts: wave }],
  };
}

/** Subida brusca respecto a los 50 ms anteriores. `golpe` = además se apaga rápido; `inicio` = el sonido continúa. */
function detectOnsets(attack) {
  const smooth = new Float32Array(attack.length);
  for (let i = 0; i < attack.length; i++) {
    smooth[i] = dB((attack[i] + (attack[i + 1] ?? 0) + (attack[i + 2] ?? 0)) / 3);
  }
  const floor = quantile(smooth, 0.2);
  const cumulative = new Float64Array(attack.length + 1);
  for (let i = 0; i < attack.length; i++) cumulative[i + 1] = cumulative[i] + attack[i];
  const average = (from, to) => {
    const a = Math.max(0, from);
    const b = Math.min(attack.length, to);
    return b > a ? dB((cumulative[b] - cumulative[a]) / (b - a)) : -90;
  };
  const out = [];
  for (let i = 0; i < smooth.length; i++) {
    const before = Math.max(average(i - 50, i - 2), floor);
    if (smooth[i] < before + 12 || smooth[i] < Math.max(floor + 15, -55)) continue;
    let top = i;
    for (let k = i; k < Math.min(i + 30, smooth.length); k++) if (smooth[k] > smooth[top]) top = k;
    // El instante es la primera subida a menos de 12 dB del pico: ignora el eco previo del códec.
    let start = i;
    while (start < top && smooth[start] < smooth[top] - 12) start++;
    const decay = smooth[top] - average(top + 90, top + 130);
    out.push({
      t_ms: start + 1,
      rise_db: round(smooth[top] - before, 1),
      level_dbfs: round(smooth[top], 1),
      kind: decay >= 12 ? 'golpe' : 'inicio',
    });
    i = top + 80;
  }
  return out;
}
