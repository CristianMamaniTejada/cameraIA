// Certificado autofirmado y token de emparejamiento, propios de cada instalación.
import { createHash, randomBytes, timingSafeEqual, X509Certificate } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { generate } from 'selfsigned';

const DAY = 86_400_000;
const sha256 = (data) => createHash('sha256').update(data).digest();

export const fingerprint = (certPem) => sha256(new X509Certificate(certPem).raw).toString('hex');

async function readOrNull(file) {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

async function writePrivate(file, text) {
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, text, { mode: 0o600 });
  await fs.rename(tmp, file);
}

function usable(cert, key) {
  if (!cert || !key) return false;
  try {
    return new Date(new X509Certificate(cert).validTo).getTime() > Date.now() + 30 * DAY;
  } catch {
    return false;
  }
}

export async function loadIdentity(dir) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const certFile = path.join(dir, 'cert.pem');
  const keyFile = path.join(dir, 'key.pem');
  const tokenFile = path.join(dir, 'token');

  let [cert, key, token] = await Promise.all([certFile, keyFile, tokenFile].map(readOrNull));
  if (!usable(cert, key)) {
    // El celular valida la huella, no el nombre: cambiar de red no obliga a crear otro certificado.
    const pems = await generate([{ name: 'commonName', value: 'cameraia.local' }], {
      keyType: 'ec',
      curve: 'P-256',
      algorithm: 'sha256',
      notAfterDate: new Date(Date.now() + 3650 * DAY),
      extensions: [
        { name: 'basicConstraints', cA: false, critical: true },
        { name: 'keyUsage', digitalSignature: true, critical: true },
        { name: 'extKeyUsage', serverAuth: true },
        { name: 'subjectAltName', altNames: [{ type: 2, value: 'cameraia.local' }] },
      ],
    });
    cert = pems.cert;
    key = pems.private;
    await writePrivate(keyFile, key);
    await writePrivate(certFile, cert);
  }
  token = token?.trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(token ?? '')) {
    token = randomBytes(32).toString('base64url');
    await writePrivate(tokenFile, token);
  }
  return { cert, key, token, fp: fingerprint(cert) };
}

/** Compara `Authorization: Bearer <token>` en tiempo constante. */
export function tokenChecker(token) {
  const expected = sha256(token);
  return (header) => {
    const match = /^Bearer ([^\s]+)$/i.exec(header ?? '');
    return timingSafeEqual(sha256(match ? match[1] : ''), expected) && match !== null;
  };
}
