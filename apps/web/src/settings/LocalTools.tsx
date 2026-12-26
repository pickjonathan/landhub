import {
  usesFolder,
  type AgentView,
  type LocalChange,
  type LocalView,
} from '@landhub/shared';
import { useState, type FormEvent } from 'react';
import { useAgents } from '../lib/agents';
import { api } from '../lib/api';
import { Err, Icon, Wait } from '../ui/bits';
import { useAction, useLoad } from '../ui/hooks';

declare global {
  interface Window {
    /** Only in the app's own window. */
    landhub?: { pickFolder: () => Promise<string | undefined> };
  }
}
type Change = (c: LocalChange) => Promise<unknown>;

/** The desktop app: which coding tool on this computer each agent runs on. */
export function LocalTools() {
  const { data, error: broken } = useLoad(api.local, 'local');
  const { agents, reload } = useAgents();
  const [changed, setChanged] = useState<LocalView>();
  const { busy, error, act } = useAction();
  const view = changed ?? data;
  const change: Change = (c) =>
    act(async () => {
      setChanged(await api.changeLocal(c));
      reload();
    });
  if (!view) return broken ? <Err>{broken}</Err> : <Wait />;
  return (
    <>
      <section className="settle" aria-labelledby="s-tools">
        <h2 id="s-tools">Where agents run</h2>
        <p className="lead">
          On the coding tools you installed and signed in to yourself. The hub
          starts one for each run and gives it only the abilities of that agent:
          your own settings, plugins and MCP servers for it stay out.
        </p>
        <Err>{error}</Err>
        {view.tools.map((t) => (
          <article className="link" key={t.id}>
            <span className="ico">
              <Icon name="code" />
            </span>
            <div>
              <h3>
                {t.name}{' '}
                <span className={t.state === 'ready' ? 'pill' : 'pill refused'}>
                  {t.state === 'ready'
                    ? 'Ready'
                    : t.state === 'old'
                      ? 'Needs an update'
                      : 'Not found'}
                </span>
              </h3>
              {t.version && <p>Version {t.version}</p>}
              {t.note && <p>{t.note}</p>}
            </div>
          </article>
        ))}
        <div className="act">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              act(async () => {
                setChanged(await api.localAgain());
                reload();
              })
            }
          >
            Look again
          </button>
        </div>
      </section>
      <section className="settle" aria-labelledby="s-agents">
        <h2 id="s-agents">Which agent uses which</h2>
        <div className="grid who-uses">
          <Pick
            id="l-all"
            label="Every agent, unless it has its own"
            view={view}
            value={view.use}
            disabled={busy}
            onPick={(use) => change({ use })}
          />
          {agents?.map((a) => (
            <OneAgent
              key={a.id}
              agent={a}
              view={view}
              busy={busy}
              change={change}
            />
          ))}
        </div>
      </section>
      <Gateway view={view} busy={busy} change={change} />
      <Own view={view} busy={busy} change={change} />
    </>
  );
}

function Pick({
  id,
  label,
  view,
  value,
  empty,
  disabled,
  onPick,
}: {
  id: string;
  label: string;
  view: LocalView;
  value: string;
  empty?: string;
  disabled: boolean;
  onPick: (id: string) => void;
}) {
  return (
    <label className="fld" htmlFor={id}>
      {label}
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => onPick(e.target.value)}
      >
        {empty && <option value="">{empty}</option>}
        {view.tools.map((t) => (
          <option
            key={t.id}
            value={t.id}
            disabled={t.state !== 'ready' && t.id !== value}
          >
            {t.name}
            {t.state === 'ready' ? '' : ' (not ready)'}
          </option>
        ))}
      </select>
    </label>
  );
}

function OneAgent({
  agent: a,
  view,
  busy,
  change,
}: {
  agent: AgentView;
  view: LocalView;
  busy: boolean;
  change: Change;
}) {
  const mine = view.agents[a.id];
  const [typed, setTyped] = useState<string>();
  const usual = view.tools.find((t) => t.id === view.use)?.name ?? 'the usual';
  const folder = (path: string) =>
    change({ agent: { id: a.id, folder: path } });
  return (
    <div className="one-agent">
      <Pick
        id={`l-${a.id}`}
        label={a.name}
        view={view}
        value={mine?.tool ?? ''}
        empty={`The same as the others (${usual})`}
        disabled={busy}
        onPick={(tool) => change({ agent: { id: a.id, tool } })}
      />
      {usesFolder(a.tools) &&
        (window.landhub ? (
          <div className="fld">
            Its folder
            <small>
              {mine?.folder ?? 'None yet. It can’t start without one.'}
            </small>
            <div className="act">
              <button
                type="button"
                disabled={busy}
                aria-label={`Choose the folder of ${a.name}`}
                onClick={async () => {
                  const path = await window.landhub?.pickFolder();
                  if (path) await folder(path);
                }}
              >
                {mine?.folder ? 'Choose another' : 'Choose a folder'}
              </button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void folder((typed ?? mine?.folder ?? '').trim());
            }}
          >
            <label className="fld" htmlFor={`f-${a.id}`}>
              Its folder
              <small>The full path. It can’t start without one.</small>
              <input
                id={`f-${a.id}`}
                spellCheck={false}
                value={typed ?? mine?.folder ?? ''}
                onChange={(e) => setTyped(e.target.value)}
              />
            </label>
            <div className="act">
              <button disabled={busy}>Save folder</button>
            </div>
          </form>
        ))}
    </div>
  );
}

function Gateway({
  view,
  busy,
  change,
}: {
  view: LocalView;
  busy: boolean;
  change: Change;
}) {
  const [g, setG] = useState({ ...view.gateway, key: '' });
  const save = (e: FormEvent) => {
    e.preventDefault();
    const { on, url, model, key } = g;
    void change({ gateway: { on, url, model, ...(key && { key }) } });
    setG({ ...g, key: '' });
  };
  return (
    <section className="settle" aria-labelledby="s-gate">
      <h2 id="s-gate">Another model, through LiteLLM</h2>
      <p className="lead">
        Claude Code and Codex normally use their own service. Turned on, both
        get their model from your LiteLLM server instead, for example one that
        runs in Ollama on this computer.
      </p>
      <form className="grid" onSubmit={save}>
        <label className="tick" htmlFor="g-on">
          <input
            id="g-on"
            type="checkbox"
            checked={g.on}
            onChange={(e) => setG({ ...g, on: e.target.checked })}
          />
          Use LiteLLM for every agent
        </label>
        <label className="fld" htmlFor="g-url">
          LiteLLM’s address
          <input
            id="g-url"
            inputMode="url"
            placeholder="http://localhost:44000"
            spellCheck={false}
            value={g.url}
            onChange={(e) => setG({ ...g, url: e.target.value })}
          />
        </label>
        <label className="fld" htmlFor="g-model">
          The model’s name there
          <input
            id="g-model"
            placeholder="hub"
            spellCheck={false}
            value={g.model}
            onChange={(e) => setG({ ...g, model: e.target.value })}
          />
        </label>
        <label className="fld" htmlFor="g-key">
          Key{view.gateway.hasKey ? ' (one is saved)' : ''}
          <input
            id="g-key"
            type="password"
            autoComplete="off"
            value={g.key}
            onChange={(e) => setG({ ...g, key: e.target.value })}
          />
        </label>
        <div className="act">
          <button className="go" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </section>
  );
}

function Own({
  view,
  busy,
  change,
}: {
  view: LocalView;
  busy: boolean;
  change: Change;
}) {
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const custom = view.custom.map(({ name, command }) => ({ name, command }));
  const add = (e: FormEvent) => {
    e.preventDefault();
    void change({ custom: [...custom, { name, command }] });
    setName('');
    setCommand('');
  };
  return (
    <section className="settle" aria-labelledby="s-own">
      <h2 id="s-own">Another tool that speaks ACP</h2>
      <p className="lead">
        Any program that is an Agent Client Protocol agent on its standard input
        and output can run your agents too.
      </p>
      <p className="caution">
        <b>The hub can’t hold these back.</b> It turns off the shell and file
        access of Claude Code and Codex when an agent wasn’t given them. Another
        tool keeps whatever it can do by itself, and may not ask you first.
      </p>
      {view.custom.map((c) => (
        <article className="link" key={c.id}>
          <span className="ico">
            <Icon name="plug" />
          </span>
          <div>
            <h3>{c.name}</h3>
            <p>
              <code>{c.command}</code>
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label={`Remove ${c.name}`}
            onClick={() =>
              change({ custom: custom.filter((x) => x.name !== c.name) })
            }
          >
            Remove
          </button>
        </article>
      ))}
      <form className="grid" onSubmit={add}>
        <label className="fld" htmlFor="o-name">
          Name
          <input
            id="o-name"
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="fld" htmlFor="o-cmd">
          Command that starts it
          <input
            id="o-cmd"
            spellCheck={false}
            value={command}
            onChange={(e) => setCommand(e.target.value)}
          />
        </label>
        <div className="act">
          <button disabled={busy || !name.trim() || !command.trim()}>
            Add it
          </button>
        </div>
      </form>
    </section>
  );
}
