import { defineConfig } from 'vitest/config';

export default defineConfig(() => ({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/web-test',
  resolve: { conditions: ['@landhub/source'] },
  ssr: { resolve: { conditions: ['@landhub/source'] } },
  test: {
    name: 'web',
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    watch: false,
  },
}));
