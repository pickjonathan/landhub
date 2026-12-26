import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, safeStorage, session, shell, utilityProcess, type UtilityProcess } from 'electron';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, userInfo } from 'node:os';
import { delimiter, join } from 'node:path';
import { freePort, Postgres } from './postgres';

const FIRST_PORT = 4388;
const RESOURCES = app.isPackaged ? process.resourcesPath : join(__dirname, '..', 'build');
const ADAPTERS = join(app.isPackaged ? RESOURCES : join(__dirname, '..'), 'adapters', 'node_modules');

// A development build has its own data and its own key in the keychain, or the installed app would be asked about them.
if (!app.isPackaged) app.setName('Agent hub dev');
if (process.env.AGENT_HUB_DATA) app.setPath('userData', process.env.AGENT_HUB_DATA);
const DATA = app.getPath('userData');
const LOGS = join(DATA, 'logs');

interface Keys {
  master: string;
  owner: string;
  app: string;
}

let postgres: Postgres | undefined;
let hub: UtilityProcess | undefined;
let window: BrowserWindow | undefined;
let origin = '';
let quitting = false;
let write: (text: string | Buffer) => void = () => undefined;
/** What the app proves itself with to its hub. New at every start, and never written down. */
const secret = randomBytes(32).toString('base64url');

// ---- the pieces

function log(): typeof write {
  mkdirSync(LOGS, { recursive: true });
  const file = join(LOGS, 'hub.log');
  if (existsSync(file) && statSync(file).size > 5_000_000) renameSync(file, `${file}.1`);
  const out = createWriteStream(file, { flags: 'a', mode: 0o600 });
  return (text: string | Buffer) => void out.write(text);
}

/** The hub's keys, encrypted with one from the system's keychain where there is one. */
async function keys(): Promise<Keys> {
  const file = join(DATA, 'keys');
  if (existsSync(file)) {
    const raw = readFileSync(file);
    return JSON.parse(raw[0] === 0x7b ? raw.toString() : (await safeStorage.decryptStringAsync(raw)).result) as Keys;
  }
  if (existsSync(join(DATA, 'db'))) throw new Error(`The hub’s keys are missing (${file}), so its database can’t be opened.`);
  const fresh: Keys = { master: randomBytes(32).toString('base64'), owner: randomBytes(24).toString('hex'), app: randomBytes(24).toString('hex') };
  const text = JSON.stringify(fresh);
  writeFileSync(file, (await safeStorage.isAsyncEncryptionAvailable()) ? await safeStorage.encryptStringAsync(text) : text, { mode: 0o600 });
  return fresh;
}

const isFree = (port: number) =>
  new Promise<boolean>((done) => {
    const s = createServer();
    s.once('error', () => done(false)).listen(port, '127.0.0.1', () => s.close(() => done(true)));
  });

/** One address for good, because MCP clients and webhooks keep it. */
async function hubPort(): Promise<number> {
  const file = join(DATA, 'port');
  if (existsSync(file)) {
    const port = Number(readFileSync(file, 'utf8'));
    if (await isFree(port)) return port;
    throw new Error(`Another program is using the hub’s address, port ${port} on this computer. Quit it, then open Agent hub again.`);
  }
  for (let port = FIRST_PORT; port < FIRST_PORT + 50; port++)
    if (await isFree(port)) {
      writeFileSync(file, String(port));
      return port;
    }
  throw new Error('No free port was found for the hub.');
}

/** The PATH of the person's terminal, where their coding tools are. An app opened from the Dock only gets the system's. */
async function shellPath(): Promise<string> {
  const now = process.env.PATH ?? '';
  if (process.platform === 'win32') return now;
  const mark = '__landhub__';
  const found = await new Promise<string>((done) => {
    const child = execFile(process.env.SHELL || userInfo().shell || '/bin/sh', ['-ilc', `printf '%s' "${mark}$PATH${mark}"`], { timeout: 8000 }, (_e, out) => done(out.split(mark)[1] ?? ''));
    child.stdin?.end();
  });
  const usual = ['/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local/bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  return [...new Set([...found.split(delimiter), ...now.split(delimiter), ...usual].filter(Boolean))].join(delimiter);
}

async function firstName(): Promise<string> {
  const full = process.platform === 'darwin' ? await new Promise<string>((done) => execFile('id', ['-F'], (e, out) => done(e ? '' : out.trim()))) : '';
  return (full.split(/\s+/)[0] || userInfo().username).slice(0, 60);
}

// ---- starting

async function start() {
  write = log();
  mkdirSync(DATA, { recursive: true, mode: 0o700 });
  const k = await keys();
  const port = await hubPort();
  origin = `http://127.0.0.1:${port}`;
  postgres = new Postgres(join(RESOURCES, 'postgres'), join(DATA, 'db'), k.owner, write, () => fail(new Error('The hub’s database stopped.')));
  const [database, path, user, toolsPort] = await Promise.all([postgres.start(), shellPath(), firstName(), freePort()]);

  // A development build can be pointed at the test stand-ins for Slack and GitHub.
  const dev = app.isPackaged ? {} : Object.fromEntries(['SLACK_API_URL', 'GITHUB_API_URL'].flatMap((n) => (process.env[n] ? [[n, process.env[n] as string]] : [])));
  const known = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && !/^(HUB_|DATABASE_|DEX_|KAGENT_|ELECTRON_|NODE_OPTIONS)/.test(e[0])));
  hub = utilityProcess.fork(join(RESOURCES, 'hub', 'main.js'), [], {
    serviceName: 'Agent hub server',
    stdio: 'pipe',
    env: {
      ...known,
      ...dev,
      NODE_ENV: 'production',
      NO_COLOR: '1',
      HUB_MODE: 'desktop',
      PUBLIC_URL: origin,
      PORT: String(port),
      TOOLS_PORT: String(toolsPort),
      DATABASE_URL: database,
      DATABASE_APP_PASSWORD: k.app,
      HUB_MASTER_KEY: k.master,
      WEB_DIST: join(RESOURCES, 'web'),
      DESKTOP_SECRET: secret,
      DESKTOP_USER: user,
      DESKTOP_WORK_DIR: join(DATA, 'work'),
      ACP_ADAPTERS: ADAPTERS,
      ACP_NODE: process.execPath,
      ACP_PATH: path,
    },
  });
  hub.stdout?.on('data', write);
  hub.stderr?.on('data', write);
  let died = false;
  hub.once('exit', (code) => {
    died = true;
    if (!quitting) fail(new Error(`The hub stopped (${code}). Its log is in ${LOGS}.`));
  });
  for (const until = Date.now() + 40_000; !died; await new Promise((r) => setTimeout(r, 150))) {
    if (await fetch(`${origin}/auth/mode`).then((r) => r.ok, () => false)) break;
    if (Date.now() > until) throw new Error(`The hub didn’t start. Its log is in ${LOGS}.`);
  }
  if (died) return;
  await signIn();
  void follow();
  open('/');
}

const ask = <T>(path: string, body: unknown = {}) =>
  fetch(origin + path, { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => {
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    return (await r.json()) as T;
  });

async function signIn() {
  const s = await ask<{ name: string; token: string; seconds: number }>('/auth/desktop/session');
  await session.defaultSession.cookies.set({ url: origin, name: s.name, value: s.token, httpOnly: true, sameSite: 'lax', expirationDate: Date.now() / 1000 + s.seconds });
}

function fail(e: unknown) {
  if (quitting) return;
  write(`${new Date().toISOString()} ${e instanceof Error ? e.stack : String(e)}\n`);
  dialog.showErrorBox('Agent hub can’t go on', e instanceof Error ? e.message : String(e));
  app.quit();
}

// ---- the window

function open(path: string) {
  if (window) {
    if (path !== '/') void window.loadURL(origin + path);
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    return;
  }
  window = new BrowserWindow({ width: 1280, height: 860, minWidth: 380, minHeight: 500, title: 'Agent hub', backgroundColor: '#fffaf2', webPreferences: { preload: join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  window.on('closed', () => (window = undefined));
  void window.loadURL(origin + path);
}

app.on('web-contents-created', (_e, contents) => {
  const ours = (url: string) => URL.canParse(url) && new URL(url).origin === origin;
  const outside = (url: string) => {
    if (URL.canParse(url) && ['https:', 'http:'].includes(new URL(url).protocol)) void shell.openExternal(url);
  };
  contents.setWindowOpenHandler(({ url }) => {
    if (ours(url)) void contents.loadURL(url);
    else outside(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (e, url) => {
    if (ours(url)) return;
    e.preventDefault();
    outside(url);
  });
  contents.on('will-attach-webview', (e) => e.preventDefault());
});

ipcMain.handle('pick-folder', async (e) => {
  if (!window || new URL(e.senderFrame?.url ?? 'about:blank').origin !== origin) return undefined;
  const r = await dialog.showOpenDialog(window, { title: 'Choose the agent’s folder', properties: ['openDirectory', 'createDirectory'] });
  return r.filePaths[0];
});

// ---- what the hub needs the person for

/** Browsers that want in, and runs that wait for an answer, as long as the app is open. */
async function follow() {
  let seen: string[] = [];
  let first = true;
  while (!quitting) {
    try {
      const n = await ask<{ ask?: { id: string; code: string }; waiting: { id: string; run: string; what: string; agent: string }[] }>('/auth/desktop/news', { seen });
      const fresh = n.waiting.filter((w) => !seen.includes(w.id));
      seen = n.waiting.map((w) => w.id).slice(-500);
      app.setBadgeCount(n.waiting.length);
      if (!first && !window?.isFocused())
        for (const w of fresh.slice(0, 3)) {
          const note = new Notification({ title: 'An agent needs you', body: w.what });
          note.on('click', () => open(`/activity/${encodeURIComponent(w.run)}`));
          note.show();
        }
      first = false;
      if (n.ask) await letIn(n.ask);
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

async function letIn(a: { id: string; code: string }) {
  app.focus({ steal: true });
  const { response } = await dialog.showMessageBox({
    type: 'question',
    message: 'Let a browser use your hub?',
    detail: `A browser on this computer asks to sign in as you. It shows the number ${a.code}.\n\nOnly say yes if you just did this yourself, for example by connecting an MCP client, and the number matches.`,
    buttons: ['Don’t allow', 'Allow'],
    defaultId: 0,
    cancelId: 0,
  });
  await ask(`/auth/desktop/ask/${encodeURIComponent(a.id)}`, { allow: response === 1 }).catch(() => undefined);
}

// ---- the app's life

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    // Opened again while it was still closing.
    if (quitting) app.relaunch();
    else if (origin) open('/');
  });
  app.on('activate', () => origin && hub && open('/'));
  // On a Mac the hub goes on without a window, for webhooks and MCP clients. Elsewhere closing it is quitting.
  app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit());
  app.on('before-quit', (e) => {
    if (quitting) return;
    quitting = true;
    e.preventDefault();
    void stop().finally(() => app.quit());
  });
  for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => app.quit());
  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_w, permission, answer) => answer(permission === 'clipboard-sanitized-write'));
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : [{ role: 'fileMenu' as const }]),
        { role: 'editMenu' },
        { label: 'Go', submenu: [{ label: 'Agents', click: () => open('/#team') }, { label: 'Activity', click: () => open('/activity') }, { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => open('/settings') }, { type: 'separator' }, { label: 'Show the hub’s log', click: () => shell.showItemInFolder(join(LOGS, 'hub.log')) }] },
        { role: 'viewMenu' },
        { role: 'windowMenu' },
      ]),
    );
    start().catch(fail);
  });
}

async function stop() {
  const child = hub;
  if (child?.pid) {
    const gone = new Promise<void>((done) => child.once('exit', () => done()));
    child.kill();
    await Promise.race([gone, new Promise((r) => setTimeout(r, 8000))]);
  }
  await postgres?.stop();
}
