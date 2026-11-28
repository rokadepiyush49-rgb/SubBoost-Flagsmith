import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const ROOT = fileURLToPath(new URL('.', import.meta.url));

// Two pages: the demo store (index.html) and the SubBoost dashboard
// (dashboard.html). server.mjs runs Vite in middleware mode next to the API.
// The app imports ../shared/pricing.js (shared with the server) and reads the
// VITE_* Flagsmith keys from the .env that bootstrap.mjs writes.
export default defineConfig({
  root: 'app',
  envDir: ROOT,
  plugins: [react()],
  server: { fs: { allow: [ROOT] } },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        store: fileURLToPath(new URL('app/index.html', import.meta.url)),
        dashboard: fileURLToPath(new URL('app/dashboard.html', import.meta.url)),
      },
    },
  },
});
