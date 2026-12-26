# Multi-agent hub

Connect from any MCP client, pick an agent and give it a job. It works on your behalf, asks before it changes anything, and
can be started by Slack, GitHub or any service that signs its webhooks while you are away.

| Folder | What |
| --- | --- |
| `apps/web` | The site: React, Vite |
| `apps/api` | The hub: NestJS. Site API, MCP endpoint, sign-in, webhooks, run worker, the agents' tools |
| `apps/desktop` | The same hub as an app for one person: Electron, with its own database. Agents run on Claude Code, Codex or another ACP agent on that computer |
| `apps/e2e` | Tests against the whole running system, and against the desktop app: Playwright and the MCP client SDK |
| `libs/shared` | What both sides agree on: agent drafts, tools, run states, API types |
| `deploy/dev`, `deploy/kind` | Postgres, Keycloak, Dex and LiteLLM in Docker; kagent in a kind cluster |
| `tools` | Environment setup, and stand-ins for the model, Slack and GitHub |

How it works, and where it differs from the design: [docs/architecture.md](docs/architecture.md).

## Run the app

It needs nothing but Claude Code or Codex, installed and signed in.

```sh
pnpm install
pnpm nx start @landhub/desktop      # try it
pnpm nx package @landhub/desktop    # installers in apps/desktop/release, for the system you are on
```

**Settings** in the app shows the tools it found, and lets you choose one for each agent, add another ACP agent by its command, or send
Claude Code and Codex to LiteLLM instead of their own service. Agents with file tools also need a folder there.

- The hub is at `http://127.0.0.1:4388` while the app is open, for MCP clients and webhooks. The app asks before it lets a browser in.
- Codex doesn't say what it costs, so an agent's spending limit doesn't stop it. Its time limit does.
- Codex with a file tool can read files outside the agent's folder, though not change them. Claude Code asks first.
- The installers aren't signed for others. macOS refuses a downloaded copy until it is allowed in System Settings, and asks for the
  keychain again after each new build. To hand the app out, set a Developer ID and notarization in `apps/desktop/electron-builder.yml`.
- Before handing it out, also read [Anthropic's rules](https://code.claude.com/docs/en/legal-and-compliance): products of others should use API keys, not people's
  Claude subscriptions. Each person can sign in to Claude Code with a Claude Console account for that.

## Run the hub for companies

You need Node 22, pnpm, Docker, kind and kubectl.

```sh
pnpm install
pnpm setup:env      # writes .env with random keys
pnpm services:up    # Postgres, Keycloak, Dex
pnpm kagent:up      # a kind cluster "landhub" with kagent (Helm is downloaded into .tools)
pnpm stubs          # in its own terminal: scripted model, fake Slack and GitHub
pnpm dev            # the API on 4300, the site on http://localhost:4200
```

Sign in with one of these. The password is `hub-dev-only`.

| E-mail | Company | |
| --- | --- | --- |
| `mira@northwind.example` | Northwind | may create agents |
| `theo@northwind.example` | Northwind | approves agents for other companies |
| `omar@fabrikam.example` | Fabrikam | may create agents |
| `lea@contoso.example` | Contoso | |

For the stand-ins, connect Slack with the token `xoxp-dev-mira` and GitHub with `ghp_dev_mira`.

A real Slack token needs `chat:write` and `channels:history` for the tools, and `channels:read` and `users:read` so that approvals and runs
show names instead of Slack's ids. For private channels, also `groups:history` and `groups:read`.

### Connect an MCP client

```sh
claude mcp add --transport http hub http://localhost:4200/mcp
```

The client opens the browser, you sign in and choose what it may do.

### Use a real model

By default agents answer from a script, so everything runs without a key. In `.env` set `MODEL_PROVIDER` (`Anthropic` or `OpenAI`),
`MODEL_NAME`, `MODEL_API_KEY` and the prices `MODEL_PRICE_INPUT` and `MODEL_PRICE_OUTPUT`, then run
`pnpm kagent:up` again and restart the API. **Spending limits count from those prices; at 0 they never trigger.**

**Ollama** is reached through LiteLLM, never directly:

```sh
ollama pull qwen3.8            # or another model that supports tools; name it in LITELLM_MODEL
pnpm setup:env                 # adds LITELLM_MASTER_KEY to an older .env
pnpm models:up                 # LiteLLM on http://localhost:44000
# in .env: MODEL_PROVIDER=LiteLLM
pnpm kagent:up
```

The desktop app can use the same LiteLLM: turn it on in its Settings, with the model `hub` and the key from `.env`.

For the real Slack and GitHub, set `SLACK_API_URL=https://slack.com/api` and `GITHUB_API_URL=https://api.github.com`.

## Check it

```sh
pnpm nx run-many -t build typecheck lint test
pnpm nx e2e @landhub/e2e           # needs everything above running, with the scripted model
pnpm nx e2e-desktop @landhub/e2e   # the desktop app with a scripted ACP agent; needs none of it
```

The first time, the tests need a browser: `pnpm --filter @landhub/e2e exec playwright install chromium-headless-shell`.

## Before production

- Serve over https with `PUBLIC_URL=https://…`; set `WEB_DIST` to `apps/web/dist` to let the API serve the site, and `TRUST_PROXY`
  to the number of proxies in front.
- Never publish port 4301 (`TOOLS_PORT`): only the agents need it.
- Replace everything in `deploy/dev`: it has fixed passwords, Keycloak in development mode and Dex on SQLite.
- List your companies in `HUB_ORGS_FILE`, with one Dex connector each. People in the group `agent-builders` of their company’s directory may create agents.
- Keep `HUB_MASTER_KEY` in a secret store. Without it, stored Slack and GitHub tokens can't be read.
