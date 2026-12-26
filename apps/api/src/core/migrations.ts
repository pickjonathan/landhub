/**
 * The schema, in order. Append; never edit one that shipped. Each runs once, in a transaction, as the tables' owner.
 * The hub itself works as `hub_app`, which owns nothing: row-level security holds for it, and the logs are append-only.
 */
export const MIGRATIONS: { name: string; sql: string }[] = [
  {
    name: '001-start',
    sql: /* sql */ `
create table orgs (
  id text primary key, name text not null,
  domains text[] not null default '{}', connector text unique, idp_logout_url text
);
create table users (
  id text primary key,
  org_id text not null references orgs,
  idp_subject text not null,
  email text not null, name text not null,
  builder boolean not null default false,
  buddy int not null default 0,
  created_at timestamptz not null default now(),
  last_login_at timestamptz,
  unique (org_id, idp_subject)
);
create table login_attempts (
  state_hash text primary key, nonce text not null, verifier text not null,
  org_id text not null references orgs, return_to text not null, browser_hash text not null,
  expires_at timestamptz not null
);
create table web_sessions (
  token_hash text primary key, user_id text not null references users on delete cascade,
  first_visit boolean not null default false,
  created_at timestamptz not null default now(), expires_at timestamptz not null
);
-- what the MCP sign-in server (oidc-provider) keeps: clients, codes, grants, refresh tokens
create table oidc_store (
  kind text not null, id text not null, payload jsonb not null,
  grant_id text, uid text, account_id text, expires_at timestamptz,
  primary key (kind, id)
);
create index on oidc_store (grant_id);
create index on oidc_store (kind, uid);
create index on oidc_store (account_id);
create table hub_keys (id text primary key, sealed text not null, created_at timestamptz not null default now());

create table agents (
  id text not null, version int not null,
  org_id text not null references orgs,
  created_by text references users,            -- null: the hub's own
  draft jsonb not null, manifest_sha256 text not null,
  example text,
  runtime text not null check (runtime in ('hosted','partner')),
  visibility text not null check (visibility in ('me','org','public')),
  status text not null check (status in ('review','live','paused','replaced','deleted')),
  via text not null check (via in ('site','mcp','hub')),
  confirmed_at timestamptz not null,           -- set only by the confirmation page
  confirmed_by text references users,
  ready boolean not null default false,
  primary key (id, version)
);
create unique index agents_current on agents (id) where status in ('review','live','paused');
create table drafts (
  id text primary key, org_id text not null references orgs,
  user_id text not null references users on delete cascade,
  agent_id text, draft jsonb not null, via text not null check (via in ('site','mcp')),
  published_version int, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);

create table endpoints (
  id text primary key,                         -- random, in the URL
  org_id text not null references orgs, user_id text not null references users,
  name text not null, provider text not null check (provider in ('slack','github','signed')),
  secret text not null,                        -- sealed
  lead text not null, allow text[] not null, alone text[] not null, never text[] not null,
  channels text[] not null, events text[] not null,
  daily_limit_cents int not null check (daily_limit_cents > 0),
  enabled boolean not null default true,
  created_at timestamptz not null default now(), expires_at timestamptz not null, last_event_at timestamptz
);
create table runs (
  id text primary key,
  org_id text not null references orgs, user_id text not null references users,
  client_id text not null, source text not null check (source in ('console','mcp','hook','test','handoff')),
  agent_id text not null, agent_version int not null,
  parent_run_id text references runs, root_run_id text not null,
  depth int not null check (depth between 0 and 4),
  endpoint_id text, trigger jsonb,
  title text not null, input text not null,
  state text not null, stopped boolean not null default false,
  idempotency_key text,
  cost_cents numeric not null default 0, max_cost_cents int not null, max_minutes int not null,
  worked_ms bigint not null default 0,         -- time spent working; waiting for a person doesn't count
  a2a_task_id text, a2a_context_id text, sent_at timestamptz,
  lease_until timestamptz, output text,
  late boolean not null default false,         -- a helper whose lead stopped waiting: its result is sent on afterwards
  cost_before numeric not null default 0,      -- spent in this run's earlier tasks
  created_at timestamptz not null default now(), ended_at timestamptz,
  foreign key (agent_id, agent_version) references agents (id, version),
  unique (org_id, user_id, client_id, idempotency_key)
);
create index on runs (state, created_at);
create index on runs (org_id, created_at desc);
create index on runs (root_run_id);
create index on runs (endpoint_id, created_at);
create table run_events (
  run_id text not null references runs, seq int not null,
  org_id text not null references orgs,
  body jsonb not null, at timestamptz not null default now(),
  primary key (run_id, seq)
);
create table approvals (
  id text primary key, org_id text not null references orgs,
  run_id text not null references runs, root_run_id text not null, user_id text not null references users,
  agent_id text not null, kind text not null check (kind in ('approval','question','connect')),
  tool text, args jsonb, args_sha256 text, provider text,
  what text not null, why text, preview text, remote_id text,
  state text not null default 'pending' check (state in ('pending','approved','declined','answered','used','closed')),
  decided_by text, answer text,                -- decided_by: a user, or 'standing' for permission given in advance
  delivered boolean not null default false,
  created_at timestamptz not null default now(), decided_at timestamptz
);
create index on approvals (run_id);
create index on approvals (root_run_id) where state = 'pending';
create table connections (
  org_id text not null references orgs, user_id text not null references users on delete cascade,
  provider text not null, token text not null, account text not null, -- token: sealed
  connected_at timestamptz not null default now(),
  primary key (user_id, provider)
);
create table audit (
  org_id text not null references orgs, seq bigint not null,
  at timestamptz not null, run_id text, actor text not null, on_behalf_of text,
  action text not null, decision text not null,
  prev_hash text not null, hash text not null,
  primary key (org_id, seq)
);
create index on audit (run_id);

-- Tenancy: every row with an organisation is visible only inside a transaction that names it. The background worker and
-- the webhook intake, which act before an organisation is known, say so with hub.system.
do $$ declare t text; begin
  foreach t in array array['runs','run_events','approvals','endpoints','connections','audit','drafts'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$create policy same_org on %I using (org_id = current_setting('hub.org_id', true) or current_setting('hub.system', true) = 'on')$p$, t);
  end loop;
end $$;

grant usage on schema public to hub_app;
grant select, insert, update, delete on all tables in schema public to hub_app;
revoke update, delete on audit, run_events from hub_app;
`,
  },
  {
    name: '002-local',
    sql: /* sql */ `
-- The desktop app: which coding tool each agent runs on. One row.
create table local_settings (only_one boolean primary key default true check (only_one), body jsonb not null);
grant select, insert, update on local_settings to hub_app;
`,
  },
];
