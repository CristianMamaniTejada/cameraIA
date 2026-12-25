// Lo mínimo de H.264 que necesita el panel, sobre un cuadro en Annex B.

/** Posición del primer byte de cada NAL (después de 00 00 01). */
export function* nals(data) {
  for (let i = 0; i + 3 < data.length; i++) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) {
      yield i + 3;
      i += 3;
    }
  }
}

/** Códec en el formato de WebCodecs (`avc1.PPCCLL`), leído del SPS. Null si el cuadro no lo trae. */
export function codecOf(data) {
  for (const at of nals(data)) {
    const type = data[at] & 0x1f;
    if (type === 7 && at + 3 < data.length) {
      return `avc1.${[1, 2, 3].map((k) => data[at + k].toString(16).padStart(2, '0')).join('')}`;
    }
    if (type === 1 || type === 5) return null; // ya empezó la imagen
  }
  return null;
}

// ---------- SPS sin espera ----------

/** Quita los bytes 03 que protegen los códigos de inicio. */
function unescape(nal) {
  const out = [];
  for (let i = 0; i < nal.length; i++) {
    if (nal[i] === 3 && i >= 2 && nal[i - 1] === 0 && nal[i - 2] === 0) continue;
    out.push(nal[i]);
  }
  return out;
}

function escape(bytes) {
  const out = [];
  let zeros = 0;
  for (const b of bytes) {
    if (zeros >= 2 && b <= 3) {
      out.push(3);
      zeros = 0;
    }
    out.push(b);
    zeros = b === 0 ? zeros + 1 : 0;
  }
  return out;
}

class Bits {
  constructor(bytes) {
    this.bytes = bytes;
    this.at = 0;
  }

  u(n) {
    let v = 0;
    for (let i = 0; i < n; i++, this.at++) {
      if (this.at >= this.bytes.length * 8) throw new RangeError('SPS incompleto');
      v = v * 2 + ((this.bytes[this.at >> 3] >> (7 - (this.at & 7))) & 1);
    }
    return v;
  }

  ue() {
    let zeros = 0;
    while (this.u(1) === 0) zeros++;
    return 2 ** zeros - 1 + this.u(zeros);
  }
}

const ueBits = (v) => {
  const code = (v + 1).toString(2);
  return '0'.repeat(code.length - 1) + code;
};

function skipHrd(bits) {
  const count = bits.ue() + 1;
  bits.u(8);
  for (let i = 0; i < count; i++) {
    bits.ue();
    bits.ue();
    bits.u(1);
  }
  bits.u(20);
}

function skipScaling(bits, count) {
  for (let i = 0; i < count; i++) {
    if (!bits.u(1)) continue;
    let next = 8;
    let last = 8;
    for (let j = 0; j < (i < 6 ? 16 : 64) && next !== 0; j++) {
      const k = bits.ue();
      next = (last + (k % 2 ? (k + 1) / 2 : -k / 2) + 256) % 256;
      if (next !== 0) last = next;
    }
  }
}

/**
 * Muchos celulares no dicen en el SPS que su video no reordena cuadros. Sin ese dato, el decodificador retiene varios
 * por si acaso (medido en Chromium con decodificación por hardware: 235 ms en vez de 1). Devuelve el NAL del SPS con el dato escrito, o el mismo si no hace falta.
 */
function lowDelaySps(nal) {
  const bytes = unescape(nal);
  const bits = new Bits(bytes);
  bits.u(8);
  const profile = bits.u(8);
  bits.u(16);
  bits.ue();
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
    const chroma = bits.ue();
    if (chroma === 3) bits.u(1);
    bits.ue();
    bits.ue();
    bits.u(1);
    if (bits.u(1)) skipScaling(bits, chroma === 3 ? 12 : 8);
  }
  bits.ue();
  const order = bits.ue();
  if (order === 0) {
    bits.ue();
  } else if (order === 1) {
    bits.u(1);
    bits.ue();
    bits.ue();
    for (let n = bits.ue(); n > 0; n--) bits.ue();
  }
  const references = bits.ue();
  bits.u(1);
  bits.ue();
  bits.ue();
  if (!bits.u(1)) bits.u(1);
  bits.u(1);
  if (bits.u(1)) for (let i = 0; i < 4; i++) bits.ue();

  const vuiAt = bits.at;
  let tail = '';
  if (bits.u(1)) {
    if (bits.u(1) && bits.u(8) === 255) bits.u(32);
    if (bits.u(1)) bits.u(1);
    if (bits.u(1)) {
      bits.u(4);
      if (bits.u(1)) bits.u(24);
    }
    if (bits.u(1)) {
      bits.ue();
      bits.ue();
    }
    if (bits.u(1)) bits.u(65);
    const nalHrd = bits.u(1);
    if (nalHrd) skipHrd(bits);
    const vclHrd = bits.u(1);
    if (vclHrd) skipHrd(bits);
    if (nalHrd || vclHrd) bits.u(1);
    bits.u(1);
    const limitsAt = bits.at;
    if (bits.u(1)) {
      bits.u(1);
      for (let i = 0; i < 4; i++) bits.ue();
      if (bits.ue() === 0) return nal;
    }
    bits.at = limitsAt;
  } else {
    bits.at = vuiAt;
    tail = '100000000'; // hay VUI, sin ninguno de sus ocho datos anteriores
  }
  // bitstream_restriction: ningún cuadro se reordena y solo se guardan los de referencia.
  tail += `11${ueBits(0)}${ueBits(0)}${ueBits(16)}${ueBits(16)}${ueBits(0)}${ueBits(references)}1`;
  let text = '';
  const end = bits.at;
  bits.at = 0;
  for (let i = 0; i < end; i++) text += bits.u(1);
  text += tail;
  text = text.padEnd(Math.ceil(text.length / 8) * 8, '0');
  const out = [];
  for (let i = 0; i < text.length; i += 8) out.push(parseInt(text.slice(i, i + 8), 2));
  return Uint8Array.from([bytes[0], ...escape(out.slice(1))]);
}

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Aplica `lowDelaySps` a los cuadros clave. Recuerda el último SPS, porque casi siempre es el mismo. */
export function createLowDelay() {
  let before = new Uint8Array();
  let after = before;
  return (data) => {
    const starts = [...nals(data.subarray(0, 512))]; // SPS y PPS van al principio y ocupan decenas de bytes
    const i = starts.findIndex((at) => (data[at] & 0x1f) === 7);
    if (i < 0 || i + 1 >= starts.length) return data;
    let end = starts[i + 1] - 3;
    while (data[end - 1] === 0) end--;
    const sps = data.subarray(starts[i], end);
    if (!same(sps, before)) {
      before = sps.slice();
      try {
        after = lowDelaySps(before);
      } catch {
        after = before; // un SPS que no se entiende se deja como vino
      }
    }
    if (after === before) return data;
    const out = new Uint8Array(data.length - sps.length + after.length);
    out.set(data.subarray(0, starts[i]));
    out.set(after, starts[i]);
    out.set(data.subarray(end), starts[i] + after.length);
    return out;
  };
}
