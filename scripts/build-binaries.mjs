#!/usr/bin/env node
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { VERSION } from '../src/version.js';

const targets = [
  { pkg: 'node20-macos-arm64', output: 'modelsell-darwin-arm64' },
  { pkg: 'node20-macos-x64', output: 'modelsell-darwin-x64' },
  { pkg: 'node20-linux-arm64', output: 'modelsell-linux-arm64' },
  { pkg: 'node20-linux-x64', output: 'modelsell-linux-x64' },
  { pkg: 'node20-win-x64', output: 'modelsell-win-x64.exe' }
];

async function runCommand(command, args) {
  console.log(`$ ${[command, ...args].join(' ')}`);
  const child = execFile(command, args);
  child.stdout?.pipe(process.stdout);
  child.stderr?.pipe(process.stderr);
  await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with code ${code}`));
    });
  });
}

await mkdir('dist', { recursive: true });
await runCommand('npx', [
  'esbuild',
  'bin/modelsell.js',
  '--bundle',
  '--platform=node',
  '--target=node20',
  '--format=cjs',
  '--outfile=dist/modelsell.cjs'
], { stdio: 'inherit' });

const platform = process.platform === 'win32' ? 'win' : process.platform;
for (const target of targets) {
  const native = target.output.replace(/\.exe$/, '') === `modelsell-${platform}-${process.arch}`;
  await runCommand('npx', [
    'pkg',
    'dist/modelsell.cjs',
    '--targets',
    target.pkg,
    // Bytecode generation runs a target-architecture Node process. Ship
    // the bundled JavaScript for cross builds, without relying on emulation.
    ...(native ? [] : ['--no-bytecode', '--public']),
    '--output',
    `dist/${target.output}`
  ]);
  // pkg rewrites subprocess arguments. Probe an actual local binary as well
  // as exercising the JSON-RPC handlers in the source test suite.
  if (native) {
    const home = await mkdtemp(path.join(tmpdir(), 'modelsell-build-'));
    try {
      const binary = path.resolve('dist', target.output);
      const { stdout } = await promisify(execFile)(binary, ['doctor', '--offline', '--target', 'codex', '--json'], {
        cwd: home, timeout: 15000, env: { HOME: home, USERPROFILE: home, PATH: home, SystemRoot: process.env.SystemRoot }
      });
      const { mcp, version } = JSON.parse(stdout);
      if (!mcp.local_handshake || mcp.transport !== 'stdio' || version !== VERSION || mcp.version !== VERSION) {
        throw new Error('Packaged CLI failed its local MCP handshake.');
      }
      console.log(target.output + ' passed offline MCP handshake.');
    } finally { await rm(home, { recursive: true, force: true }); }
  }
}
