// Lista de paquetes recibidos en la PC.
import { $, captureDate, confirmDialog, copyOrder, el, getJson, metaFacts, send, toast } from './util.js';

const ID = /^cap_[0-9]{8}_[0-9]{6}$/;

function state(capture) {
  if (capture.has_result) return ['ready', 'Con resultado'];
  if (capture.complete) return ['wait', 'Lista para analizar'];
  return ['partial', 'Incompleta: el celular no terminó de enviarla'];
}

export function createLibrary() {
  let loading = false;
  let again = false;

  async function load() {
    const data = await getJson('/api/captures');
    return Array.isArray(data) ? data.filter((c) => c && ID.test(c.id)) : [];
  }

  /** Los avisos seguidos se juntan. Si llega uno durante la carga, se vuelve a pedir la lista al terminar. */
  async function refresh() {
    if (loading) {
      again = true;
      return;
    }
    loading = true;
    do {
      again = false;
      try {
        render(await load());
      } catch (e) {
        render([], e.message);
      }
    } while (again);
    loading = false;
  }

  async function remove(capture) {
    const yes = await confirmDialog('¿Borrar esta grabación de la PC?', `Se borrará ${capture.id} con su video, sus datos y su resultado. No se puede recuperar. La copia del celular no se toca.`);
    if (!yes) return;
    try {
      await send('DELETE', `/api/captures/${capture.id}`);
      toast('Grabación borrada de la PC');
    } catch (e) {
      toast(e.message, 'error');
    }
    refresh();
  }

  function render(captures, error = null) {
    $('lib-count').textContent = captures.length ? `${captures.length} en esta PC` : '';
    $('lib-empty').hidden = captures.length > 0;
    $('lib-list').hidden = captures.length === 0;
    $('lib-empty-text').textContent = error
      ?? 'Todavía no hay grabaciones. Pulsa Grabar en la vista En vivo: al terminar, el celular la manda sola y aparece aquí.';
    $('lib-list').replaceChildren(...captures.map((capture) => {
      const [key, label] = state(capture);
      const question = typeof capture.meta?.question === 'string' ? capture.meta.question.trim() : '';
      return el('li', {},
        el('div', {}, el('p', { class: 'when', text: captureDate(capture.id) }), el('p', { class: 'note mono', text: capture.id })),
        el('div', {},
          el('p', { class: 'ask', text: question || 'Sin pregunta' }),
          el('p', { class: 'note', text: metaFacts(capture.meta) }),
          el('p', { class: 'note state', 'data-state': key, text: label })),
        el('div', { class: 'row' },
          el('a', { class: 'button primary', href: `#/analisis/${capture.id}`, text: 'Abrir', 'aria-label': `Abrir ${capture.id}` }),
          el('button', { class: 'button', type: 'button', text: 'Preguntar a Claude', onclick: () => copyOrder(capture.id) }),
          el('button', { class: 'button danger', type: 'button', text: 'Borrar', 'aria-label': `Borrar ${capture.id}`, onclick: () => remove(capture) })));
    }));
  }

  return { refresh, load };
}
