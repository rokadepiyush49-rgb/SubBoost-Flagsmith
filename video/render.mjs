#!/usr/bin/env node
// Renders video/film.html frame by frame in headless Chrome and encodes it.
//
//   node video/render.mjs                    full film -> video/out/silent.mp4
//   node video/render.mjs --stills 2,7.8,12  single frames -> video/out/stills/*.png
//
// Each frame calls window.renderAt(t) for an exact timestamp, so motion is
// identical every render and independent of machine speed.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'out');
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const args = process.argv.slice(2);
const stills = args.includes('--stills') ? args[args.indexOf('--stills') + 1].split(',').map(Number) : null;

mkdirSync(join(OUT, 'stills'), { recursive: true });
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--hide-scrollbars', '--force-color-profile=srgb', '--autoplay-policy=no-user-gesture-required'],
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
});
const page = await browser.newPage();
await page.goto(`${pathToFileURL(join(HERE, 'film.html')).href}?t=0`, { waitUntil: 'networkidle0' });
await page.evaluate(() => window.filmReady);
const { DURATION, FPS } = await page.evaluate(() => window.FILM);

async function frame(t) {
  await page.evaluate((x) => window.renderAt(x), t);
  return page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 1920, height: 1080 } });
}

if (stills) {
  for (const t of stills) {
    const file = join(OUT, 'stills', `t${t.toFixed(2)}.png`);
    writeFileSync(file, await frame(t));
    console.log(file);
  }
  await browser.close();
  process.exit(0);
}

const out = join(OUT, 'silent.mp4');
const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] });
const done = new Promise((res, rej) => ff.on('close', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg exited ${c}`)))));

const frames = Math.round(DURATION * FPS);
const started = Date.now();
for (let i = 0; i < frames; i++) {
  const buf = await frame(i / FPS);
  if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
  if (i % 90 === 0) console.log(`frame ${i}/${frames} · ${((Date.now() - started) / 1000).toFixed(0)} s`);
}
ff.stdin.end();
await done;
await browser.close();
console.log(`${out} · ${frames} frames in ${((Date.now() - started) / 1000).toFixed(0)} s`);
