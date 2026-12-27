import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    typecheck: { enabled: true, include: ['tests/**/*.test-d.ts'] },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/types.ts'], // Has no code.
      reporter: ['text', 'json-summary', 'lcov'],
      thresholds: { statements: 95, branches: 95, functions: 95, lines: 95 },
    },
  },
});
