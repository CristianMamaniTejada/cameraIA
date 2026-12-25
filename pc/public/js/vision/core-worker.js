// Bordes, conteo y seguimiento en su propio hilo, con el núcleo de Rust. Atiende un cuadro a la vez.
import { createCore } from './core-wasm.js';

const canvas = new OffscreenCanvas(1, 1);
const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
let module = null;
let core = null;
let frame = null; // último cuadro leído: { data, width, height }

async function start() {
  let bytes;
  try {
    const res = await fetch('/wasm/cameraia_core.wasm');
    if (!res.ok) throw new Error(String(res.status));
    bytes = await res.arrayBuffer();
  } catch {
    throw new Error('Falta el archivo cameraia_core.wasm en esta PC. Sin él no funcionan Rastrear, Contar piezas ni Bordes.');
  }
  module = await WebAssembly.compile(bytes);
  core = await createCore(module);
}

function read(bitmap) {
  if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
  }
  ctx.drawImage(bitmap, 0, 0);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

async function run({ tool, options, target }) {
  const { data, width, height } = frame;
  if (target) return { started: core.trackerInit(data, width, height, target) };
  if (tool === 'track') return { box: options.following ? core.trackerUpdate(data, width, height) : null };
  if (tool === 'count') return { boxes: core.blobs(data, width, height, options.minArea) };
  const edges = new ImageData(core.edges(data, width, height, options.threshold), width, height);
  return { edges: await createImageBitmap(edges) };
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      await start();
      self.postMessage({ type: 'ready' });
      return;
    }
    if (data.bitmap) frame = read(data.bitmap);
    const result = await run(data);
    self.postMessage({ type: 'result', ...result }, result.edges ? [result.edges] : []);
  } catch (e) {
    // Una trampa de WebAssembly deja la instancia en un estado desconocido: se empieza con otra.
    if (e instanceof WebAssembly.RuntimeError) core = await createCore(module);
    self.postMessage({ type: 'error', message: String(e?.message ?? e).slice(0, 300) });
  } finally {
    data.bitmap?.close();
  }
};
