import { defineConfig, devices } from '@playwright/test';

/** Runs against a stack started with `docker compose up` (see scripts/e2e.sh). */
export default defineConfig({
  testDir: '.',
  timeout: 10 * 60_000,
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env['E2E_BASE_URL'] ?? 'http://localhost:3000',
    // The Google Cloud demo sits behind one shared password (deploy/gcp/Caddyfile).
    ...(process.env['E2E_PASSWORD']
      ? {
          httpCredentials: {
            username: process.env['E2E_USER'] ?? 'replicut',
            password: process.env['E2E_PASSWORD'],
          },
        }
      : {}),
    ...devices['Desktop Chrome'],
  },
});
