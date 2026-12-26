/** Puts together everything the app consists of, in build/ (next to it when packaged) and dist/ (its own code). */
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const at = (...p) => join(here, ...p);
const fresh = (dir) => rmSync(at('build', dir), { recursive: true, force: true });
mkdirSync(at('build'), { recursive: true });
function linkSame(dir) {
  const seen = new Map();
  // The longest name is the most exact version: that one stays the file.
  for (const name of readdirSync(dir).filter((n) => /\.(dylib|so)/.test(n)).sort((a, b) => b.length - a.length || (a < b ? -1 : 1))) {
    const sha = createHash('sha256').update(readFileSync(join(dir, name))).digest('hex');
    const first = seen.get(sha);
    if (!first) seen.set(sha, name);
    else {
      rmSync(join(dir, name));
      symlinkSync(first, join(dir, name));
    }
  }
}

await build({ entryPoints: [at('src/main.ts'), at('src/preload.ts')], outdir: at('dist'), bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['electron'], logLevel: 'warning' });

for (const [from, to] of [['../api/dist', 'hub'], ['../web/dist', 'web']]) {
  if (!existsSync(at(from))) throw new Error(`${from} is missing: run this through nx, which builds it first.`);
  fresh(to);
  cpSync(at(from), at('build', to), { recursive: true, filter: (f) => !f.endsWith('.map') });
}
// The server's build expects its framework in node_modules, which an installed app doesn't have. Here everything goes into the file,
// except what Nest only looks for and does without.
const OPTIONAL = ['@nestjs/microservices', '@nestjs/websockets', 'class-validator', 'class-transformer', 'pg-native', 'bufferutil', 'utf-8-validate'];
const { metafile } = await build({ entryPoints: [at('../api/dist/main.js')], outfile: at('build/hub/main.js'), allowOverwrite: true, bundle: true, platform: 'node', target: 'node22', format: 'cjs', keepNames: true, metafile: true, external: OPTIONAL.flatMap((n) => [n, `${n}/*`]), logLevel: 'error' });
const outside = [...new Set(Object.values(metafile.outputs).flatMap((o) => o.imports.filter((i) => i.external).map((i) => i.path)))].filter((n) => !isBuiltin(n) && !OPTIONAL.some((o) => n === o || n.startsWith(`${o}/`)));
if (outside.length) throw new Error(`The hub would look for these outside the app: ${outside.join(', ')}`);
// Plain CommonJS, whatever package it is put in.
writeFileSync(at('build/hub/package.json'), '{"type":"commonjs"}\n');

const pkg = createRequire(at('package.json')).resolve.paths('x').map((p) => join(p, '@embedded-postgres', `${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`)).find(existsSync);
if (!pkg) throw new Error(`There is no Postgres for ${process.platform} on ${process.arch}. Run pnpm install.`);
const { version } = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));
const mark = at('build/postgres/.version');
if (!existsSync(mark) || readFileSync(mark, 'utf8') !== version) {
  fresh('postgres');
  cpSync(join(pkg, 'native'), at('build/postgres'), { recursive: true, dereference: true });
  // npm can't hold links, so every library is in there under each of its names. One of each is enough.
  if (process.platform !== 'win32') linkSame(at('build/postgres/lib'));
  writeFileSync(mark, version);
}

const lock = at('adapters/package-lock.json');
const done = at('adapters/node_modules/.package-lock.json');
if (!existsSync(done) || statSync(done).mtimeMs < statSync(lock).mtimeMs) execFileSync('npm', ['ci', '--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: at('adapters'), stdio: 'inherit', shell: process.platform === 'win32' });
