import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  timeout: 60_000,
  use: {
    screenshot: 'off',
    video: 'off',
    trace: 'off',
  },
  projects: [
    { name: 'electron' },
  ],
});

