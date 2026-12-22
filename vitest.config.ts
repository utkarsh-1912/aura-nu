import path from 'path';
import { defineConfig } from 'vitest/config';

/**
 * Test runner config, kept separate from vite.config.ts so test runs skip the Tailwind/React build plugins
 * and the client-build guard.
 *
 * Isolation stays ON. `isolate: false` was measured on this suite (571 tests, 43 files, 2026-11-29) and gave
 * no difference beyond run-to-run noise on a shared machine (14.1 and 18.9 s without isolation vs 40.2 and
 * 14.2 s with it), so per-file module isolation wins. Re-measure on a quiet machine before changing it.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    include: ['tests/**/*.test.{ts,tsx}', 'src/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', 'dist/**', 'tests/perf/**'],
    environment: 'node',
    pool: 'threads',
    // In-process Postgres (PGlite) boots per suite; on loaded 2-core CI runners that can exceed 20 s.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
