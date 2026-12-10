import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Tests laufen gegen die Quellen des Kerns, nicht gegen packages/core/dist (ein Modulstand je Lauf).
const core = path.resolve(import.meta.dirname, 'packages/core/src');

export default defineConfig({
  resolve: { alias: [{ find: /^@rust-companion\/core\/(.*)\.js$/, replacement: `${core}/$1.ts` }] },
  test: {
    testTimeout: 15_000,
    pool: 'forks',
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts', 'test/**/*.test.ts'],
  },
});
