import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { testTimeout: 15_000, pool: 'forks', include: ['src/**/*.test.ts', 'test/**/*.test.ts'] },
});
