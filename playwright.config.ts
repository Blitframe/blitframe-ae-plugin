import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/screens',
  fullyParallel: true,
  reporter: [['list']],
  use: {
    // Measure the actual scroll gutters of the desktop panel even in headless Chromium.
    launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] },
    baseURL: 'http://localhost:3000',
    viewport: { width: 420, height: 760 },
  },
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:3000/panel/index.html',
    reuseExistingServer: true,
  },
});
