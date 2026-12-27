import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const main = fileURLToPath(new URL('../.sdk/main/packages/core/dist/index.js', import.meta.url));
if (!existsSync(main)) {
  throw new Error('Run `npm run sdk` first: the page also replays plans on AI Connect\'s main branch.');
}

const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const release: string = readJson('../node_modules/@tensorpass/aiconnect/package.json').version;
const commit = /[0-9a-f]{40}/.exec(readJson('../package.json').scripts.sdk)![0].slice(0, 7);

export default defineConfig({
  // The versions a saved run names.
  define: { AICONNECT: JSON.stringify({ npm: release, main: `main at ${commit}` }) },
  root: fileURLToPath(new URL('.', import.meta.url)),
  // GitHub Pages serves the site under the repository's name.
  base: './',
  plugins: [react()],
  resolve: { alias: { 'aiconnect-main': main } },
  worker: { format: 'es' },
  build: { target: 'es2024', chunkSizeWarningLimit: 1500 },
});
