import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    // Live tests call real Twilio/LLM services and are never part of the default run.
    exclude: ['tests/live/**', 'node_modules/**', 'dist/**'],
    environment: 'node',
    testTimeout: 10_000,
  },
});
