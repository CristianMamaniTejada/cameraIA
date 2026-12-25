// Conversación con un worker que atiende un mensaje a la vez.

/** `ask` devuelve la respuesta o falla con su mensaje; un worker que no contesta a tiempo también es un fallo. */
export function openWorker(file) {
  const worker = new Worker(new URL(file, import.meta.url), { type: 'module' });
  let pending = null;

  const settle = (kind, value) => {
    clearTimeout(pending?.timer);
    const p = pending;
    pending = null;
    p?.[kind](value);
  };
  worker.onmessage = ({ data }) => {
    if (data.type === 'error') settle('reject', new Error(data.message));
    else settle('resolve', data);
  };
  worker.onerror = (e) => settle('reject', new Error(e.message || 'El hilo de cálculo no pudo empezar'));

  return {
    ask(message, transfer = [], timeout = 5000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => settle('reject', new Error('El cálculo no respondió a tiempo')), timeout);
        pending = { resolve, reject, timer };
        worker.postMessage(message, transfer);
      });
    },
    close() {
      worker.terminate();
      settle('reject', new Error('Detenido'));
    },
  };
}
