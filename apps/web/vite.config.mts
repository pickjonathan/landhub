import { nxReadySignal } from '@nx/vite/plugins/nx-ready-signal.plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const API = 'http://127.0.0.1:4300';
/** Everything the API serves on the hub's own origin. The Host header stays, because sign-in and tokens depend on it. */
const proxy = Object.fromEntries(
  ['/v1', '/auth', '/oauth', '/mcp', '/hooks', '/.well-known'].map((path) => [
    path,
    { target: API, changeOrigin: false },
  ]),
);

export default defineConfig(() => ({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/web',
  // In development the shared library comes straight from its source.
  resolve: {
    conditions: [
      '@landhub/source',
      'module',
      'browser',
      'development|production',
    ],
  },
  server: { port: 4200, strictPort: true, host: '127.0.0.1', proxy },
  preview: { port: 4200, strictPort: true, host: '127.0.0.1', proxy },
  plugins: [react(), nxReadySignal()],
  build: {
    outDir: './dist',
    emptyOutDir: true,
    reportCompressedSize: true,
    chunkSizeWarningLimit: 800,
  },
}));
