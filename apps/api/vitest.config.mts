import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  resolve: { conditions: ['@landhub/source', 'module', 'node', 'development|production'] },
  ssr: { resolve: { conditions: ['@landhub/source', 'module', 'node', 'development|production'] } },
  test: { name: '@landhub/api', watch: false, environment: 'node', include: ['src/**/*.spec.ts'], setupFiles: ['reflect-metadata'] },
});
