import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  use: {
    channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL ?? 'chrome',
    viewport: { width: 1280, height: 820 },
    trace: 'retain-on-failure',
  },
});
