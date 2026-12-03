import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Vitest 5 transforms with Oxc: compile JSX with the automatic React runtime.
  oxc: { jsx: { runtime: 'automatic' } },
  test: { environment: 'jsdom', testTimeout: 15_000, setupFiles: ['./test/setup.ts'] },
});
