// Mejora de imagen de la vista en vivo: nitidez y luz en una sola pasada de WebGL2. No toca lo que recibe la visión.
//
// Nitidez: adaptada de FidelityFX CAS (ffx-cas/ffx_cas.h, sin escalado), https://github.com/GPUOpen-Effects/FidelityFX-CAS
// Cambios: aquí el 0 no hace nada (en CAS ya afila algo) y se usa la división y la raíz exactas. Su licencia, MIT:
//
//   Copyright (c) 2020 Advanced Micro Devices, Inc. All rights reserved.
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
//   documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
//   rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
//   persons to whom the Software is furnished to do so, subject to the following conditions:
//   The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
//   Software.
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
//   WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
//   COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
//   OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
//
// Luz: curva propia. Multiplicar los tres canales por lo mismo, para no cambiar el tono, es la idea de HighlightShadow
// de GPUImage (Brad Larson, BSD de 3 cláusulas); de ahí no hay código copiado.

/** Peso máximo de cada vecino, el mismo tope que CAS: con más aparecen halos. */
export const MAX_PEAK = 0.2;
/** Cuánto sube la luz como máximo. Con más, la curva se aplana y los medios tonos pierden contraste. */
export const MAX_LIFT = 2.5;
/** Por debajo de este brillo la subida se apaga: así el negro, y su ruido, siguen negros. */
export const TOE = 0.06;
/** Evita dividir entre cero en el negro puro. */
export const TINY = 0.0001;

const unit = (v) => Math.min(Math.max(Number(v) || 0, 0), 1);

// Las cuentas del shader, en JS. La prueba ejecuta las dos versiones y exige el mismo resultado.

/** Control de nitidez a peso máximo de los vecinos: 0 no cambia nada. */
export const sharpenPeak = (sharpen) => 0 - MAX_PEAK * unit(sharpen);
export const lightLift = (light) => MAX_LIFT * unit(light);

/** Peso de los cuatro vecinos: menor cuanto más contraste hay ya o más cerca se está del negro o del blanco. */
export function sharpenWeight(low, high, peak) {
  return peak * Math.sqrt(Math.min(Math.max(Math.min(low, 1 - high) / Math.max(high, TINY), 0), 1));
}

/** Por cuánto se multiplica un píxel cuyo canal más alto vale `top`: nunca llega a pasarse de 1. */
export function lightGain(top, lift) {
  return 1 + lift * (1 - top) * (1 - top) * (1 - top) * top / (top + TOE);
}

/** En GLSL un entero sin punto no se puede mezclar con decimales. */
const glsl = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

// Un triángulo que cubre todo, sin búferes. La primera fila de la imagen va arriba, de ahí el `1.0 - p.y`.
const VERTEX = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 p = 2.0 * vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  v_uv = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(2.0 * p - 1.0, 0.0, 1.0);
}`;

// CAS pide luz lineal: elevar al cuadrado y sacar la raíz al final es la aproximación que propone para video normal.
// `textureLod` porque dentro de un `if` no conviene que la tarjeta calcule derivadas.
export const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D u_image;
uniform vec2 u_step;
uniform float u_peak;
uniform float u_lift;
in vec2 v_uv;
out vec4 result;

vec3 linearAt(vec2 offset) {
  vec3 c = textureLod(u_image, v_uv + offset, 0.0).rgb;
  return c * c;
}
float sharpenWeight(float low, float high, float peak) {
  return peak * sqrt(clamp(min(low, 1.0 - high) / max(high, ${glsl(TINY)}), 0.0, 1.0));
}
float lightGain(float top, float lift) {
  return 1.0 + lift * (1.0 - top) * (1.0 - top) * (1.0 - top) * top / (top + ${glsl(TOE)});
}

void main() {
  vec3 color = textureLod(u_image, v_uv, 0.0).rgb;
  if (u_peak < 0.0) {
    vec3 e = color * color;
    vec3 b = linearAt(vec2(0.0, -u_step.y));
    vec3 d = linearAt(vec2(-u_step.x, 0.0));
    vec3 f = linearAt(vec2(u_step.x, 0.0));
    vec3 h = linearAt(vec2(0.0, u_step.y));
    // Como en CAS, el verde decide el peso de los tres canales: cuesta menos y no crea bordes de color.
    float low = min(e.g, min(min(b.g, d.g), min(f.g, h.g)));
    float high = max(e.g, max(max(b.g, d.g), max(f.g, h.g)));
    float w = sharpenWeight(low, high, u_peak);
    color = sqrt(clamp(((b + d + f + h) * w + e) / (1.0 + 4.0 * w), 0.0, 1.0));
  }
  if (u_lift > 0.0) color *= lightGain(max(color.r, max(color.g, color.b)), u_lift);
  result = vec4(color, 1.0);
}`;

const LOST = 'La tarjeta gráfica se reinició. La mejora de imagen vuelve sola si se recupera.';

/**
 * `apply` devuelve un canvas listo para `ctx.drawImage` en la misma tarea, o null si hay que pintar el original:
 * controles en 0, shader aún preparándose, sin WebGL2 o contexto perdido. No crea nada en la tarjeta hasta que hace falta.
 * El canvas nunca es mayor que la imagen, así que al dibujarlo hay que dar siempre el ancho y el alto.
 */
export function createEnhancer(createCanvas = () => document.createElement('canvas')) {
  let canvas = null;
  let gl = null;
  let slowCompile = null; // extensión que avisa cuando el shader está listo, sin parar el panel
  let program = null;
  let where = null; // sitio de cada uniforme; null hasta que el programa está comprobado
  let uploaded = null; // imagen que ya está en la textura: repintar el mismo cuadro no la vuelve a subir
  let failed = false; // no tiene arreglo: no se intenta más
  let error = null;

  function fail(text) {
    failed = true;
    error = text;
  }

  function onLost(e) {
    e.preventDefault(); // sin esto el navegador no lo recupera
    [program, where, uploaded] = [null, null, null];
    error = LOST;
  }
  function onRestored() {
    error = null;
    prepare();
  }

  function start() {
    canvas = createCanvas();
    // Con WebGL por software gastaría más de lo que mejora: mejor quedarse con el original.
    gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: true });
    if (!gl) {
      fail('Este navegador no ofrece WebGL2 con tarjeta gráfica.');
      return;
    }
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
    prepare();
  }

  function prepare() {
    slowCompile = gl.getExtension('KHR_parallel_shader_compile');
    program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader); // queda vivo mientras lo use el programa
    }
    gl.linkProgram(program);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [key, value] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ]) gl.texParameteri(gl.TEXTURE_2D, key, value);
  }

  /** true cuando el programa ya se puede usar. */
  function ready() {
    if (where) return true;
    if (!program || (slowCompile && !gl.getProgramParameter(program, slowCompile.COMPLETION_STATUS_KHR))) return false;
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const detail = [...(gl.getAttachedShaders(program) ?? []).map((shader) => gl.getShaderInfoLog(shader)), gl.getProgramInfoLog(program)].filter(Boolean).join(' ');
      if (!gl.isContextLost()) fail(`No se pudo preparar la mejora de imagen: ${detail || 'sin detalle'}`);
      return false;
    }
    gl.useProgram(program); // `u_image` se queda en 0, que es la unidad de la única textura
    where = Object.fromEntries(['u_step', 'u_peak', 'u_lift'].map((name) => [name, gl.getUniformLocation(program, name)]));
    return true;
  }

  return {
    /** `width` y `height`: tamaño de salida en píxeles reales, con la imagen tal como viene, sin girar. */
    apply(image, width, height, { sharpen = 0, light = 0 } = {}) {
      const peak = sharpenPeak(sharpen);
      const lift = lightLift(light);
      if (failed || (peak === 0 && lift === 0)) return null;
      // Más píxeles que la imagen no añaden detalle: ampliar es cosa de `drawImage`. Un cuadro ya cerrado mide 0.
      const w = Math.round(Math.min(width, image.displayWidth ?? image.width));
      const h = Math.round(Math.min(height, image.displayHeight ?? image.height));
      if (!(w > 0 && h > 0)) return null;
      try {
        if (!gl) start();
        if (failed || gl.isContextLost() || !ready()) return null;
        if (canvas.width !== w) canvas.width = w;
        if (canvas.height !== h) canvas.height = h;
        if (uploaded !== image) {
          uploaded = null;
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
          uploaded = image;
        }
        gl.viewport(0, 0, w, h);
        gl.uniform2f(where.u_step, 1 / w, 1 / h);
        gl.uniform1f(where.u_peak, peak);
        gl.uniform1f(where.u_lift, lift);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        if (gl.isContextLost()) return null; // se perdió a mitad: el canvas quedó vacío
        error = null;
        return canvas;
      } catch (e) {
        error = `No se pudo mejorar la imagen: ${e.message}`;
        return null;
      }
    },
    /** false si la última vez no se pudo mejorar; `error` dice por qué, en español. */
    get ok() { return error === null; },
    get error() { return error; },
    /** Devuelve ya la memoria de la tarjeta, sin esperar al recolector. Después `apply` siempre da null. */
    close() {
      if (gl) {
        canvas.removeEventListener('webglcontextlost', onLost);
        canvas.removeEventListener('webglcontextrestored', onRestored);
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
      [canvas, gl, slowCompile, program, where, uploaded] = [null, null, null, null, null, null];
      fail('La mejora de imagen está cerrada.');
    },
  };
}
