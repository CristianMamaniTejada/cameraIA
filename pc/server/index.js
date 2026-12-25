import { startServer } from './app.js';
import { loadConfig } from './config.js';
import { lanHost } from './net.js';

try {
  const config = loadConfig();
  const server = await startServer(config);
  const host = await lanHost(config.host);
  console.log(`Panel:    http://127.0.0.1:${server.panelPort}`);
  console.log(host
    ? `Celular:  ${host}:${server.phonePort} (escanea el QR del panel)`
    : 'Celular:  no hay red local activa; conecta la PC a la misma red wifi que el celular');
  console.log(`Capturas: ${config.capturesDir}`);
  const stop = () => server.close().then(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  if (process.env.CAMERAIA_ATTACHED) {
    // Lo encendió cameraIA.exe: al cerrarse el programa, o si falla, se corta esta entrada y el servidor termina.
    process.stdin.once('close', stop).on('error', stop).resume();
  }
} catch (e) {
  console.error(e.code === 'EADDRINUSE'
    ? `El puerto ${e.port} está ocupado. Cámbialo con CAMERAIA_PANEL_PORT o CAMERAIA_PHONE_PORT.`
    : `No se pudo iniciar: ${e.message}`);
  process.exit(1);
}
