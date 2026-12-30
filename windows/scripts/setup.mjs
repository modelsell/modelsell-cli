import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(version) || version.split('.').some((v) => Number(v) > 65535)) {
  throw new Error('Expected a numeric Windows product version.');
}
const name = `ModelSell-Setup-${version}-x64.exe`;
const source = 'dist/ModelSell';
const local = resolve('.build/nsis/bin/makensis');
const compiler = process.env.MAKENSIS || (existsSync(local) ? local : 'makensis');
const env = { ...process.env };
if (resolve(compiler) === local) env.NSISDIR = resolve('.build/nsis/share/nsis');

// Use one explicit inventory for both directions. Never recursively delete
// user folders, and never bundle arbitrary files from a previous build.
const folders = new Map();
async function licenses(dir) {
  if (!(await lstat(`${source}/${dir}`)).isDirectory()) throw new Error('Invalid license directory.');
  const files = [];
  folders.set(dir, files);
  for (const entry of (await readdir(`${source}/${dir}`, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name)
  )) {
    if (/[\x00-\x1f$"<>:|?*\\]/.test(entry.name) || /[. ]$/.test(entry.name))
      throw new Error('Invalid license filename.');
    if (entry.isDirectory()) await licenses(`${dir}/${entry.name}`);
    else if (entry.isFile()) files.push(entry.name);
    else throw new Error('License files cannot be symbolic links.');
  }
}
await licenses('licenses');
if (![...folders.values()].some((files) => files.length))
  throw new Error('Expected license files in dist/ModelSell/licenses.');
folders.set('helpers', ['modelsell.exe']);
folders.set('', ['README.txt', 'ModelSell.exe']);
const install = [],
  remove = [],
  cleanup = [],
  check = [];
let size = 0;
for (const [dir, files] of folders) {
  const folder = dir && '\\' + dir.replaceAll('/', '\\');
  if (!(await lstat(`${source}/${dir}`)).isDirectory())
    throw new Error(`Invalid application directory: ${dir}`);
  install.push(`SetOutPath "$INSTDIR${folder}"`);
  for (const file of files) {
    const info = await lstat(`${source}/${dir}/${file}`);
    if (!info.isFile() || !info.size) throw new Error(`Expected a non-empty regular file: ${file}`);
    size += info.size;
    const path = `${folder}\\${file}`;
    install.push(`File "dist\\ModelSell${path}"`);
    remove.push(`IfFileExists "$INSTDIR${path}" 0 +2`, `Delete "$INSTDIR${path}"`);
    check.push(`IfFileExists "$INSTDIR${path}" conflict`);
  }
  if (dir) cleanup.unshift(`RMDir "$INSTDIR${folder}"`);
}
const stage = await mkdtemp('.build/setup-');
try {
  const macro = (title, lines) => [`!macro ${title}`, ...lines, '!macroend', ''].join('\n');
  await writeFile(
    `${stage}/payload.nsh`,
    '\uFEFF' +
      macro('CheckConflicts', check) +
      macro('InstallPayload', install) +
      macro('RemovePayload', remove) +
      macro('RemoveEmptyFolders', cleanup)
  );
  const opt = process.platform === 'win32' ? '/' : '-';
  execFileSync(
    compiler,
    [
      opt + 'WX',
      opt + 'V2',
      opt + 'NOCD',
      opt + 'INPUTCHARSET',
      'UTF8',
      opt + 'DVERSION=' + version,
      opt + 'DSIZE_KB=' + Math.ceil(size / 1024),
      opt + 'DSTAGE=' + stage,
      opt + 'DOUTPUT=' + name,
      'scripts/setup.nsi',
    ],
    { stdio: 'inherit', env }
  );
  const sum = createHash('sha256')
    .update(await readFile(`${stage}/${name}`))
    .digest('hex');
  await writeFile(`${stage}/${name}.sha256`, `${sum}  ${name}\n`);
  for (const file of [name, name + '.sha256']) await rename(`${stage}/${file}`, `dist/${file}`);
  console.log(`Built dist/${name} and SHA-256 checksum`);
} finally {
  await rm(stage, { recursive: true, force: true });
}
