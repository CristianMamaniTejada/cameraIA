// Captura sintética con valores conocidos.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const ID = 'cap_20260102_030405';
export const HITS = [1000, 2250, 3500, 4100];
export const SPEED = 60; // px/s del cuadrado
export const HAND_SPEED = 120; // px/s de la mano
export const REPS = 5;
export const BLINKS = [1200, 2700, 4500];
export const JOLTS = [1500, 3200];
export const START = 987_654_321_000_000;
const W = 640;
const H = 360;

export async function makeCapture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cameraia-an-'));
  const dir = path.join(root, ID);
  await fs.mkdir(dir);
  const hits = HITS.map((ms) => `0.7*sin(2*PI*1500*t)*exp(-70*(t-${ms / 1000}))*between(t,${ms / 1000},${ms / 1000 + 0.15})`).join('+');
  execFileSync('ffmpeg', ['-v', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc=s=${W}x${H}:r=30:d=6,hue=s=0,eq=contrast=0.4,select='eq(n,0)',loop=-1:1,setpts=N/30/TB,trim=duration=6`,
    '-f', 'lavfi', '-i', 'color=white:s=40x40:r=30:d=6',
    '-f', 'lavfi', '-i', `aevalsrc='${hits}+0.0005*(random(0)-0.5)':s=48000:d=6`,
    // Corte a los 5 s y cinco cuadros perdidos desde el 90.
    '-filter_complex', `[0][1]overlay=x='100+${SPEED}*t':y=160,drawbox=enable='gte(t,5)':c=0x202020:t=fill,select='not(between(n,90,94))'[v]`,
    '-map', '[v]', '-map', '2:a', '-fps_mode', 'passthrough', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
    path.join(dir, 'video.mp4')]);

  const line = (ms, value) => JSON.stringify({ t_ns: START + Math.round(ms * 1e6), ...value });
  const track = [];
  for (let i = 0; i < 180; i++) {
    const ms = (i * 1000) / 30;
    // Codo derecho entre 60° y 160°, cinco ciclos completos.
    const deg = 110 + 50 * Math.cos((2 * Math.PI * REPS * i) / 178);
    const pose = Array.from({ length: 33 }, () => [0.5, 0.5, 0, 0.1]);
    const at = (x, y) => [x / W, y / H, 0, 0.99];
    pose[12] = at(300, 200);
    pose[14] = at(300, 260);
    pose[16] = at(300 + 50 * Math.sin((deg * Math.PI) / 180), 260 - 50 * Math.cos((deg * Math.PI) / 180));
    const x = 100 + (HAND_SPEED * ms) / 1000;
    const pts = Array.from({ length: 21 }, (_, k) => [(x + k) / W, (150 - 3 * k) / H, 0]);
    const closed = BLINKS.some((b) => ms >= b && ms < b + 150) || (ms > 5000 && ms < 5900);
    track.push(line(ms, {
      hands: [{ side: 'right', score: 0.9, pts }], pose,
      face: { pts: [], blink_l: closed ? 0.9 : 0.05, blink_r: closed ? 0.85 : 0.05 },
    }));
  }
  await fs.writeFile(path.join(dir, 'track.jsonl'), track.join('\n'));

  const sensors = [];
  for (let ms = 0; ms < 6000; ms += 10) {
    const jolt = JOLTS.some((j) => Math.abs(ms - j) < 15) ? 8 : 0;
    sensors.push(line(ms, { type: 'accel', v: [0, 9.81 + jolt, 0] }), line(ms, { type: 'gyro', v: [0, 0.5, 0] }));
  }
  await fs.writeFile(path.join(dir, 'sensors.jsonl'), sensors.join('\n'));
  await fs.writeFile(path.join(dir, 'path.jsonl'), Array.from({ length: 61 }, (_, i) => line(i * 100, { p: [i * 0.05, 1.5, 0], q: [0, 0, 0, 1], state: 'tracking' })).join('\n'));
  const cloud = Array.from({ length: 200 }, (_, i) => `${1 + (i % 10) / 10} ${0.7 + (i % 3) / 100} ${2 + (i % 7) / 10} 0.8`);
  await fs.writeFile(path.join(dir, 'cloud.ply'), ['ply', 'format ascii 1.0', `element vertex ${cloud.length}`, 'property float x', 'property float y', 'property float z', 'property float confidence', 'end_header', ...cloud].join('\n'));
  await fs.writeFile(path.join(dir, 'meta.json'), JSON.stringify({
    schema: 1, id: ID, mode: 'video', created_utc: '2026-01-02T03:04:05Z', video_start_ns: START, duration_ms: 6000,
    width: W, height: H, fps: 30, device: 'sintético', lens: 'back', question: '¿Cuántos golpes?', location_enabled: false,
  }));
  await fs.writeFile(path.join(dir, '.complete'), '');
  return { root, dir };
}
