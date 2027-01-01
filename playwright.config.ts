import { defineConfig, devices } from '@playwright/test';

/** Set E2E_PORT to run several test processes side by side. */
const port = Number(process.env.E2E_PORT ?? 4173);

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: `test-results/${port}`,
  timeout: 120_000,
  // A whole export has to fit in, also on a busy computer.
  expect: { timeout: 30_000 },
  fullyParallel: true,
  workers: 3,
  forbidOnly: !!process.env.CI,
  use: { baseURL: `http://localhost:${port}` },
  projects: [
    // The full Chromium build, not the headless shell: closer to what users run.
    { name: 'chromium', use: { ...devices['Desktop Chrome'], channel: 'chromium' }, workers: 2 },
    // One at a time: several Firefox instances in parallel stall on Windows.
    { name: 'firefox', use: devices['Desktop Firefox'], workers: 1 },
  ],
  webServer: {
    command: `npx vite preview --port ${port} --strictPort --bypass-lock`,
    url: `http://localhost:${port}`,
    timeout: 20_000,
    reuseExistingServer: false,
  },
});
