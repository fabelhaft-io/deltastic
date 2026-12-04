import { defineConfig, devices } from '@playwright/test';

// The end-to-end tests run against the production build (`npm run build` first): only the build carries the
// Content Security Policy. DELTASTIC_BASE must be the same as for the build (CI uses /deltastic/, like Pages).
const base = process.env.DELTASTIC_BASE ?? '/';

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:4173${base}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run preview',
    url: `http://localhost:4173${base}`,
    reuseExistingServer: !process.env.CI,
  },
});
