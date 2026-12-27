import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const main = fileURLToPath(new URL('../.sdk/main/packages/core/dist/index.js', import.meta.url));
if (!existsSync(main)) {
  throw new Error('Run `npm run sdk` first: the page also replays plans on AI Connect\'s main branch.');
}

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  // GitHub Pages serves the site under the repository's name.
  base: './',
  plugins: [react()],
  resolve: { alias: { 'aiconnect-main': main } },
  worker: { format: 'es' },
  build: { target: 'es2024', chunkSizeWarningLimit: 1500 },
});
