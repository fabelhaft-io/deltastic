import { defineConfig, devices } from '@playwright/test';

// `npm run screenshots`: the README images (docs/screenshots/), from synthetic data against the production build.
export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.shot.ts',
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:4173/',
    viewport: { width: 1200, height: 900 },
    deviceScaleFactor: 1,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1200, height: 900 } } }],
  webServer: { command: 'npm run preview', url: 'http://localhost:4173/', reuseExistingServer: true },
});
