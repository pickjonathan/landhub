# Architecture

```
 people ──► site ─────────┐                         ┌─► Keycloak (Northwind)
 MCP clients ─► /mcp ─────┤                         │
 Slack, GitHub ─► /hooks ─┴─► hub (NestJS) ─► Dex ──┼─► Keycloak (Fabrikam)
                               │   ▲                └─► …
                     Postgres ◄┘   │ tools, port 4301
                               │   │
                               └─► kagent ─► one agent per version, over A2A
```

Only the hub faces the internet. kagent's agents get their model from LiteLLM, which knows whether that is Ollama or a provider
(`deploy/dev/litellm.yaml`).

## Who is calling

**People.** Their e-mail domain picks the company, and with it one Dex connector. The hub checks that the identity Dex returns
really came from that connector. Dex only brokers; each company keeps its own Keycloak realm (or any OpenID provider).

**MCP clients.** Dex can't register clients or bind tokens to a resource, so the hub is the OAuth 2.1 server for them
(`oidc-provider`): PKCE, client ID metadata documents, dynamic registration, resource indicators. The person signs in through Dex
and then chooses which agents the client may run. Access tokens last 15 minutes, but the grant is looked up on each request, so
disconnecting a client works at once.

**Agents.** Each run gets a signed token that names the run, the person and the agent. kagent passes it to the hub's tool
server, which looks the run up: when a run ends, its token is worthless. Agents never see a Slack or GitHub token.

**Webhooks.** Checked by signature and time, and each event counts once. An event acts with what its owner allowed in advance.

## A run

`queued → working → completed | failed | refused | cancelled`, with stops at `input_required` and `auth_required`.

Runs wait in a Postgres queue. A worker takes one with a 60-second lease and streams the task from kagent. If the hub
dies, another worker takes over when the lease ends and reads the task back from kagent. Pending questions live in the database,
so they survive restarts, and wait up to 7 days.

Tools that change something are marked `requireApproval` in kagent, which pauses the agent. The hub then decides: refuse, ask the
person, or go on because they agreed in advance. The approval is stored with a hash of the exact arguments and used up by the one
call that matches. The tool server checks this itself, so an agent that skips the pause still gets nowhere.

A webhook run may ask other agents for help. Each helper is a run of its own: only agents switched on for that webhook, none that is
already in the chain, 4 levels deep and 10 helpers at most.

Limits: minutes of work and cents per run, cents per day for a webhook, 20 open runs per person.

## Creating agents

A draft can come from the site or from a client, but only the confirmation page publishes it. Publishing creates a new version, and kagent gets
a new agent for it; running work stays on the old one. Agents for other companies wait for a reviewer who isn't the
author.

## The desktop app

```
 app (Electron) ─ starts ─► Postgres (loopback, own password)
   │                └─────► hub, HUB_MODE=desktop, 127.0.0.1:4388 ─► ACP adapter ─► Claude Code or Codex
   │ window: the same site        ▲                                   (one process per turn)
   └──────────────────────────────┘◄──────── the hub's tools over MCP ───────┘
```

It is the same hub with three parts swapped (`apps/api/src/local`, `apps/api/src/auth/desktop.controller.ts`):

**Signing in.** There is no company. The app proves itself to its hub with a secret that is new at each start, and gets the
session for its window. Any other browser, such as the one an MCP client opens, has to be let in: it shows a number, and the person
confirms it in the app. The hub listens on loopback only and refuses requests that name another host.

**Running agents.** A run is an ACP session of the chosen tool. The adapter is part of the app; the tool, its version and its sign-in are
the person's. The hub gives the session its own tools over MCP and takes the rest away: Claude Code starts without built-in tools and
without the person's settings; Codex in its read-only sandbox, without shell, browser or the person's MCP servers. Agents with
file tools get those of the tool back, in one folder. A custom ACP command can't be held back like this, and Settings says so.

**Asking.** Nothing sits between the agent and a tool call here, so the tool server asks. A call stays open for 45 seconds. After that the
agent's turn ends, and the answer starts the next one in the same session. An approved call is made by the hub itself, exactly as it was
approved. If the app is closed during a turn, the session goes on when it is opened again.

The keys are encrypted with one from the system's keychain. The database, the log and the empty folders agents work in are in the app's data folder.

## Data

Postgres, with row-level security: a query sees one company's rows, or none. The hub works as `hub_app`, which can't change the
schema or edit the logs. `audit` is a hash chain per company, checked at start and daily. The tables are in
`apps/api/src/core/migrations.ts`.

## Where it differs from the design

| Design | Here | Why |
| --- | --- | --- |
| Agent tokens last 5 minutes | They last as long as the run, and die with it | kagent keeps the token it got at the start of a turn |
| Long runs as MCP tasks | `run_agent` answers with a run id, `get_run` follows it | Tasks are still experimental in MCP |
| A workflow engine for long runs | A queue in Postgres | One system less to operate; the recovery was tested |
| Slack and GitHub connect through OAuth | People paste a token | An OAuth app has to be registered with each service first |
| Web search | Read public web pages | Search needs a paid provider |
| Runs visible to the company | Only those a webhook started | What people type in the console or a client stays private |

The site's sections on layers, guard rails and the build order describe the design; they aren't live views.

Tried by hand with real models: qwen3.8 in Ollama through LiteLLM, on kagent and from the desktop app; Claude Code 2.1 and Codex 0.180.

Not tested: the real Slack and GitHub; the desktop app on Windows, Linux and Intel Macs; agents run by partners over A2A; the metrics tool; more than one hub process at a time.
