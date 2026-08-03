import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 35_000,
  expect: { timeout: 7_000 },
  fullyParallel: false,
  workers: 1,
  outputDir: 'artifacts/test-results',
  use: {
    baseURL: 'http://127.0.0.1:5188',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run dev',
    url: 'http://127.0.0.1:5188',
    reuseExistingServer: true,
    timeout: 30_000,
  },
  projects: [
    {
      name: 'desktop-chrome',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
      },
    },
    {
      name: 'capture-retina',
      testMatch: /capture\.spec\.ts/,
      timeout: 600_000,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1728, height: 1117 },
        deviceScaleFactor: 2,
        video: { mode: 'on', size: { width: 1728, height: 1116 } },
      },
    },
    {
      name: 'benchmark-retina',
      testMatch: /benchmark\.spec\.ts/,
      timeout: 150_000,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1728, height: 1117 },
        deviceScaleFactor: 2,
      },
    },
  ],
});
