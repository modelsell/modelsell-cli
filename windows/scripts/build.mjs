// Build both Windows executables from this checkout. No global CLI or Wails CLI required.
import './ui.mjs';
import { build } from 'esbuild';
import { zipSync } from 'fflate';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { VERSION } from '../../src/version.js';

const pkg = JSON.parse(await readFile('../package.json'));
if (VERSION !== pkg.version || !/^\d+\.\d+\.\d+$/.test(VERSION)) throw new Error('CLI version mismatch');
const windows = { ...process.env, GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' };
const dir = 'dist/ModelSell';
const helper = dir + '/helpers/modelsell.exe';
const app = dir + '/ModelSell.exe';
const run = (cmd, args, env = process.env) => execFileSync(cmd, args, { stdio: 'inherit', env });
await rm(dir, { recursive: true, force: true });
await mkdir(dir + '/helpers', { recursive: true });
await mkdir(dir + '/licenses', { recursive: true });
await build({
  entryPoints: ['../bin/modelsell.js'],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: '.build/modelsell.cjs',
});
run(process.execPath, [
  '../node_modules/@yao-pkg/pkg/lib-es5/bin.js',
  '.build/modelsell.cjs',
  '--targets',
  'node20-win-x64',
  '--output',
  helper,
]);
run('go', ['run', './scripts/resources', VERSION]);
const tags = 'desktop,production';
run(
  'go',
  ['build', '-tags', tags, '-trimpath', '-buildvcs=false', '-ldflags', '-H windowsgui -s -w', '-o', app, '.'],
  windows
);
for (const file of [app, helper]) {
  const data = await readFile(file);
  const pe = data.readUInt32LE(60);
  if (
    data.readUInt16LE(0) !== 0x5a4d ||
    data.readUInt32LE(pe) !== 0x4550 ||
    data.readUInt16LE(pe + 4) !== 0x8664 ||
    (file === app && data.readUInt16LE(pe + 24 + 68) !== 2)
  )
    throw new Error('Invalid Windows x64 executable: ' + file);
}
const goroot = execFileSync('go', ['env', 'GOROOT'], { encoding: 'utf8' }).trim();
const licenses = {
  ModelSell: '../LICENSE',
  TOML: '../node_modules/@iarna/toml/LICENSE',
  ws: '../node_modules/ws/LICENSE',
  Preact: 'node_modules/preact/LICENSE',
  Lucide: 'node_modules/lucide-preact/LICENSE',
  LobeHub: '.build/ui/marks/LobeHub-MIT.txt',
  Icons: '.build/ui/marks/Sources.md',
  Go: path.join(goroot, existsSync(path.join(goroot, 'LICENSE')) ? 'LICENSE' : '../LICENSE'),
};
const modules = execFileSync(
  'go',
  ['list', '-deps', '-tags', tags, '-f', '{{with .Module}}{{.Path}}|{{.Dir}}{{end}}', '.'],
  { env: windows, encoding: 'utf8' }
);
for (const line of new Set(modules.split(/\r?\n/))) {
  const [name, root] = line.split('|');
  if (!root || name === 'modelsell.local/windows') continue;
  const files = await readdir(root);
  const license = files.find((f) => /^licen[cs]e(\.txt|\.md)?$/i.test(f));
  if (!license) throw new Error('Missing license: ' + name);
  licenses[name.replaceAll('/', '-')] = path.join(root, license);
}
for (const [name, source] of Object.entries(licenses)) await cp(source, dir + '/licenses/' + name + '.txt');
await cp('scripts/README.txt', dir + '/README.txt');
const entries = {};
async function collect(folder) {
  for (const f of await readdir('dist/' + folder, { withFileTypes: true })) {
    const rel = folder + '/' + f.name;
    if (f.isDirectory()) await collect(rel);
    else if (f.isFile()) entries[rel] = new Uint8Array(await readFile('dist/' + rel));
    else throw new Error('Unexpected build artifact');
  }
}
await collect('ModelSell');
const archive = 'ModelSell-Windows-' + VERSION + '-x64.zip';
const bytes = zipSync(entries, { level: 6 });
await writeFile('dist/' + archive, bytes);
await writeFile(
  'dist/' + archive + '.sha256',
  createHash('sha256').update(bytes).digest('hex') + '  ' + archive + '\n'
);
console.log('Built ' + archive + ' with ' + Object.keys(entries).length + ' files.');
