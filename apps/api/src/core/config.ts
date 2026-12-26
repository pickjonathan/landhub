import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

const flag = z.enum(['true', 'false']).transform((v) => v === 'true');
const Env = z.object({
  NODE_ENV: z.string().default('development'),
  /**
   * `server`: for companies, with sign-in through Dex and agents on kagent. `desktop`: inside the desktop app, for the one
   * person at this computer, with agents on the coding tools installed here.
   */
  HUB_MODE: z.enum(['server', 'desktop']).default('server'),
  /** The hub's address, as browsers and MCP clients see it. */
  PUBLIC_URL: z.url().default('http://localhost:4200'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().default(4300),
  /** The private tool server, for agents only. Never publish this port. */
  TOOLS_HOST: z.string().default('127.0.0.1'),
  TOOLS_PORT: z.coerce.number().default(4301),
  DATABASE_URL: z.string().default('postgres://hub_owner:dev-only-owner@127.0.0.1:45432/hub'),
  /** The role the hub works as after migrating: not the tables' owner, so row-level security applies to it. */
  DATABASE_APP_PASSWORD: z.string().min(12),
  /** 32 random bytes, base64: encrypts people's tokens, webhook secrets and signing keys. */
  HUB_MASTER_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes in base64'),
  DEX_ISSUER: z.url().default('http://localhost:45556/dex'),
  DEX_CLIENT_ID: z.string().default('landhub'),
  DEX_CLIENT_SECRET: z.string().default(''),
  HUB_ORGS_FILE: z.string().default('deploy/dev/orgs.json'),
  /** People who may let an agent be used by outside organisations: e-mail addresses, comma separated. */
  HUB_REVIEWERS: z.string().default('').transform((v) => new Set(v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))),
  KAGENT_URL: z.url().default('http://127.0.0.1:48083'),
  KAGENT_KUBECONFIG: z.string().default('.local/hub.kubeconfig'),
  KAGENT_HARNESS: z.string().default('landhub'),
  /** How many runs work at the same time (helpers come on top, so a run never waits for its own helper's slot). */
  RUN_CONCURRENCY: z.coerce.number().int().min(1).default(4),
  /** The model's price in US dollars per million tokens, for spending limits. */
  MODEL_PRICE_INPUT: z.coerce.number().min(0).default(0),
  MODEL_PRICE_OUTPUT: z.coerce.number().min(0).default(0),
  SLACK_API_URL: z.url().default('https://slack.com/api'),
  GITHUB_API_URL: z.url().default('https://api.github.com'),
  /** A Prometheus server for "Read metrics", and the one organisation it belongs to. */
  METRICS_URL: z.string().default(''),
  METRICS_ORG: z.string().default(''),
  /** The built site, served by the API in production. */
  WEB_DIST: z.string().default(''),
  /** Proxies in front of the hub whose X-Forwarded-For is believed. */
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  ALLOW_HTTP: flag.default(false),
  /** How long an agent on this computer keeps its turn open for an answer, before the answer starts a new one. */
  APPROVAL_HOLD_SECONDS: z.coerce.number().min(0).max(240).default(45),
  // ---- only in the desktop app, which sets all of these itself
  /** What the app proves itself with to its own hub. */
  DESKTOP_SECRET: z.string().default(''),
  DESKTOP_USER: z.string().default('You'),
  /** Where agents without a folder of their own work, each run in an empty one. */
  DESKTOP_WORK_DIR: z.string().default(''),
  /** node_modules with the ACP adapters. */
  ACP_ADAPTERS: z.string().default('apps/desktop/adapters/node_modules'),
  /** The PATH of the person's own shell: an app started from the Dock doesn't get it. */
  ACP_PATH: z.string().default(''),
});

export const OrgFile = z.array(
  z.object({
    id: z.string().regex(/^[a-z0-9-]{2,40}$/).refine((v) => v !== 'hub', '“hub” is reserved'),
    name: z.string().min(1),
    domains: z.array(z.string().toLowerCase()).min(1),
    connector: z.string().min(1),
    idpLogoutUrl: z.url().optional(),
  }),
);

export type Config = ReturnType<typeof loadConfig>;
export const CONFIG = Symbol('config');

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = Env.safeParse(env);
  if (!parsed.success) throw new Error(`The hub's settings are not usable:\n${z.prettifyError(parsed.error)}\nRun "pnpm setup:env" for a development .env.`);
  const c = parsed.data;
  const desktop = c.HUB_MODE === 'desktop';
  if (desktop && (c.DESKTOP_SECRET.length < 32 || !c.DESKTOP_WORK_DIR)) throw new Error('HUB_MODE=desktop is for the desktop app, which sets DESKTOP_SECRET and DESKTOP_WORK_DIR.');
  if (!desktop && !c.DEX_CLIENT_SECRET) throw new Error('DEX_CLIENT_SECRET is missing.');
  const publicUrl = new URL(c.PUBLIC_URL);
  const loopback = ['localhost', '127.0.0.1'].includes(publicUrl.hostname);
  if (publicUrl.protocol !== 'https:' && !loopback && !c.ALLOW_HTTP) throw new Error('PUBLIC_URL must be https:// outside this machine.');
  const origin = publicUrl.origin;
  if (desktop && !loopback) throw new Error('The desktop app’s hub is only for this computer: PUBLIC_URL must be a loopback address.');
  return {
    ...c,
    desktop,
    origin,
    secure: publicUrl.protocol === 'https:',
    /** The MCP endpoint, and the only audience its tokens are good for. */
    mcpResource: `${origin}/mcp`,
    /** The audience of a run's token at the private tool server. */
    toolsAudience: `${origin}/#agent-tools`,
    orgs: desktop ? [] : OrgFile.parse(JSON.parse(readFileSync(resolve(c.HUB_ORGS_FILE), 'utf8'))),
  };
}
