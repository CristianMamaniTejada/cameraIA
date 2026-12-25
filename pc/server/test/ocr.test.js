import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readText } from '../ocr.js';

const leftovers = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('cameraia-ocr-')).length;

/** PNG con texto negro sobre blanco, dibujado por Windows. */
function picture(text, t) {
  const file = path.join(os.tmpdir(), `cameraia-prueba-${process.pid}.png`);
  t.after(() => fs.rmSync(file, { force: true }));
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    Add-Type -AssemblyName System.Drawing
    $b = New-Object System.Drawing.Bitmap 900, 260
    $g = [System.Drawing.Graphics]::FromImage($b)
    $g.Clear([System.Drawing.Color]::White)
    $g.DrawString($env:TEXTO, (New-Object System.Drawing.Font 'Segoe UI', 44), [System.Drawing.Brushes]::Black, 20, 20)
    $b.Save($env:ARCHIVO)`], { env: { ...process.env, TEXTO: text, ARCHIVO: file } });
  return fs.readFileSync(file);
}

test('rechaza lo que no es un PNG razonable', async () => {
  await assert.rejects(readText(Buffer.from('hola')), { status: 400 });
  const huge = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(huge);
  huge.write('IHDR', 12);
  huge.writeUInt32BE(60_000, 16);
  huge.writeUInt32BE(10, 20);
  await assert.rejects(readText(huge), { status: 400 });
});

test('lee texto con el OCR de Windows y no deja archivos', { skip: process.platform !== 'win32' }, async (t) => {
  const before = leftovers();
  const png = picture('Medición número 4827\ncámara lista', t);
  let text;
  try {
    text = await readText(png);
  } catch (e) {
    if (e.code === 'ocr_language') return t.skip('Windows no tiene idiomas de OCR');
    throw e;
  }
  assert.match(text, /4827/);
  assert.match(text, /cámara lista/i);
  assert.equal(text.split('\n').length, 2);
  // Un PNG cortado da un error claro y tampoco deja nada.
  await assert.rejects(readText(png.subarray(0, 60)), { status: 502 });
  assert.equal(leftovers(), before);
});
