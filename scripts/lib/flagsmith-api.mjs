// Small helper around the Flagsmith Admin (management) API of a self-hosted
// instance. Used by the scripts and by server/experiment.mjs (dashboard). The SDK side (exposures
// and events) lives in app/src/flagsmith.js, server/ and scripts/simulate.mjs.
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FLAGSMITH_URL = process.env.FLAGSMITH_URL ?? 'http://localhost:8000';
export const API = `${FLAGSMITH_URL}/api/v1`;
const STATE_PATH = resolve(ROOT, 'flagsmith/.state.json');

export function readEnvFile(path) {
  const full = resolve(ROOT, path);
  if (!existsSync(full)) return {};
  return Object.fromEntries(
    readFileSync(full, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
}

export function writeEnvFile(path, values, header = '') {
  const body = Object.entries(values)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  writeFileSync(resolve(ROOT, path), `${header}${body}\n`, { mode: 0o600 });
}

export function loadState() {
  return existsSync(STATE_PATH) ? JSON.parse(readFileSync(STATE_PATH, 'utf8')) : {};
}

export function saveState(state) {
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
}

export function loadConfig() {
  return JSON.parse(readFileSync(resolve(ROOT, 'experiment.config.json'), 'utf8'));
}

let token;

async function login() {
  const file = readEnvFile('flagsmith/.admin.env');
  const email = process.env.FLAGSMITH_ADMIN_EMAIL ?? file.FLAGSMITH_ADMIN_EMAIL;
  const password = process.env.FLAGSMITH_ADMIN_PASSWORD ?? file.FLAGSMITH_ADMIN_PASSWORD;
  if (!email || !password) {
    throw new Error(
      'Set FLAGSMITH_ADMIN_EMAIL and FLAGSMITH_ADMIN_PASSWORD (in flagsmith/.admin.env or the environment). ' +
        'Create the user by signing up at ' + FLAGSMITH_URL,
    );
  }
  const res = await fetch(`${API}/auth/login/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`Login failed: ${res.status} ${await res.text()}`);
  token = (await res.json()).key;
}

export async function api(method, path, body) {
  if (!token) await login();
  // Paths are relative to /api/v1, except full /api/... paths (e.g. /api/__future__/...).
  const res = await fetch(path.startsWith('/api/') ? `${FLAGSMITH_URL}${path}` : `${API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Token ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? safeJson(text) : null;
  if (!res.ok) {
    const err = new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 500)}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export const results = (data) => (Array.isArray(data) ? data : (data?.results ?? []));
