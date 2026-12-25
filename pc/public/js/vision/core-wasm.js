// Envoltorio de cameraia_core.wasm (rust/core/src/wasm.rs). Sirve igual en el worker y en las pruebas de Node.
const MAX_BLOBS = 1024;

/** Memoria reutilizable dentro del módulo. */
function region(core) {
  let start = 0;
  let bytes = 0;
  return (size) => {
    if (size <= bytes) return start;
    if (start) core.cam_free(start, bytes);
    start = core.cam_alloc(size);
    bytes = start ? size : 0;
    if (!start) throw new Error('No hay memoria para el cálculo');
    return start;
  };
}

/** `module` es un WebAssembly.Module ya compilado. */
export async function createCore(module) {
  const { exports: core } = await WebAssembly.instantiate(module, {});
  const input = region(core);
  const output = region(core);

  // La vista se crea en cada uso: cuando la memoria crece, las anteriores dejan de valer.
  const load = (rgba) => {
    const start = input(rgba.length);
    new Uint8Array(core.memory.buffer, start, rgba.length).set(rgba);
    return [start, rgba.length];
  };
  const check = (code) => {
    if (code < 0) throw new Error('El cálculo rechazó la imagen');
    return code;
  };

  return {
    /** Imagen RGBA del mismo tamaño, transparente donde no hay borde. */
    edges(rgba, w, h, threshold) {
      const size = w * h * 4;
      const out = output(size);
      check(core.cam_edges(...load(rgba), w, h, threshold, out, size));
      return new Uint8ClampedArray(core.memory.buffer, out, size).slice();
    },
    /** Cajas `{x,y,w,h}` de 0 a 1. `minArea` es la fracción mínima de la imagen. */
    blobs(rgba, w, h, minArea) {
      const size = MAX_BLOBS * 16;
      const out = output(size);
      const count = check(core.cam_blobs(...load(rgba), w, h, minArea, out, size));
      const v = new Float32Array(core.memory.buffer, out, count * 4);
      return Array.from({ length: count }, (_, i) => ({ x: v[i * 4], y: v[i * 4 + 1], w: v[i * 4 + 2], h: v[i * 4 + 3] }));
    },
    /** false si en esa caja no hay nada que seguir. */
    trackerInit(rgba, w, h, box) {
      return core.cam_tracker_init(...load(rgba), w, h, box.x, box.y, box.w, box.h) === 0;
    },
    /** `{x,y,w,h,confidence}`, o null si el objeto está perdido. */
    trackerUpdate(rgba, w, h) {
      const out = output(20);
      if (check(core.cam_tracker_update(...load(rgba), w, h, out, 20)) === 0) return null;
      const [x, y, bw, bh, confidence] = new Float32Array(core.memory.buffer, out, 5);
      return { x, y, w: bw, h: bh, confidence };
    },
  };
}
