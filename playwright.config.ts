import { defineConfig } from '@playwright/test';

const port = Number(process.env.PLAYWRIGHT_PORT || 4173);

export default defineConfig({
  testDir: './tests/ui',
  globalSetup: './tests/ui/coverageSetup.ts',
  timeout: 30000,
  workers: 1,
  use: {
    browserName: 'webkit',
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1380, height: 850 },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `yarn exec vite --host 127.0.0.1 --port ${port}`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
  },
});
