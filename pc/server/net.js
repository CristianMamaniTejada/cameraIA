// Elige la IP de la red local que verá el celular.
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';

const VIRTUAL_NAME = /vethernet|wsl|hyper-v|virtualbox|vbox|vmware|vmnet|docker|\bbr-|veth|virbr|tailscale|zerotier|hamachi|radmin|wireguard|nordlynx|openvpn|\btap|\btun|\bvpn|bluetooth|loopback|npcap/i;
const VIRTUAL_MAC = /^(00:15:5d|0a:00:27|08:00:27|00:50:56|00:0c:29|00:05:69|02:42)/i;

const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

/** `route` es la IP local que usa el sistema para salir a la red, si se conoce. */
export function rankHosts(interfaces, route = null) {
  const found = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const a of list ?? []) {
      if (a.internal || (a.family !== 'IPv4' && a.family !== 4)) continue;
      let score = 0;
      if (VIRTUAL_NAME.test(name) || VIRTUAL_MAC.test(a.mac ?? '')) score -= 100;
      if (a.address.startsWith('169.254.')) score -= 50;
      if (isPrivate(a.address)) score += 10;
      if (a.address === route) score += 20;
      if (/wi-?fi|wlan|wireless|inal/i.test(name)) score += 5;
      if (/^(ethernet|eth|en)/i.test(name)) score += 3;
      found.push({ name, address: a.address, score });
    }
  }
  return found.sort((a, b) => b.score - a.score);
}

/** Pregunta al sistema por la ruta de salida. Un socket UDP "conectado" no envía ningún paquete. */
function routeAddress() {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const finish = (value) => {
      socket.close();
      resolve(value);
    };
    socket.once('error', () => finish(null));
    socket.connect(53, '192.0.2.1', () => finish(socket.address().address));
  });
}

export async function lanHost(forced) {
  if (forced) {
    if (!net.isIPv4(forced)) throw new Error(`CAMERAIA_HOST debe ser una IPv4, no "${forced}"`);
    return forced;
  }
  return rankHosts(os.networkInterfaces(), await routeAddress())[0]?.address ?? null;
}
