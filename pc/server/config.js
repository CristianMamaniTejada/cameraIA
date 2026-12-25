import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function number(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} debe ser un número positivo, no "${raw}"`);
  return value;
}

export function loadConfig() {
  return {
    panelPort: number('CAMERAIA_PANEL_PORT', 8080),
    phonePort: number('CAMERAIA_PHONE_PORT', 8443),
    phoneBind: '0.0.0.0',
    host: process.env.CAMERAIA_HOST || null,
    capturesDir: path.resolve(process.env.CAMERAIA_CAPTURES || path.join(pcDir, '..', 'captures')),
    launcher: path.resolve(process.env.CAMERAIA_LAUNCHER || path.join(pcDir, '..', 'cameraIA.exe')),
    certsDir: path.join(pcDir, '.certs'),
    publicDir: path.join(pcDir, 'public'),
    threeDir: path.join(pcDir, 'node_modules', 'three', 'build'),
    mediapipeDir: path.join(pcDir, 'node_modules', '@mediapipe', 'tasks-vision'),
    modelsDir: path.join(pcDir, 'models'),
    maxFileBytes: number('CAMERAIA_MAX_FILE_MB', 4096) * 1024 * 1024,
    reserveBytes: number('CAMERAIA_RESERVE_MB', 1024) * 1024 * 1024,
  };
}
