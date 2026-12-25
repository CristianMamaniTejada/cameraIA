// Decodifica el video en vivo sin acumular retraso: H.264 con WebCodecs y JPEG de respaldo.
import { codecOf, createLowDelay } from './h264.js';

/** Cuadros esperando en el decodificador a partir de los cuales conviene saltar al siguiente cuadro clave. */
const MAX_QUEUE = 6;
const ACCELERATION = ['prefer-hardware', 'no-preference'];

/** Lee la cabecera del contrato. Devuelve null si el binario no la cumple. */
export function readFrame(buffer) {
  if (buffer.byteLength < 12) return null;
  const view = new DataView(buffer);
  if (view.getUint8(0) === 0) {
    return { kind: 0, key: true, turns: 0, tNs: Number(view.getBigInt64(0)), sendUs: null, data: new Uint8Array(buffer, 8) };
  }
  if (view.getUint8(0) !== 1 || buffer.byteLength < 21) return null;
  return {
    kind: 1, key: (view.getUint8(1) & 1) === 1, turns: view.getUint8(2) & 3,
    tNs: Number(view.getBigInt64(4)), sendUs: view.getUint32(12), data: new Uint8Array(buffer, 16),
  };
}

/**
 * `onImage(imagen, cuadro)` recibe un VideoFrame o un ImageBitmap y pasa a ser su dueño: debe cerrarlo.
 * `needKey()` pide un cuadro clave al celular. `onFail(texto)` avisa cuando este navegador no puede con el video.
 */
export function createDecoder({ onImage, needKey, onFail }) {
  let decoder = null;
  let codec = null;
  let waiting = true; // hasta el próximo cuadro clave no hay nada que decodificar
  let attempt = 0;
  let worked = false;
  const lowDelay = createLowDelay();
  let inside = new Map(); // marca del cuadro en µs: cabecera
  let jpeg = null;
  let decodingJpeg = false;

  function close() {
    if (decoder && decoder.state !== 'closed') decoder.close();
    decoder = null;
    inside = new Map();
    waiting = true;
  }

  function open(name) {
    close();
    if (name !== codec) attempt = 0;
    codec = name;
    worked = false;
    const mine = new VideoDecoder({
      output(image) {
        const frame = inside.get(image.timestamp);
        if (mine !== decoder || !frame) {
          image.close();
          return;
        }
        for (const t of inside.keys()) if (t <= image.timestamp) inside.delete(t);
        worked = true;
        onImage(image, frame);
      },
      error(e) {
        if (mine !== decoder) return;
        close();
        if (!worked) attempt++;
        if (attempt < ACCELERATION.length) needKey();
        else onFail(`Este navegador no pudo decodificar el video (${codec}): ${e.message}`);
      },
    });
    decoder = mine;
    // Sin `description`, WebCodecs espera Annex B con SPS y PPS dentro de cada cuadro clave.
    mine.configure({ codec: name, optimizeForLatency: true, hardwareAcceleration: ACCELERATION[attempt] });
  }

  function h264(frame) {
    if (frame.key) {
      const name = codecOf(frame.data);
      if (!name) return;
      if (name === codec && attempt >= ACCELERATION.length) return;
      // Con la cola llena, lo atrasado ya no sirve: el cuadro clave permite empezar de nuevo desde aquí.
      if (!decoder || name !== codec || decoder.decodeQueueSize > MAX_QUEUE) open(name);
      waiting = false;
    } else if (waiting) {
      return;
    } else if (decoder.decodeQueueSize > MAX_QUEUE) {
      waiting = true;
      needKey();
      return;
    }
    const timestamp = Math.round(frame.tNs / 1000);
    const { data, ...head } = frame;
    inside.set(timestamp, head);
    decoder.decode(new EncodedVideoChunk({ type: frame.key ? 'key' : 'delta', timestamp, data: frame.key ? lowDelay(data) : data }));
  }

  /** De a uno y siempre el más nuevo: cada JPEG es independiente. */
  async function nextJpeg() {
    if (decodingJpeg || !jpeg) return;
    decodingJpeg = true;
    const { data, ...head } = jpeg;
    jpeg = null;
    try {
      onImage(await createImageBitmap(new Blob([data], { type: 'image/jpeg' })), head);
    } catch {
      // Un JPEG dañado se descarta: el siguiente llega en milisegundos.
    } finally {
      decodingJpeg = false;
      nextJpeg();
    }
  }

  return {
    push(frame) {
      if (frame.kind === 1) {
        h264(frame);
      } else {
        jpeg = frame;
        nextJpeg();
      }
    },
    /** Celular desconectado o cambiado. */
    reset() {
      close();
      codec = null;
      attempt = 0;
      jpeg = null;
    },
    get queue() { return decoder?.decodeQueueSize ?? 0; },
  };
}
