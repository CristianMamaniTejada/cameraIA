// Pone la app de Claude al lado del panel. Mover ventanas es tarea de cameraIA.exe; aquí solo se le pide.
import { execFile } from 'node:child_process';
import { HttpError } from './http-util.js';

const PROBLEMS = {
  2: 'La app de Claude no está instalada en esta PC. Descárgala desde claude.com/download.',
  3: 'Claude no abrió su ventana. Ábrelo desde el menú Inicio y vuelve a pulsar el botón.',
};

export function openClaude(launcher) {
  return new Promise((resolve, reject) => {
    // Sin shell y con un argumento fijo: nada de lo que llega del navegador forma parte del comando.
    execFile(launcher, ['--claude'], { timeout: 40_000, windowsHide: true }, (e) => {
      if (!e) return resolve();
      if (e.code === 'ENOENT') return reject(new HttpError(501, 'Falta cameraIA.exe. Créalo con "npm run app" dentro de la carpeta pc.'));
      return reject(new HttpError(502, PROBLEMS[e.code] ?? 'No se pudo colocar la ventana de Claude.'));
    });
  });
}
