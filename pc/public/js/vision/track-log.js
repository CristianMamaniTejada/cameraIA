// Esqueleto de cada grabación en memoria, con el formato de track.jsonl, hasta que el panel lo sube.
const LIMIT = 192 * 1024 * 1024; // caracteres ASCII: unos 40 minutos con manos y cuerpo, o 8 con rostro
const MAX_KEPT = 3;

export const trackLine = ({ t_ns, hands, pose, face }) => `${JSON.stringify({ t_ns, hands, pose, face })}\n`;

export function createTrackLog(limit = LIMIT) {
  const kept = new Map(); // id → líneas
  let current = null;
  let size = 0;
  let full = false;

  const drop = (id) => {
    for (const line of kept.get(id) ?? []) size -= line.length;
    kept.delete(id);
  };

  return {
    /** `id` empieza o sigue una grabación; null la termina. */
    start(id) {
      current = id;
      full = false;
      if (id === null || kept.has(id)) return;
      kept.set(id, []);
      if (kept.size > MAX_KEPT) drop(kept.keys().next().value);
    },
    add(track) {
      if (current === null || full) return;
      const line = trackLine(track);
      if (size + line.length > limit) {
        full = true;
        return;
      }
      size += line.length;
      kept.get(current).push(line);
    },
    /** Texto JSONL terminado en salto de línea, o null. Lo borra de memoria. */
    take(id) {
      const text = kept.get(id)?.join('');
      drop(id);
      if (id === current) kept.set(id, []); // sigue grabando: lo que venga será otro tramo
      return text || null;
    },
    get active() { return current !== null; },
    get full() { return full; },
  };
}
