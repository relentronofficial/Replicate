import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Tests start a real Postgres 16 container (Testcontainers); first pull can be slow.
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
