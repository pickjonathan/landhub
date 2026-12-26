import { defineConfig } from 'vitest/config';

export default defineConfig({ root: import.meta.dirname, test: { name: '@landhub/shared', watch: false, environment: 'node', include: ['src/**/*.spec.ts'] } });
