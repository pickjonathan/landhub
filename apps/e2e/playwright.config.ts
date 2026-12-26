import { defineConfig, devices } from '@playwright/test';

/**
 * Against the real thing: Keycloak, Dex, Postgres, kagent, with the scripted model and the stand-ins for Slack and GitHub.
 * Start them first (see the README): services:up, kagent:up, stubs, dev.
 */
export default defineConfig({
  testDir: './src',
  timeout: 60_000,
  expect: { timeout: 30_000 },
  fullyParallel: true,
  workers: 4,
  retries: 0,
  reporter: [['list']],
  use: { baseURL: process.env.HUB_URL ?? 'http://localhost:4200', trace: 'retain-on-failure', actionTimeout: 10_000, navigationTimeout: 15_000, ...devices['Desktop Chrome'] },
  projects: [
    { name: 'sign-in', testMatch: 'people.setup.ts', timeout: 30_000 },
    { name: 'hub', testMatch: '*.spec.ts', testIgnore: 'last.spec.ts', dependencies: ['sign-in'] },
    { name: 'last', testMatch: 'last.spec.ts', dependencies: ['hub'] },
  ],
});
