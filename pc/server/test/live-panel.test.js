// Partes del panel en vivo que no necesitan navegador.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFrame as readOnServer } from '../contract.js';
import { readFrame } from '../../public/js/decoder.js';
import { createGestures } from '../../public/js/gestures.js';
import { codecOf, createLowDelay } from '../../public/js/h264.js';

const hex = (text) => Uint8Array.from(Buffer.from(text, 'hex'));
// Cuadros clave de 1280x720 hechos con x264: PPS y el inicio de la imagen van detrás del SPS.
const REST = '0000000168ef8fcb000000016588';
const REORDERS = `000000016764001facec05005bb0110000030001000003003c0f183138${REST}`; // declara un cuadro de reordenamiento
const REORDERS_FIXED = `000000016764001facec05005bb0110000030001000003003c0f08846e${REST}`;
const SILENT = `000000016764001facec05005b90${REST}`; // no dice nada, como muchos celulares
const SILENT_FIXED = `000000016764001facec05005ba01e1108dc${REST}`;

test('el panel y el servidor leen la misma cabecera', () => {
  const data = Buffer.concat([Buffer.alloc(16), Buffer.from(SILENT, 'hex')]);
  data[0] = 1;
  data[1] = 1;
  data[2] = 3;
  data.writeBigInt64BE(123_456_789_000n, 4);
  data.writeUInt32BE(21_500, 12);
  const { data: body, ...head } = readFrame(Uint8Array.from(data).buffer);
  assert.deepEqual(head, { kind: 1, key: true, turns: 3, tNs: 123_456_789_000, sendUs: 21_500 });
  assert.equal(Buffer.from(body).toString('hex'), SILENT);
  assert.deepEqual(readOnServer(data), { kind: 1, key: true, tNs: 123_456_789_000n });

  const jpeg = Uint8Array.from([0, 0, 0, 0, 0, 0, 1, 0, 0xff, 0xd8, 1, 2]);
  assert.deepEqual([readFrame(jpeg.buffer).kind, readFrame(jpeg.buffer).tNs, readFrame(jpeg.buffer).data.length], [0, 256, 4]);
  assert.equal(readFrame(new ArrayBuffer(5)), null);
  assert.equal(readFrame(Uint8Array.from([7, ...new Array(30).fill(0)]).buffer), null);
});

test('H.264: códec leído del SPS y sin espera por reordenamiento', () => {
  assert.equal(codecOf(hex(SILENT)), 'avc1.64001f');
  assert.equal(codecOf(hex('00000001419a00000000')), null);
  const lowDelay = createLowDelay();
  const fixed = (text) => Buffer.from(lowDelay(hex(text))).toString('hex');
  assert.equal(fixed(REORDERS), REORDERS_FIXED);
  assert.equal(fixed(SILENT), SILENT_FIXED);
  assert.equal(fixed(SILENT), SILENT_FIXED); // el segundo sale de la memoria
  const already = hex(REORDERS_FIXED);
  assert.equal(lowDelay(already), already);
  const broken = hex(`0000000167640${REST}`.padEnd(40, '0'));
  assert.equal(lowDelay(broken), broken);
  const delta = hex('00000001419a00000000');
  assert.equal(lowDelay(delta), delta);
});

test('gestos: hay que sostenerlos y soltarlos; el pellizco cambia el zoom', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  let zoom = 2;
  const gestures = createGestures({
    photo: () => calls.push('foto'), toggleRecording: () => calls.push('grabar'), zoom: () => zoom, setZoom: (v) => { zoom = v; },
  });
  gestures.update('open_hand');
  t.mock.timers.tick(300);
  gestures.update('none');
  t.mock.timers.tick(1000);
  assert.deepEqual(calls, []);
  for (let i = 0; i < 5; i++) {
    gestures.update('fist');
    t.mock.timers.tick(400);
  }
  assert.deepEqual(calls, ['grabar']);
  gestures.update('open_hand');
  t.mock.timers.tick(600);
  assert.deepEqual(calls, ['grabar', 'foto']);

  gestures.update({ gesture: 'pinch', dy: 0 });
  assert.equal(zoom, 2);
  gestures.update({ gesture: 'pinch', dy: -0.1 });
  gestures.update({ gesture: 'pinch', dy: -0.2 });
  assert.ok(Math.abs(zoom - 2 * Math.exp(0.6)) < 1e-9);
  gestures.update('fist');
  gestures.reset();
  t.mock.timers.tick(5000);
  assert.deepEqual(calls, ['grabar', 'foto']);
});
