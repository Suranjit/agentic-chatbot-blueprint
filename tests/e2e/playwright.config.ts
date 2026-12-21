import { defineConfig, devices } from '@playwright/test';

const WEB_PORT = Number(process.env.WEB_PORT ?? 5174);

/**
 * Starts the whole stack (API, worker, web) against the emulator lane and drives it in Chromium.
 * Run through `make test-browser`, which supplies the emulator environment.
 */
export default defineConfig({
  testDir: 'browser',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    trace: 'retain-on-failure',
    ...devices['Desktop Chrome'],
  },
  webServer: {
    command: 'bash ../../scripts/dev.sh',
    url: `http://127.0.0.1:${WEB_PORT}/healthz`,
    timeout: 120_000,
    reuseExistingServer: false,
    env: {
      WEB_PORT: String(WEB_PORT),
      API_PORT: String(Number(process.env.API_PORT ?? 8081)),
      TAU2_BRIDGE_PORT: String(Number(process.env.TAU2_BRIDGE_PORT ?? 8092)),
      // Slow the scripted model down so the test can reload in the middle of an answer.
      SCRIPTED_CHUNK_DELAY_MS: '120',
      LOG_LEVEL: 'warn',
    },
  },
});
