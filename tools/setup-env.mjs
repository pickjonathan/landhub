#!/usr/bin/env node
/** Writes a development .env with fresh random keys. In one that exists, only settings that are missing are added. */
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const LITELLM = `LITELLM_MASTER_KEY=sk-${randomBytes(24).toString('hex')}\n`;

if (existsSync('.env')) {
  const now = readFileSync('.env', 'utf8');
  if (/^LITELLM_MASTER_KEY=./m.test(now)) console.log('.env exists, left as it is.');
  else {
    appendFileSync('.env', `${now.endsWith('\n') ? '' : '\n'}${LITELLM}`);
    console.log('Added LITELLM_MASTER_KEY to .env');
  }
  process.exit(0);
}
writeFileSync(
  '.env',
  `# Development settings, made by tools/setup-env.mjs. Every setting is described in .env.example.
PUBLIC_URL=http://localhost:4200
DATABASE_URL=postgres://hub_owner:dev-only-owner@127.0.0.1:45432/hub
DATABASE_APP_PASSWORD=${randomBytes(24).toString('hex')}
HUB_MASTER_KEY=${randomBytes(32).toString('base64')}
DEX_ISSUER=http://localhost:45556/dex
DEX_CLIENT_ID=landhub
DEX_CLIENT_SECRET=dev-only-landhub
HUB_ORGS_FILE=deploy/dev/orgs.json
HUB_REVIEWERS=theo@northwind.example
SLACK_API_URL=http://127.0.0.1:4310/slack/api
GITHUB_API_URL=http://127.0.0.1:4310/github
${LITELLM}`,
  { mode: 0o600 },
);
console.log('Wrote .env');
