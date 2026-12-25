// Convierte los gestos que reconoce la visión en órdenes para el celular. Cada orden exige sostener el gesto y soltarlo
// antes de repetirla, para que un gesto de paso no dispare nada.
const PHOTO_HOLD_MS = 500;
const FIST_HOLD_MS = 1000;

export function createGestures({ photo, toggleRecording, zoom, setZoom }) {
  let held = 'none';
  let timer = 0;
  let from = 1;

  function change(gesture) {
    clearTimeout(timer);
    held = gesture;
    if (gesture === 'open_hand') timer = setTimeout(photo, PHOTO_HOLD_MS);
    if (gesture === 'fist') timer = setTimeout(toggleRecording, FIST_HOLD_MS);
    if (gesture === 'pinch') from = zoom();
  }

  return {
    /** `g` es el nombre del gesto o, en el pellizco, `{gesture, dy}` con lo que bajó la mano desde que empezó. */
    update(g) {
      const gesture = typeof g === 'string' ? g : g?.gesture ?? 'none';
      if (gesture !== held) change(gesture);
      // Subir la mano acerca y bajarla aleja.
      if (gesture === 'pinch' && Number.isFinite(g.dy)) setZoom(from * Math.exp(-3 * g.dy));
    },
    reset: () => change('none'),
  };
}
