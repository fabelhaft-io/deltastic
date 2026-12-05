import { defineConfig, devices } from '@playwright/test';

// The end-to-end tests run against the production build (`npm run build` first): only the build carries the
// Content Security Policy. DELTASTIC_BASE must be the same as for the build (CI uses /deltastic/, like Pages).
// DELTASTIC_E2E_SERVER=external: something else serves the app on port 4173 (the Docker image in CI).
const base = process.env.DELTASTIC_BASE ?? '/';
const external = process.env.DELTASTIC_E2E_SERVER === 'external';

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
  ...(external
    ? {}
    : {
        webServer: {
          command: 'npm run preview',
          url: `http://localhost:4173${base}`,
          reuseExistingServer: !process.env.CI,
        },
      }),
});
