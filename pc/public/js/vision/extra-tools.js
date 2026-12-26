// Herramientas que solo necesitan el cuadro o el cuerpo ya detectado: Medir, Color, Movimiento y Repeticiones.
// Cada una ofrece `node` y, si le hacen falta, `pointer`, `draw` y `clear`.
import { COLORS, el } from '../util.js';
import { colorName, createAlarm, createRepCounter, EXERCISES, formatCm, lineLength, toHex } from './frame-tools.js';
import { drawRuler, drawSpot, tag } from './overlay.js';

const note = (text) => el('p', { class: 'note', text });
const button = (text, onclick) => el('button', { class: 'button quiet', type: 'button', text, onclick });
const tool = (...children) => el('div', { class: 'vision-tool' }, ...children);

/** Lista de medidas `dt/dd` que solo toca el DOM cuando un valor cambia. */
export function readings(names) {
  const cells = names.map(() => el('dd', { text: 'sin datos' }));
  const node = el('dl', { class: 'metrics' }, ...names.map((name, i) => el('div', {}, el('dt', { text: name }), cells[i])));
  const set = (...values) => values.forEach((v, i) => { if (cells[i].textContent !== v) cells[i].textContent = v; });
  return { node, set };
}

export async function copyText(text, from) {
  const usual = from.textContent;
  try {
    await navigator.clipboard.writeText(text);
    from.textContent = 'Copiado';
  } catch {
    from.textContent = 'No se pudo copiar';
  }
  setTimeout(() => { from.textContent = usual; }, 2000);
}

const CARD_CM = 8.56; // largo de una tarjeta de banco (ISO 7810 ID-1)
const SHORTEST = 0.02; // en altos de imagen: menos que esto fue un toque, no una línea
const MOST_LINES = 8;

/** La primera línea se marca sobre algo de tamaño conocido; las demás se miden con esa escala. */
export function createMeasure({ onChange }) {
  let lines = [];
  let aspect = 1;
  let drawing = false;
  const size = el('input', { type: 'number', id: 'vision-reference', min: 0.1, max: 10000, step: 0.01, value: CARD_CM, oninput: () => show() });
  const values = readings(['Referencia', 'Última medida']);
  const erase = button('Borrar medidas', () => clear());

  const cm = (line) => {
    const known = Number(size.value);
    const reference = lineLength(lines[0], aspect);
    return known > 0 && reference > 0 ? (lineLength(line, aspect) / reference) * known : null;
  };
  const label = (line) => {
    const value = cm(line);
    return value === null ? 'sin escala' : formatCm(value);
  };
  function show() {
    values.set(lines.length ? label(lines[0]) : 'sin marcar', lines.length > 1 ? label(lines.at(-1)) : 'sin datos');
    erase.disabled = lines.length === 0;
    onChange();
  }
  function clear() {
    [lines, drawing] = [[], false];
    show();
  }
  const node = tool(
    note('1. Arrastra una línea sobre algo de tamaño conocido, por ejemplo una tarjeta de banco. 2. Escribe cuánto mide. 3. Arrastra las líneas que quieras medir.'),
    el('div', { class: 'vision-setting' }, el('label', { htmlFor: size.id, text: 'La referencia mide' }), size, el('output', { text: 'cm' })),
    values.node, erase,
    note('Es una estimación: vale para cosas a la misma distancia que la referencia y con el celular quieto y de frente.'),
  );
  show();
  return {
    node,
    clear,
    pointer(kind, x, y) {
      if (kind === 'down') {
        if (lines.length > MOST_LINES) lines.splice(1, 1);
        lines.push({ a: { x, y }, b: { x, y } });
        drawing = true;
      } else if (drawing) {
        lines.at(-1).b = { x, y };
        if (kind !== 'move') drawing = false;
        if (kind === 'cancel' || (kind === 'up' && lineLength(lines.at(-1), aspect) < SHORTEST)) lines.pop();
      }
      show();
    },
    draw(ctx, box) {
      aspect = box.w / box.h;
      lines.forEach((line, i) => drawRuler(ctx, line, i ? label(line) : `referencia ${label(line)}`, i ? COLORS.accent : COLORS.warn, box));
    },
  };
}

/** Lee sin parar el color del punto tocado; al empezar, el centro. */
export function createSpot({ onPoint }) {
  let point = { x: 0.5, y: 0.5 };
  let moving = false;
  let rgb = null;
  const swatch = el('div', { class: 'vision-swatch', role: 'img' });
  const values = readings(['Color', 'Código', 'RGB']);
  const copy = button('Copiar código', () => copyText(toHex(rgb), copy));
  copy.disabled = true;
  return {
    node: tool(note('Toca el video para elegir el punto.'), swatch, values.node, copy,
      note('La luz del lugar y el balance de la cámara cambian el color que se ve.')),
    get point() { return point; },
    pointer(kind, x, y) {
      if (kind === 'down') moving = true;
      if (!moving) return;
      if (kind !== 'cancel') onPoint(point = { x, y });
      if (kind === 'up' || kind === 'cancel') moving = false;
    },
    update(color) {
      rgb = color;
      copy.disabled = !rgb;
      values.set(...(rgb ? [colorName(rgb), toHex(rgb), rgb.join(', ')] : ['sin datos', 'sin datos', 'sin datos']));
      swatch.hidden = !rgb;
      if (!rgb) return;
      swatch.style.backgroundColor = toHex(rgb);
      swatch.setAttribute('aria-label', `Muestra de color ${colorName(rgb)}`);
    },
    draw(ctx, box) { drawSpot(ctx, point, rgb && toHex(rgb), box); },
  };
}

const MOST_ALERTS = 5;

function beep(audio) {
  const [tone, volume] = [audio.createOscillator(), audio.createGain()];
  tone.frequency.value = 880;
  volume.gain.setValueAtTime(0.15, audio.currentTime);
  volume.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35);
  tone.connect(volume).connect(audio.destination);
  tone.start();
  tone.stop(audio.currentTime + 0.35);
}

export function createWatch({ setting }) {
  let alarm = createAlarm();
  let audio = null;
  let total = 0;
  const values = readings(['Ahora', 'Parte de la imagen', 'Avisos']);
  const list = el('ul', { class: 'vision-alerts' });
  // El navegador solo deja sonar si el audio nace de un clic: por eso se crea aquí.
  const sound = el('label', { class: 'check' }, el('input', {
    type: 'checkbox', onchange: (e) => {
      if (e.target.checked) audio = new AudioContext();
      else {
        audio?.close();
        audio = null;
      }
    },
  }), 'Avisar con sonido');
  return {
    node: tool(values.node, setting, sound, list,
      note('Deja el celular quieto. Solo vigila con esta pantalla a la vista.')),
    /** `movement` es null al empezar o si se perdió el celular. */
    update(movement) {
      if (!movement) {
        alarm = createAlarm();
        values.set('sin datos', 'sin datos', String(total));
        return;
      }
      if (alarm.update(movement, performance.now())) {
        total += 1;
        list.prepend(el('li', { class: 'mono', text: new Date().toLocaleTimeString('es') }));
        while (list.children.length > MOST_ALERTS) list.lastChild.remove();
        if (audio) beep(audio);
      }
      values.set(movement.shake ? 'se mueve la cámara' : alarm.on ? 'hay movimiento' : 'quieto',
        `${(movement.share * 100).toLocaleString('es', { maximumFractionDigits: 1 })} %`, String(total));
    },
  };
}

export function createReps() {
  const counter = createRepCounter();
  let last = null;
  let exercise = EXERCISES.arms;
  const values = readings(['Repeticiones', 'Ángulo', 'Ritmo']);
  const show = () => values.set(String(last?.count ?? 0), last?.degrees != null ? `${Math.round(last.degrees)}°` : 'no se ve entero',
    last?.pace ? `${last.pace.toLocaleString('es', { maximumFractionDigits: 1 })} s cada una` : 'sin datos');
  function restart() {
    counter.reset();
    last = null;
    show();
  }
  const pick = el('select', { id: 'vision-exercise', onchange: () => {
    exercise = EXERCISES[pick.value];
    restart();
  } }, el('option', { value: 'arms', text: 'Brazos: flexiones, pesas' }), el('option', { value: 'legs', text: 'Piernas: sentadillas' }));
  show();
  return {
    node: tool(el('div', { class: 'row' }, el('label', { htmlFor: pick.id, text: 'Ejercicio' }), pick), values.node, button('Empezar de cero', restart),
      note('Cuenta cuando doblas del todo y vuelves a estirar. Colócate de lado, con el brazo o la pierna completos en la imagen.')),
    update(track) {
      last = { ...counter.update(track.pose, track.width / track.height, track.t_ns, exercise), at: track.pose };
      show();
    },
    clear() {
      if (last) last = { ...last, degrees: null, joint: null };
      show();
    },
    draw(ctx, box) {
      if (!last) return;
      tag(ctx, `${last.count} ${last.count === 1 ? 'repetición' : 'repeticiones'}`, box.x + 10, box.y + 20, COLORS.accent);
      if (last.joint !== null) drawSpot(ctx, { x: last.at[last.joint][0], y: last.at[last.joint][1] }, null, box);
    },
  };
}
