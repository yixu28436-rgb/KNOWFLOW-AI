import { defineConfig } from 'vitest/config'

/**
 * Unit tests (`test/unit`) are DB-free. Integration tests (`test/integration`)
 * use the real `knowflow_test` database and are executed serially because they
 * reset shared tables between files. Run via:
 *   pnpm --filter @knowflow/api test
 *   pnpm --filter @knowflow/api test:integration
 */
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    fileParallelism: false,
    pool: 'forks',
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
})
