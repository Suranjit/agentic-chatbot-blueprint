import { defineConfig } from 'vitest/config';

// cdk.out holds copies of the repository (the Docker build context); never test those.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], exclude: ['cdk.out/**'] } });
