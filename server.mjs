#!/usr/bin/env node
// SubBoost server: one process for the demo store, the dashboard and the API.
//
//   /                 the Brewline Coffee demo store (React, app/index.html)
//   /dashboard        the SubBoost results dashboard (app/dashboard.html)
//   POST /api/orders  demo payment; on approval sends purchase_completed and
//                     subscription_created to Flagsmith (server/orders.mjs)
//   GET  /api/report  experiment + results from the Flagsmith Admin API
//   POST /api/report/refresh   ask Flagsmith to recompute results
//   POST /api/explain AI readout of the results (Claude)
//
//   npm run dev    Vite in middleware mode (hot reload)
//   npm start      serves the production build in dist/ (run `npm run build` first)
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, resolve, normalize } from 'node:path';
import { ROOT, readEnvFile } from './scripts/lib/flagsmith-api.mjs';
import { createOrder, recordAbandonment } from './server/orders.mjs';
import { getReport, refreshResults } from './server/experiment.mjs';
import { explain, aiConfigured } from './server/explain.mjs';
import { flagsmith } from './server/flagsmith.mjs';

const PROD = process.argv.includes('--prod');
const env = { ...readEnvFile('.env'), ...process.env };
const PORT = Number(env.PORT ?? 5190);
const DIST = resolve(ROOT, 'dist');

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100_000) throw Object.assign(new Error('Body too large'), { status: 413 });
  }
  return raw ? JSON.parse(raw) : {};
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const routes = {
  'POST /api/orders': async (req) => createOrder(await readJson(req)),
  'POST /api/abandon': async (req) => recordAbandonment(await readJson(req)),
  'GET /api/report': async () => ({ status: 200, body: { ...(await getReport()), ai: aiConfigured() } }),
  'POST /api/report/refresh': async () => ({ status: 202, body: await refreshResults() }),
  'POST /api/explain': async () => ({ status: 200, body: await explain(await getReport()) }),
};

async function handleApi(req, res) {
  const route = routes[`${req.method} ${req.url.split('?')[0]}`];
  if (!route) return send(res, 404, { error: 'Not found' });
  try {
    const { status, body } = await route(req);
    send(res, status, body);
  } catch (error) {
    console.error(error);
    send(res, error.status ?? 500, { error: error.message });
  }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

function serveStatic(req, res) {
  let path = decodeURIComponent(req.url.split('?')[0]);
  if (path === '/') path = '/index.html';
  if (path === '/dashboard') path = '/dashboard.html';
  const file = normalize(join(DIST, path));
  if (!file.startsWith(DIST) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
}

let vite;
if (!PROD) {
  const { createServer: createVite } = await import('vite');
  vite = await createVite({
    configFile: resolve(ROOT, 'vite.config.js'),
    server: { middlewareMode: true },
    appType: 'mpa',
  });
} else if (!existsSync(DIST)) {
  throw new Error('No dist/ folder. Run `npm run build` first.');
}

const server = createServer((req, res) => {
  if (req.url.startsWith('/api/')) return void handleApi(req, res);
  if (!vite) return serveStatic(req, res);
  if (req.url === '/dashboard' || req.url.startsWith('/dashboard?')) req.url = req.url.replace('/dashboard', '/dashboard.html');
  vite.middlewares(req, res, () => {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  });
});

server.listen(PORT, () => {
  console.log(`SubBoost ${PROD ? '(production build)' : '(dev)'}`);
  console.log(`  Store      http://localhost:${PORT}/`);
  console.log(`  Dashboard  http://localhost:${PORT}/dashboard`);
  console.log(`  AI readout ${aiConfigured() ? 'on (Claude)' : 'off (set ANTHROPIC_API_KEY to turn it on)'}`);
});

// Send any buffered Flagsmith events before exiting.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await flagsmith.close();
    process.exit(0);
  });
}
