import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';

const exe = process.platform === 'win32' ? '.exe' : '';
const run = (bin: string, args: string[]) => new Promise<void>((done, fail) => execFile(bin, args, { timeout: 60_000, windowsHide: true }, (e, _out, err) => (e ? fail(new Error(`${bin}: ${err || e.message}`)) : done())));

export const freePort = () =>
  new Promise<number>((done, fail) => {
    const s = createServer();
    s.once('error', fail).listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => done(port));
    });
  });

/** The app's own Postgres: only on the loopback address, with a password, its files next to the app's other data. */
export class Postgres {
  private child?: ChildProcess;
  private stopping = false;
  constructor(
    private readonly binaries: string,
    private readonly data: string,
    private readonly password: string,
    private readonly onLog: (line: string) => void,
    private readonly onDied: () => void,
  ) {}

  private bin(name: string) {
    return join(this.binaries, 'bin', name + exe);
  }

  async start(): Promise<string> {
    if (!existsSync(join(this.data, 'PG_VERSION'))) await this.create();
    // The app was killed, and left its database running.
    if (existsSync(join(this.data, 'postmaster.pid'))) await run(this.bin('pg_ctl'), ['stop', '-D', this.data, '-m', 'fast', '-w', '-t', '20']).catch(() => undefined);
    const port = await freePort();
    this.child = spawn(this.bin('postgres'), ['-D', this.data, '-c', 'listen_addresses=127.0.0.1', '-c', `port=${port}`, '-c', 'unix_socket_directories=', '-c', 'max_connections=40', '-c', 'shared_buffers=64MB'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    await new Promise<void>((done, fail) => {
      let said = '';
      const timer = setTimeout(() => fail(new Error(`The database didn’t start.\n${said}`)), 30_000);
      this.child?.once('error', fail);
      this.child?.once('exit', (code) => {
        clearTimeout(timer);
        fail(new Error(`The database stopped (${code}).\n${said.slice(-1500)}`));
        if (!this.stopping) this.onDied();
      });
      this.child?.stderr?.on('data', (d: Buffer) => {
        const text = d.toString();
        said = (said + text).slice(-4000);
        this.onLog(text);
        if (/ready to accept connections/.test(said)) {
          clearTimeout(timer);
          done();
        }
      });
    });
    return `postgres://hub_owner:${encodeURIComponent(this.password)}@127.0.0.1:${port}/postgres`;
  }

  private async create() {
    // A first start that was cut short leaves half a database.
    await rm(this.data, { recursive: true, force: true });
    await mkdir(this.data, { recursive: true, mode: 0o700 });
    const file = `${this.data}.pw`;
    await writeFile(file, this.password, { mode: 0o600 });
    try {
      await run(this.bin('initdb'), ['-D', this.data, '-U', 'hub_owner', `--pwfile=${file}`, '--auth=scram-sha-256', '--encoding=UTF8', '--locale=C', '--locale-provider=builtin', '--builtin-locale=C.UTF-8']);
    } catch (e) {
      await rm(this.data, { recursive: true, force: true });
      throw e;
    } finally {
      await rm(file, { force: true });
    }
  }

  async stop() {
    this.stopping = true;
    const { child } = this;
    if (!child || child.exitCode !== null) return;
    const gone = new Promise<void>((done) => child.once('exit', () => done()));
    if (process.platform === 'win32') await run(this.bin('pg_ctl'), ['stop', '-D', this.data, '-m', 'fast']).catch(() => child.kill());
    else child.kill('SIGINT');
    await Promise.race([gone, new Promise((r) => setTimeout(r, 8000))]);
  }

  static async version(data: string) {
    return (await readFile(join(data, 'PG_VERSION'), 'utf8')).trim();
  }
}
