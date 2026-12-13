import { defineConfig } from 'vitest/config';

const target = process.env.TARGET ?? 'emulator';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // These tests talk to a real (or emulated) service: allow for long polls and redelivery.
    testTimeout: 120_000,
    hookTimeout: 60_000,
    // Files run in parallel; tests inside a file run in order (cognito relies on that).
    fileParallelism: true,
    reporters: ['default', 'json'],
    outputFile: { json: `reports/${target}.json` },
  },
});
