import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const out = '.build/ui';
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp('frontend/index.html', out + '/index.html');
await cp('../macOS/Sources/ModelSell/Branding', out + '/marks', { recursive: true });
await build({
  entryPoints: ['frontend/main.jsx'],
  outdir: out,
  bundle: true,
  minify: true,
  jsx: 'automatic',
  jsxImportSource: 'preact',
  platform: 'browser',
  target: 'chrome100',
  legalComments: 'eof',
});
