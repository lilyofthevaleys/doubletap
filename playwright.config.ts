import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: 3,
  timeout: 20_000,
  use: { baseURL: 'http://localhost:4611', browserName: 'chromium' },
  webServer: {
    command: 'npx vite preview --config web/vite.config.ts --port 4611 --strictPort',
    url: 'http://localhost:4611', reuseExistingServer: false,
  },
});
