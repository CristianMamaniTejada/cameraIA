// Lectura de texto con el OCR que trae Windows (Windows.Media.Ocr). Nada sale de la PC.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HttpError } from './http-util.js';

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_SIDE = 10_000; // el de Windows.Media.Ocr
const MAX_TEXT = 20_000;
const TIMEOUT = 20_000;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// La ruta de la imagen llega por una variable de entorno: este texto es siempre el mismo.
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
trap { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation${'`'}1' } | Select-Object -First 1
function Wait-Operation($operation, $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  $task.GetAwaiter().GetResult()
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) {
  $language = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | Select-Object -First 1
  if ($null -ne $language) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language) }
}
if ($null -eq $engine) { exit 3 }
$file = Wait-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:CAMERAIA_OCR_IMAGE)) ([Windows.Storage.StorageFile])
$stream = Wait-Operation ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
try {
  $decoder = Wait-Operation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Wait-Operation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $result = Wait-Operation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  [Console]::Out.Write((@($result.Lines | ForEach-Object { $_.Text }) -join [char]10))
} finally { $stream.Dispose() }
`;
const ENCODED = Buffer.from(SCRIPT, 'utf16le').toString('base64');

/** Comprueba firma y medidas sin decodificar la imagen. */
function checkPng(png) {
  if (!Buffer.isBuffer(png) || png.length < 33 || !png.subarray(0, 8).equals(PNG) || png.toString('latin1', 12, 16) !== 'IHDR') {
    throw new HttpError(400, 'La imagen no es un PNG válido');
  }
  if (png.length > MAX_BYTES) throw new HttpError(413, 'La imagen es demasiado grande para leer su texto');
  const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  if (w === 0 || h === 0 || w > MAX_SIDE || h > MAX_SIDE) throw new HttpError(400, 'Las medidas de la imagen no sirven para leer texto');
}

function recognize(file) {
  const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', ENCODED];
  const options = {
    env: { ...process.env, CAMERAIA_OCR_IMAGE: file }, timeout: TIMEOUT, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024, windowsHide: true,
  };
  return new Promise((resolve, reject) => {
    execFile(powershell, args, options, (error, stdout, stderr) => {
      if (!error) resolve(stdout);
      else if (error.code === 3) {
        reject(new HttpError(501, 'Windows no tiene ningún idioma para leer texto. Instala uno en Configuración > Hora e idioma > Idioma, con la opción de reconocimiento óptico.', 'ocr_language'));
      } else if (error.killed) reject(new HttpError(504, 'Leer el texto tardó demasiado. Prueba con una zona más pequeña.'));
      else if (error.code === 'ENOENT') reject(new HttpError(501, 'La lectura de texto necesita Windows 10 o posterior'));
      else {
        console.error('[error] lectura de texto:', String(stderr || error.message).slice(0, 600));
        reject(new HttpError(502, 'Windows no pudo leer el texto de esta imagen'));
      }
    });
  });
}

let last = Promise.resolve();

/** Texto de una imagen PNG, una línea por renglón; vacío si no hay nada legible. Atiende una a la vez. */
export function readText(png) {
  const work = last.then(async () => {
    checkPng(png);
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'cameraia-ocr-'));
    try {
      const file = path.join(folder, `${randomBytes(8).toString('hex')}.png`);
      await fs.writeFile(file, png, { flag: 'wx' });
      return (await recognize(file)).replace(/\r\n?/g, '\n').trim().slice(0, MAX_TEXT);
    } finally {
      await fs.rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  });
  last = work.catch(() => {});
  return work;
}
