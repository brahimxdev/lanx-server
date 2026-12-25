import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // Spec files share one outbox: in parallel, one file's relay takes another's events.
    fileParallelism: false,
  },
});
