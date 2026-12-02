import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/ui',
  globalSetup: './tests/ui/coverageSetup.ts',
  timeout: 30000,
  workers: 1,
  use: { browserName: 'webkit', baseURL: 'http://127.0.0.1:4173', viewport: { width: 1380, height: 850 }, screenshot: 'only-on-failure' },
  webServer: { command: 'yarn exec vite --host 127.0.0.1 --port 4173', url: 'http://127.0.0.1:4173', reuseExistingServer: false },
});
