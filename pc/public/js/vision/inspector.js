// Inspector: amplía la zona tocada desde el cuadro a tamaño completo y lee su texto con el OCR de la PC.
import { el, sendRaw } from '../util.js';
import { inspectorArea } from './math.js';

const READ_WIDTH = 1200; // el OCR de Windows falla con letra pequeña: el recorte se amplía antes de leerlo

export function createInspector({ snapshot, onChange }) {
  const canvas = el('canvas', { class: 'vision-crop', hidden: true, role: 'img', 'aria-label': 'Zona ampliada' });
  const output = el('p', { class: 'vision-text', role: 'status' });
  const copy = el('button', { class: 'button quiet', type: 'button', text: 'Copiar texto', hidden: true, onclick: () => copyText() });
  const node = el('div', { class: 'vision-tool' },
    el('p', { class: 'note', text: 'Toca una zona del video para ampliarla y leer su texto. Arrastra para moverla.' }), canvas, output, copy);

  let image = null; // cuadro completo sobre el que se está mirando
  let area = null;
  let point = null;
  let released = false;
  let turn = 0; // solo vale la respuesta de la última zona

  const say = (text, readable = false) => {
    output.textContent = text;
    output.classList.toggle('mono', readable);
    copy.hidden = !readable;
  };

  async function copyText() {
    try {
      await navigator.clipboard.writeText(output.textContent);
      copy.textContent = 'Copiado';
    } catch {
      getSelection().selectAllChildren(output);
      copy.textContent = 'Seleccionado: pulsa Ctrl+C';
    }
    setTimeout(() => { copy.textContent = 'Copiar texto'; }, 2500);
  }

  function show() {
    area = inspectorArea(point.x, point.y, image.width, image.height);
    const w = area.w * image.width;
    const h = area.h * image.height;
    const zoom = Math.max(1, Math.min(3, READ_WIDTH / w));
    canvas.width = Math.round(w * zoom);
    canvas.height = Math.round(h * zoom);
    canvas.hidden = false;
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, area.x * image.width, area.y * image.height, w, h, 0, 0, canvas.width, canvas.height);
    onChange();
  }

  async function read(mine) {
    say('Leyendo…');
    try {
      const png = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/png'); });
      const { text } = await (await sendRaw('POST', '/api/ocr', 'image/png', png)).json();
      if (mine !== turn) return;
      if (text) say(text, true);
      else say('No se encontró texto legible en esta zona.');
    } catch (e) {
      if (mine === turn) say(e.message);
    }
  }

  function forget() {
    turn += 1;
    image?.close();
    [image, area, point] = [null, null, null];
  }

  return {
    node,
    get area() { return area; },
    async pointer(kind, x, y) {
      if (kind === 'cancel') {
        forget();
        onChange();
        return;
      }
      if (kind !== 'down' && (!point || released)) return;
      point = { x, y };
      released = kind === 'up';
      if (kind === 'down') {
        turn += 1;
        const mine = turn;
        image?.close();
        image = null;
        const taken = await snapshot();
        if (mine !== turn) {
          taken?.close();
          return;
        }
        if (!taken) {
          say('Todavía no llega imagen del celular.');
          return;
        }
        image = taken;
        show();
        if (!released) return;
      } else if (kind === 'up') {
        if (!image) return; // la foto completa todavía viene en camino: se lee al llegar
        show();
      } else {
        if (image) show();
        return;
      }
      const mine = turn;
      image.close();
      [image, point] = [null, null];
      await read(mine);
    },
    /** Suelta la zona elegida, por ejemplo si se pierde el celular. El último texto leído se queda. */
    forget,
    clear() {
      forget();
      canvas.hidden = true;
      say('');
    },
  };
}
