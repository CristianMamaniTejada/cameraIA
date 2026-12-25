// Hojas de fotogramas con el instante escrito en cada uno.
import { decode, fit, writeJpeg } from './media.js';

// Letra de 5x7: evita depender de que haya una fuente instalada.
const GLYPHS = Object.fromEntries(`
0 0E1113151911 0E|1 040C04040404 0E|2 0E1101020408 1F|3 1F0204020111 0E|4 02060A121F02 02|5 1F101E010111 0E|6 0608101E1111 0E
7 1F0102040808 08|8 0E11110E1111 0E|9 0E11110F0102 0C|A 0E11111F1111 11|B 1E11111E1111 1E|C 0E1110101011 0E|D 1C1211111112 1C
E 1F10101E1010 1F|F 1F10101E1010 10|G 0E1110171111 0F|H 1111111F1111 11|I 0E0404040404 0E|J 070202020212 0C|K 111214181412 11
L 101010101010 1F|M 111B15151111 11|N 111119151311 11|O 0E1111111111 0E|P 1E11111E1010 10|Q 0E1111111512 0D|R 1E11111E1412 11
S 0F10100E0101 1E|T 1F0404040404 04|U 111111111111 0E|V 11111111110A 04|W 111111151515 0A|X 11110A040A11 11|Y 1111110A0404 04
Z 1F0102040810 1F|. 00000000000C 0C|- 0000001F0000 00`.trim().split(/[|\n]/).map((g) => [g[0], Buffer.from(g.slice(2).replace(' ', ''), 'hex')]));

const LABEL = 20;

function drawText(rgb, width, text, x0, y0, scale = 2) {
  let x = x0;
  for (const c of text.toUpperCase()) {
    const glyph = GLYPHS[c];
    if (glyph) {
      for (let r = 0; r < 7 * scale; r++) {
        for (let k = 0; k < 5 * scale; k++) {
          if (!((glyph[Math.floor(r / scale)] >> (4 - Math.floor(k / scale))) & 1)) continue;
          const at = ((y0 + r) * width + x + k) * 3;
          rgb[at] = 0x5e;
          rgb[at + 1] = 0xea;
          rgb[at + 2] = 0xd4;
        }
      }
    }
    x += 6 * scale;
  }
}

/** Reparto de columnas que deja los fotogramas más grandes dentro de una hoja de size x size. */
export function layout(count, width, height, { size = 1500, zoom = 1 } = {}) {
  let best = null;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const tile = fit(width, height, Math.floor(size / cols) - 4, Math.floor(size / rows) - LABEL - 4, zoom);
    if (!best || tile.w > best.tile.w) best = { cols, rows, tile };
  }
  return best;
}

/** `tiles`: [{ rgb, t, tag }], todos de tamaño tile. */
async function writeSheet(file, tiles, { cols, rows, tile }) {
  const cw = tile.w + 4;
  const ch = tile.h + LABEL + 4;
  const width = cols * cw;
  const rgb = Buffer.alloc(width * rows * ch * 3, 0x10);
  tiles.forEach(({ rgb: pixels, t, tag }, i) => {
    const x = (i % cols) * cw + 2;
    const y = Math.floor(i / cols) * ch + 2;
    const room = Math.floor(tile.w / 12);
    drawText(rgb, width, `${(t / 1000).toFixed(3)}S ${tag ?? ''}`.slice(0, room), x, y + 2);
    for (let r = 0; r < tile.h; r++) pixels.copy(rgb, ((y + LABEL + r) * width + x) * 3, r * tile.w * 3, (r + 1) * tile.w * 3);
  });
  await writeJpeg(file, rgb, width, rows * ch);
}

const chunk = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** Hojas con los cuadros exactos de `wanted` [{ t, tag }]; `gap` es la separación típica entre cuadros. */
export async function sheetsAt(file, info, wanted, gap, target, perSheet = 12) {
  const written = [];
  const groups = chunk(wanted, perSheet);
  for (const [n, group] of groups.entries()) {
    const plan = layout(groups.length > 1 ? perSheet : group.length, info.width, info.height);
    const tiles = [];
    // De cuatro en cuatro: cada búsqueda abre su propio decodificador y la PC tiene poca memoria.
    for (const part of chunk(group, 4)) {
      tiles.push(...await Promise.all(part.map(async ({ t, tag }) => {
        let rgb = null;
        const { times } = await decode(file, {
          w: plan.tile.w, h: plan.tile.h, format: 'rgb24', startMs: Math.max(0, t - gap / 2), maxFrames: 1,
          onFrame: (b) => { rgb ??= Buffer.from(b); },
        });
        return rgb && { rgb, t: times[0], tag };
      })));
    }
    const name = target(n + 1);
    await writeSheet(name, tiles.filter(Boolean), { ...plan, rows: Math.ceil(group.length / plan.cols) });
    written.push(name);
  }
  return written;
}

/** Todos los cuadros reales de una ventana, separados al menos 1/fps, con recorte opcional en píxeles. */
export async function sheetsWindow(file, info, { startMs, durationMs, fps, crop, max }, target) {
  const width = crop ? crop[0] : info.width;
  const height = crop ? crop[1] : info.height;
  const expected = Math.min(max, Math.max(1, Math.ceil((durationMs / 1000) * fps)));
  const perSheet = Math.min(12, expected);
  const plan = layout(perSheet, width, height, { zoom: 3 });
  const frames = [];
  const { times } = await decode(file, {
    w: plan.tile.w, h: plan.tile.h, format: 'rgb24', startMs, durationMs, crop, maxFrames: max,
    select: { expr: `isnan(prev_selected_t)+gte(t-prev_selected_t\\,${0.95 / fps})`, timesAfter: true },
    onFrame: (b) => frames.push(Buffer.from(b)),
  });
  const written = [];
  for (const [n, group] of chunk(frames.map((rgb, i) => ({ rgb, t: times[i] })), perSheet).entries()) {
    const name = target(n + 1);
    await writeSheet(name, group, { ...plan, rows: Math.ceil(group.length / plan.cols) });
    written.push(name);
  }
  return { files: written, times };
}

/** Reparte los fotogramas entre cobertura uniforme (el más nítido de cada tramo) y momentos con interés. */
export function chooseFrames(rows, events, max) {
  const end = rows.at(-1).t;
  const start = rows[0].t;
  const minGap = Math.max(120, (end - start) / (max * 4));
  const chosen = [];
  const add = (t, tag) => {
    if (chosen.length >= max || chosen.some((c) => Math.abs(c.t - t) < minGap)) return false;
    chosen.push({ t, tag });
    return true;
  };
  const nearest = (t) => rows.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a)).t;

  const cover = Math.min(Math.ceil(max / 2), Math.max(4, Math.ceil((end - start) / 1000)));
  const span = (end - start) / cover;
  const base = [];
  for (let i = 0; i < cover; i++) {
    const inside = rows.filter((r) => r.t >= start + i * span && r.t <= start + (i + 1) * span);
    if (inside.length) base.push(inside.reduce((a, b) => (b.sharpness > a.sharpness ? b : a)).t);
  }
  // Turnos por tipo: diez golpes seguidos no dejan sin sitio al único corte.
  const kinds = [...Map.groupBy(events, (e) => e.tag).values()].map((list) => list.sort((a, b) => b.score - a.score));
  const room = max - base.length;
  for (let i = 0; chosen.length < room && kinds.some((k) => i < k.length); i++) {
    for (const k of kinds) if (i < k.length && chosen.length < room) add(nearest(k[i].t), k[i].tag);
  }
  base.forEach((t) => add(t, ''));
  return chosen.sort((a, b) => a.t - b.t);
}
