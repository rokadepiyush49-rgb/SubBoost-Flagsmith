#!/usr/bin/env node
// Soundtrack for the SubBoost film: a warm electronic bed plus sound effects
// timed to the film (video/film.html), synthesised from scratch (no samples),
// then mixed under the ElevenLabs voiceover.
//
//   node video/audio.mjs   -> video/out/music.wav, then video/out/subboost-film.mp4
//                             (needs video/out/silent.mp4 from render.mjs)
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'out');
const SR = 44100;
const DUR = 36.1;
const N = Math.ceil(SR * DUR);
const L = new Float32Array(N);
const R = new Float32Array(N);
const TAU = Math.PI * 2;
const midi = (m) => 440 * 2 ** ((m - 69) / 12);

// deterministic noise
let seed = 1234567;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;

function put(i, v, pan = 0) {
  if (i < 0 || i >= N) return;
  const a = ((pan + 1) * Math.PI) / 4;
  L[i] += v * Math.cos(a);
  R[i] += v * Math.sin(a);
}

/** How full the bed is at time t (follows the film's sections). */
function energy(t) {
  if (t < 4.05) return 0.55;
  if (t < 25.88) return 1;
  if (t < 29.4) return 0.6;
  if (t < 31.62) return 0.85;
  return 0.9;
}

// ---------------------------------------------------------------- bed
const BPM = 100;
const BEAT = 60 / BPM;
const CHORDS = [
  [50, 54, 57, 61, 64], // Dmaj9
  [47, 50, 54, 57, 61], // Bm9
  [43, 47, 50, 54, 57], // Gmaj9
  [45, 49, 52, 54, 59], // A6/9
];
const CHORD_LEN = BEAT * 8;
const chordAt = (t) => CHORDS[Math.floor(t / CHORD_LEN) % CHORDS.length];

function pad(start, len, notes, amp, bright) {
  const a = 0.9, rel = 1.4;
  const i0 = Math.floor(start * SR), i1 = Math.min(N, Math.floor((start + len + rel) * SR));
  notes.forEach((m, ni) => {
    [-6, 6].forEach((cents, di) => {
      const f = midi(m) * 2 ** (cents / 1200);
      const pan = (ni / (notes.length - 1)) * 1.2 - 0.6 + (di ? 0.15 : -0.15);
      for (let i = i0; i < i1; i++) {
        const t = i / SR, lt = t - start;
        const env = Math.min(1, lt / a) * (lt > len ? Math.max(0, 1 - (lt - len) / rel) : 1);
        const ph = TAU * f * t;
        const b = bright * energy(t);
        const v = Math.sin(ph) + b * 0.32 * Math.sin(2 * ph) + b * 0.12 * Math.sin(3 * ph);
        put(i, v * env * amp * (0.85 + 0.15 * Math.sin(TAU * 0.2 * t + ni)), pan);
      }
    });
  });
}

for (let s = 0; s < DUR; s += CHORD_LEN) pad(s, CHORD_LEN, chordAt(s), 0.022, 0.6);

function bass(t0, t1) {
  for (let t = Math.ceil(t0 / BEAT) * BEAT; t < t1; t += BEAT) {
    const f = midi(chordAt(t)[0] - 12);
    const i0 = Math.floor(t * SR), n = Math.floor(0.55 * SR);
    for (let j = 0; j < n; j++) {
      const lt = j / SR;
      const env = Math.min(1, lt / 0.012) * Math.exp(-lt / 0.22);
      put(i0 + j, Math.sin(TAU * f * lt) * env * 0.16 * energy(t));
    }
  }
}
function kick(t0, t1) {
  for (let t = Math.ceil(t0 / (BEAT * 2)) * BEAT * 2; t < t1; t += BEAT * 2) {
    const i0 = Math.floor(t * SR), n = Math.floor(0.3 * SR);
    let ph = 0;
    for (let j = 0; j < n; j++) {
      const lt = j / SR, f = 45 + 80 * Math.exp(-lt / 0.03);
      ph += (TAU * f) / SR;
      put(i0 + j, Math.sin(ph) * Math.exp(-lt / 0.12) * 0.32);
    }
  }
}
function hats(t0, t1) {
  for (let t = Math.ceil(t0 / (BEAT / 2)) * (BEAT / 2) + BEAT / 2; t < t1; t += BEAT) {
    const i0 = Math.floor(t * SR), n = Math.floor(0.05 * SR);
    let prev = 0;
    for (let j = 0; j < n; j++) {
      const x = rnd(), hp = x - prev; prev = x;
      put(i0 + j, hp * Math.exp(-j / SR / 0.012) * 0.03, 0.3);
    }
  }
}
function plucks(t0, t1) {
  let k = 0;
  for (let t = Math.ceil(t0 / (BEAT / 2)) * (BEAT / 2); t < t1; t += BEAT / 2, k++) {
    const ch = chordAt(t), m = ch[[1, 2, 3, 4, 3, 2][k % 6]] + 12;
    const f = midi(m), i0 = Math.floor(t * SR), n = Math.floor(0.35 * SR);
    for (let j = 0; j < n; j++) {
      const lt = j / SR, ph = TAU * f * lt;
      put(i0 + j, (Math.sin(ph) + 0.3 * Math.sin(2 * ph)) * Math.exp(-lt / 0.13) * 0.045, k % 2 ? 0.45 : -0.45);
    }
  }
}
bass(4.05, 25.6); bass(29.4, 31.5);
kick(9.59, 25.6);
hats(9.59, 25.6);
plucks(9.59, 25.6); plucks(29.4, 31.4);

// ---------------------------------------------------------------- sound effects
function tone(t, f0, f1, len, amp, decay, pan = 0, harm = 0) {
  const i0 = Math.floor(t * SR), n = Math.floor(len * SR);
  let ph = 0;
  for (let j = 0; j < n; j++) {
    const lt = j / SR, f = f1 + (f0 - f1) * Math.exp(-lt / 0.025);
    ph += (TAU * f) / SR;
    put(i0 + j, (Math.sin(ph) + harm * Math.sin(2 * ph)) * Math.min(1, lt / 0.003) * Math.exp(-lt / decay) * amp, pan);
  }
}
const pop = (t, p = 900, amp = 0.1, pan = 0) => tone(t, p * 1.7, p, 0.18, amp, 0.05, pan, 0.2);
const tick = (t, f, amp = 0.05) => tone(t, f, f, 0.05, amp, 0.012);
function click(t) {
  const i0 = Math.floor(t * SR);
  let prev = 0;
  for (let j = 0; j < 0.02 * SR; j++) { const x = rnd(), hp = x - prev; prev = x; put(i0 + j, hp * Math.exp(-j / SR / 0.003) * 0.35); }
  tone(t, 2600, 2400, 0.03, 0.08, 0.006);
}
function whoosh(t, len, amp = 0.12, pan = 0) {
  const i0 = Math.floor(t * SR), n = Math.floor(len * SR);
  let y = 0;
  for (let j = 0; j < n; j++) {
    const x = j / n, c = 0.02 + 0.25 * Math.sin(Math.PI * x);
    y += c * (rnd() - y);
    put(i0 + j, y * Math.sin(Math.PI * x) ** 2 * amp * 3, pan);
  }
}
function impact(t, amp = 0.4) {
  tone(t, 110, 42, 1.0, amp, 0.35);
  whoosh(t - 0.02, 0.35, 0.08);
}
function chime(t, notes, amp = 0.06, decay = 0.9) {
  notes.forEach((m, i) => tone(t + i * 0.08, midi(m), midi(m), decay * 3, amp, decay, i % 2 ? 0.3 : -0.3, 0.15));
}
function sweep(t, len, f0, f1, amp) {
  const i0 = Math.floor(t * SR), n = Math.floor(len * SR);
  let ph = 0;
  for (let j = 0; j < n; j++) {
    const x = j / n, f = f0 * (f1 / f0) ** x;
    ph += (TAU * f) / SR;
    put(i0 + j, (Math.sin(ph) + 0.4 * Math.sin(1.5 * ph)) * Math.sin(Math.PI * x) * amp, Math.sin(TAU * x) * 0.6);
  }
}

// S1: clutter cards land, then clear
[0.2, 0.45, 0.35, 0.6, 0.75, 0.3, 0.5, 0.85, 0.95].forEach((d, i) => pop(0.15 + d + 0.05, 700 + i * 37, 0.045, ((i % 3) - 1) * 0.6));
whoosh(3.35, 0.75, 0.10);
// S2: SubBoost
whoosh(3.95, 0.35, 0.06); chime(4.62, [74, 78, 81, 85], 0.035, 0.8);
// S3: cut to white, orb grows
whoosh(5.6, 0.4, 0.08); chime(5.95, [86, 90], 0.03, 0.6); sweep(6.7, 0.9, 300, 900, 0.03);
// S4: experiment panel, bars, start click, variant cards
impact(9.59, 0.3);
[10.35, 10.5, 10.65].forEach((t, i) => tick(t, 1200 + i * 200, 0.05));
click(11.45); chime(11.5, [81, 86], 0.035, 0.5);
[[12.27, 820], [13.15, 920], [13.68, 1030]].forEach(([t, p], i) => { whoosh(t - 0.1, 0.35, 0.05, i - 1); pop(t + 0.05, p, 0.11, i - 1); });
// S5: event rows
for (let i = 0; i < 6; i++) pop(14.95 + i * 0.42 + 0.05, 760 + i * 60, 0.09, 0.4);
// S6: counter ticks, +25.5% chime
whoosh(18.4, 0.4, 0.07);
for (let t = 18.6, i = 0; t < 20.05; t += 0.06, i++) tick(t, 700 + i * 28, 0.025);
chime(20.55, [81, 86, 90], 0.05, 0.7);
// S7: bad news
impact(23.59, 0.42); tone(24.0, 520, 300, 0.4, 0.07, 0.12); tone(24.05, 420, 260, 0.4, 0.06, 0.12); tone(24.3, 380, 230, 0.4, 0.06, 0.12);
// S8: decision
whoosh(25.85, 0.45, 0.08); pop(26.8, 700, 0.08);
click(27.55); sweep(27.6, 0.8, 600, 3200, 0.05); chime(27.65, [86, 93, 98], 0.03, 1.0);
chime(28.4, [74, 81, 86], 0.035, 1.0);
// S9: stop guessing -> start testing
whoosh(29.35, 0.4, 0.07);
for (let i = 0; i < 8; i++) pop(29.55 + i * 0.06, 500, 0.035, ((i % 3) - 1) * 0.6);
whoosh(30.35, 0.35, 0.07);
for (let i = 0; i < 8; i++) tick(30.5 + i * 0.07, 900 * 2 ** (i / 8), 0.05);
// S10: resolve and wordmark
impact(31.62, 0.22);
pad(31.62, 3.0, [50, 57, 62, 66, 69, 73], 0.03, 0.9);
chime(31.7, [74, 81, 86, 90], 0.04, 1.6);
for (let i = 0; i < 8; i++) tick(31.66 + i * 0.06, 2200, 0.03);
pop(32.65, 880, 0.07);

// ---------------------------------------------------------------- master
for (let i = 0; i < N; i++) {
  const t = i / SR;
  const fade = Math.min(1, t / 0.4) * (t > 35.2 ? Math.max(0, 1 - (t - 35.2) / 0.9) : 1);
  L[i] *= fade; R[i] *= fade;
}
let peak = 0;
for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
const g = 0.7 / peak;
const pcm = Buffer.alloc(44 + N * 4);
pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + N * 4, 4); pcm.write('WAVE', 8);
pcm.write('fmt ', 12); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(2, 22);
pcm.writeUInt32LE(SR, 24); pcm.writeUInt32LE(SR * 4, 28); pcm.writeUInt16LE(4, 32); pcm.writeUInt16LE(16, 34);
pcm.write('data', 36); pcm.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) {
  pcm.writeInt16LE(Math.round(Math.tanh(L[i] * g) * 32000), 44 + i * 4);
  pcm.writeInt16LE(Math.round(Math.tanh(R[i] * g) * 32000), 46 + i * 4);
}
const music = join(OUT, 'music.wav');
writeFileSync(music, pcm);
console.log(`${music} · ${DUR}s`);

// ---------------------------------------------------------------- mix with the voiceover
const silent = join(OUT, 'silent.mp4');
if (!existsSync(silent)) {
  console.log('No video/out/silent.mp4 yet: run `node video/render.mjs`, then this again.');
  process.exit(0);
}
const final = join(OUT, 'subboost-film.mp4');
execFileSync('ffmpeg', ['-y', '-loglevel', 'error',
  '-i', silent, '-i', music, '-i', join(HERE, 'assets/voice/voiceover.mp3'),
  '-filter_complex',
  '[2:a]aresample=44100,pan=stereo|c0=c0|c1=c0,adelay=600|600,apad,asplit=2[vo1][vo2];' +
  '[1:a]volume=0.4[mus];' +
  '[mus][vo1]sidechaincompress=threshold=0.02:ratio=6:attack=15:release=400[duck];' +
  '[duck][vo2]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95,loudnorm=I=-15:TP=-1.5:LRA=11[a]',
  '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-shortest', final], { stdio: 'inherit' });
console.log(final);
