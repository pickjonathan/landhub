import { defineConfig } from '@playwright/test';

/** The desktop app by itself, with a scripted ACP agent in place of Claude Code and Codex. It needs none of the services. */
export default defineConfig({
  testDir: './desktop',
  outputDir: './test-results/desktop',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  workers: 2,
  retries: 0,
  reporter: [['list']],
});
