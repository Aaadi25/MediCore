import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { fileParallelism: false, testTimeout: 20000, hookTimeout: 30000, globalSetup: './test/globalSetup.ts', reporters: ['default', 'junit'], outputFile: { junit: './test-results/junit.xml' } } });
