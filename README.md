# Multi-agent hub

Connect from any MCP client, pick an agent and give it a job. It works on your behalf, asks before it changes anything, and
can be started by Slack, GitHub or any service that signs its webhooks while you are away.

| Folder | What |
| --- | --- |
| `apps/web` | The site: React, Vite |
| `apps/api` | The hub: NestJS. Site API, MCP endpoint, sign-in, webhooks, run worker, the agents' tools |
| `apps/e2e` | Tests against the whole running system: Playwright and the MCP client SDK |
| `libs/shared` | What both sides agree on: agent drafts, tools, run states, API types |
| `deploy/dev`, `deploy/kind` | Postgres, Keycloak and Dex in Docker; kagent in a kind cluster |
| `tools` | Environment setup, and stand-ins for the model, Slack and GitHub |

How it works, and where it differs from the design: [docs/architecture.md](docs/architecture.md).

## Run it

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

### Connect an MCP client

```sh
claude mcp add --transport http hub http://localhost:4200/mcp
```

The client opens the browser, you sign in and choose what it may do.

### Use a real model

By default agents answer from a script, so everything runs without a key. In `.env` set `MODEL_PROVIDER` (`Anthropic`, `OpenAI`
or `Ollama`), `MODEL_NAME`, `MODEL_API_KEY` and the prices `MODEL_PRICE_INPUT` and `MODEL_PRICE_OUTPUT`, then run
`pnpm kagent:up` again and restart the API. **Spending limits count from those prices; at 0 they never trigger.**

For the real Slack and GitHub, set `SLACK_API_URL=https://slack.com/api` and `GITHUB_API_URL=https://api.github.com`.

## Check it

```sh
pnpm nx run-many -t build typecheck lint test
pnpm nx e2e @landhub/e2e       # needs everything above running, with the scripted model
```

The first time, the tests need a browser: `pnpm --filter @landhub/e2e exec playwright install chromium-headless-shell`.

## Before production

- Serve over https with `PUBLIC_URL=https://…`; set `WEB_DIST` to `apps/web/dist` to let the API serve the site, and `TRUST_PROXY`
  to the number of proxies in front.
- Never publish port 4301 (`TOOLS_PORT`): only the agents need it.
- Replace everything in `deploy/dev`: it has fixed passwords, Keycloak in development mode and Dex on SQLite.
- List your companies in `HUB_ORGS_FILE`, with one Dex connector each. People in the group `agent-builders` of their company’s directory may create agents.
- Keep `HUB_MASTER_KEY` in a secret store. Without it, stored Slack and GitHub tokens can't be read.
