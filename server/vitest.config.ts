import { defineConfig } from 'vitest/config';
import os from 'node:os';
import path from 'node:path';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      JWT_SECRET: 'test-secret-not-for-production',
      UPLOAD_DIR: path.join(os.tmpdir(), `sdw-test-uploads-${process.pid}`),
      SEED_ON_START: 'false',
    },
  },
});
