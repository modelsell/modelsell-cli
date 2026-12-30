import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cmdQuote, shellQuote } from '../src/agent-paths.js';
import { stageAgentSwitch } from '../src/agent-network.js';
import { ChangeSet, parseConfig } from '../src/api/changes.js';
import { applyConfiguration } from '../src/config-writer.js';

const windows = process.platform === 'win32';
const command = "C:\\Program Files\\测试 O'Neil & Co\\modelsell.exe";
const baseUrl = 'https://api.modelsell.cc', next = 'https://api-hk.modelsell.cc';
const profile = 'work', apiKey = 'fixture-only';
const read = file => readFile(file, 'utf8');

async function fixture(t) {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'ms-win-helper-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const rootDir = path.join(homeDir, "私有 O'Neil & Co", 'Model Sell');
  const env = { HOME: homeDir, MODELSELL_CONFIG_DIR: rootDir };
  // This file runs in an isolated node:test process. Keep the host filesystem
  // and exercise the Windows string-command branch on non-Windows CI too.
  if (!windows) {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    t.after(() => Object.defineProperty(process, 'platform', descriptor));
  }
  const configure = (targets, authCommand = { command, args: [] }) => applyConfiguration({
    homeDir, env, rootDir, profile, configDir: path.join(rootDir, 'profiles', profile),
    targets, apiKey, baseUrl, authCommand
  });
  return { homeDir, env, rootDir, configure };
}

test('Windows command arguments preserve spaces, apostrophes, Unicode and trailing slashes', () => {
  assert.equal(cmdQuote(command), '"' + command + '"');
  assert.equal(cmdQuote('C:\\'), '"C:\\\\"');
  assert.equal(cmdQuote('C:\\用户\\a & b (x)\\'), '"C:\\用户\\a & b (x)\\\\"');
  for (const value of ['" & echo', 'one\ntwo', '%NAME%', '!NAME!', '$(whoami)', '\x60pwd\x60']) {
    assert.equal(cmdQuote(value), null);
  }
});

test('Windows Droid, Crush and Codex keep their own calling conventions through a node switch', async t => {
  const { env, rootDir, configure } = await fixture(t);
  const script = "C:\\用户 O'Neil\\modelsell.js";
  const targets = ['codex', 'crush', 'droid'];
  const result = await configure(targets, { command, args: [script] });
  const [codex, crush, droid] = result.targets.map(item => item.files[0]);
  const args = [script, 'auth', 'token', '--config-dir', rootDir, '--base-url', baseUrl, '--profile', profile];
  const auth = parseConfig(codex, await read(codex)).model_providers.modelsell.auth;
  assert.equal(auth.command, command);
  assert.deepEqual(auth.args, args);
  const bash = [command, ...args].map(shellQuote).join(' ');
  assert.ok((await read(crush)).includes('--api-key "$(' + bash + ')"'));
  if (!windows) {
    const words = execFileSync('/bin/sh', ['-c', 'printf "%s\\0" ' + bash], { env: {}, encoding: 'utf8' });
    assert.deepEqual(words.split('\0').slice(0, -1), [command, ...args]);
  }
  const config = JSON.parse(await read(droid));
  const expected = '"' + command + '" "' + script + '" auth token --config-dir "' + rootDir + '" --base-url ' + baseUrl + ' --profile work';
  assert.ok(config.customModels.length && config.customModels.every(m => m.apiKeyHelper === expected));
  const original = config.customModels[0];
  const other = { ...original, apiKeyHelper: expected.replace(rootDir, rootDir + ' Other') };
  config.customModels.push({ ...original, apiKeyHelper: bash }, other);
  await writeFile(droid, JSON.stringify(config));
  const changes = new ChangeSet(rootDir);
  assert.deepEqual(await stageAgentSwitch(changes, env, { profile, apiKey, baseUrl, next }), targets);
  await changes.finish();
  const switched = JSON.parse(await read(droid)).customModels;
  assert.equal(switched[0].apiKeyHelper, expected.replace(baseUrl, next));
  assert.equal(switched.at(-2).apiKeyHelper, bash.replace(baseUrl, next));
  assert.deepEqual(switched.at(-1), other);
  assert.ok((await read(crush)).includes(bash.replace(baseUrl, next)));
  for (const file of [codex, crush, droid]) assert.ok(!(await read(file)).includes(apiKey));
});

test('unsafe Droid helper paths fail before any target or credential is written', async t => {
  const { homeDir, rootDir, configure } = await fixture(t);
  await assert.rejects(configure(['codex', 'droid'], { command: 'C:\\%USER%\\node.exe', args: [] }), /Windows Droid/);
  for (const file of [path.join(homeDir, '.codex/config.toml'), path.join(homeDir, '.factory/settings.json'),
    path.join(rootDir, 'profiles', profile, 'credentials.json')]) {
    await assert.rejects(read(file), { code: 'ENOENT' });
  }
});

test('cmd.exe can run the generated Droid helper from a Windows path with spaces and apostrophes',
  { skip: !windows }, async t => {
    const { homeDir, rootDir, configure } = await fixture(t);
    const bin = path.join(homeDir, "测试 O'Neil & Co", 'Node Tools');
    await mkdir(bin, { recursive: true });
    const node = path.join(bin, 'node.exe'), script = path.join(bin, 'Model Sell.js');
    await copyFile(process.execPath, node);
    await writeFile(script, 'import(' + JSON.stringify(new URL('../bin/modelsell.js', import.meta.url).href) + ');');
    const result = await configure(['droid'], { command: node, args: [script] });
    const config = JSON.parse(await read(result.targets[0].files[0]));
    const helper = config.customModels[0].apiKeyHelper;
    const output = execFileSync(path.join(process.env.SystemRoot, 'System32', 'cmd.exe'), ['/d', '/s', '/c', '"' + helper + '"'], {
      windowsVerbatimArguments: true, windowsHide: true, cwd: homeDir, encoding: 'utf8', timeout: 15000,
      env: { SystemRoot: process.env.SystemRoot, HOME: homeDir, USERPROFILE: homeDir,
        MODELSELL_CONFIG_DIR: rootDir + ' Other' }
    });
    assert.equal(output.trim(), apiKey);
  });
