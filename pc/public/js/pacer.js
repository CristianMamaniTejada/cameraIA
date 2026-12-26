// Ritmo del video. Los cuadros salen del celular cada 33 ms, pero la red y el decodificador los entregan a saltos: aquí
// cada uno espera lo justo para mostrarse con la misma separación con que se capturó.

const MEMORY = 90; // cuadros con los que se mide cuánto varía la llegada: tres segundos
const MAX_WAIT = 30; // ms: antes que acumular más retraso que esto, se acepta un salto
const LATE = 0.6; // a qué parte de los cuadros se espera: con más, el video se atrasa sin verse más parejo
const EASE = 0.08; // la espera cambia de a poco: un ajuste brusco también se vería como un salto
const RESET_MS = 500; // un corte así de largo empieza de nuevo
const MAX_QUEUE = 4;
const HALF = 8; // ms: medio refresco de una pantalla de 60 Hz

/** `drop(cuadro)` recibe los que nunca se mostrarán. Los tiempos son los de `requestAnimationFrame`, en ms. */
export function createPacer({ drop }) {
  let queue = [];
  let offsets = []; // llegada menos captura: el mínimo es el camino sin tropiezos
  let delay = null; // lo que se suma a la captura para saber cuándo mostrar
  let last = null; // { at, t }: el último mostrado y su momento de captura

  function clear() {
    queue.forEach(drop);
    [queue, offsets, delay, last] = [[], [], null, null];
  }

  return {
    clear,
    get waiting() { return queue.length > 0; },
    push(frame, now) {
      const t = frame.tNs / 1e6;
      const newest = queue.at(-1)?.tNs / 1e6 || last?.t;
      if (newest !== undefined && (t <= newest || t - newest > RESET_MS)) clear(); // otro celular, otro reloj o un corte
      offsets = [...offsets, now - t].slice(-MEMORY);
      const sorted = [...offsets].sort((a, b) => a - b);
      const wanted = Math.min(sorted[Math.floor((sorted.length - 1) * LATE)], sorted[0] + MAX_WAIT);
      delay = delay === null || Math.abs(wanted - delay) > MAX_WAIT * 2 ? wanted : delay + (wanted - delay) * EASE;
      queue.push(frame);
      while (queue.length > MAX_QUEUE) drop(queue.shift());
    },
    /** El cuadro que toca en este refresco, o null si sigue el anterior. */
    take(now) {
      let chosen = null;
      while (queue.length) {
        const t = queue[0].tNs / 1e6;
        // Si ya pasó el mismo tiempo que entre las dos capturas, se muestra aunque falte un poco; si no, se le exige más.
        // Sin esto, un cuadro que cae justo entre dos refrescos saltaría de uno al otro.
        const since = chosen ? { at: now, t: chosen.tNs / 1e6 } : last;
        const onBeat = !since || now - since.at >= t - since.t - HALF / 2;
        if (now - (t + delay) < (onBeat ? -HALF : HALF)) break;
        if (chosen) drop(chosen);
        chosen = queue.shift();
      }
      if (chosen) last = { at: now, t: chosen.tNs / 1e6 };
      return chosen;
    },
  };
}
