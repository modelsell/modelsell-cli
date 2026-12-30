import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runAPI } from '../src/api-cli.js';
import { parseConfig } from '../src/api/changes.js';

async function fixture(t, packaged = true) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'modelsell-mcp-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const helper = path.join(home, 'Test #1', 'ModelSell.app', 'Contents', 'Helpers', 'modelsell');
  if (packaged) {
    // This test file runs in its own node:test process. No client is launched.
    const executable = process.execPath;
    process.pkg = {};
    process.execPath = helper;
    t.after(() => { delete process.pkg; process.execPath = executable; });
  }
  const env = { HOME: home, PATH: '', MODELSELL_API_KEY: 'private-test-key' };
  const write = async (name, content) => {
    const file = path.join(home, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
    return file;
  };
  const run = async (...args) => {
    let out = '';
    const code = await runAPI([...args, '--json'], env, {
      cwd: home, fetch: assert.fail, execute: assert.fail,
      stdout: { write: text => { out += text; } }, stderr: { write: assert.fail }
    });
    assert.doesNotMatch(out, /private-test-key|unrelated-secret/);
    return { code, ...JSON.parse(out) };
  };
  const agent = (...args) => run('agent', ...args);
  const inspect = async target => (await agent('detect', '--target', target)).clients[0].registration;
  return { run, agent, inspect, home, helper, write, env };
}

for (const [target, file, initial] of [
  ['codex-cli', '.codex/config.toml', '# Keep this comment\r\nmodel = "my-model" # keep\r\n[mcp_servers.other]\r\ncommand = "other"\r\n'],
  ['claude-code', '.claude.json', '{"projects":{},"mcpServers":{"other":{"token":"unrelated-secret"}}}'],
  ['workbuddy', '.workbuddy/mcp.json', '{"theme":"dark","mcpServers":{"other":{"command":"other"}}}']
]) {
  test('packaged MCP is previewable, profile-bound and reversible for ' + target, async t => {
    const { run, agent, inspect, home, helper, write } = await fixture(t);
    const location = await write(file, initial);
    const install = [target, '--install', '--bundled', '--read-only', '--profile', 'work'];
    const preview = await agent(...install, '--dry-run');
    assert.equal(preview.file, location);
    assert.equal(preview.scope, 'user');
    assert.equal(preview.profile, 'work');
    assert.equal(preview.slug, target);
    assert.ok(preview.dry_run && preview.would_change && !preview.changed && !preview.conflict);
    assert.equal(await readFile(location, 'utf8'), initial);
    assert.equal((await readdir(home)).length, 1);
    const done = await agent(...install);
    assert.ok(done.changed && done.change_id);
    const installed = await readFile(location, 'utf8');
    assert.doesNotMatch(installed, /private-test-key/);
    if (target === 'codex-cli') assert.ok(installed.startsWith(initial));
    const data = parseConfig(location, installed);
    const servers = data.mcpServers || data.mcp_servers;
    assert.deepEqual(servers.modelsell, { command: helper, args: ['mcp', '--read-only', '--profile', 'work',
      '--config-dir', path.join(home, '.config/modelsell')] });
    assert.deepEqual(servers.other, (parseConfig(location, initial).mcpServers ?? parseConfig(location, initial).mcp_servers).other);
    assert.equal((await agent(...install)).changed, false);
    const registration = await inspect(target);
    assert.equal(registration.status, 'registered');
    assert.ok(registration.bundled && registration.read_only && registration.removable && registration.registration_id);
    const doctor = await run('doctor', '--offline', '--target', target);
    assert.deepEqual(doctor.clients[0].registration, registration);
    const remove = [target, '--remove', '--registration-id', registration.registration_id];
    const plan = await agent(...remove, '--dry-run');
    assert.equal(plan.registration_id, registration.registration_id);
    assert.ok(plan.dry_run && plan.would_change && !plan.conflict && !plan.changed);
    assert.equal(await readFile(location, 'utf8'), installed);
    const removed = await agent(...remove);
    assert.ok(removed.changed && removed.change_id);
    const result = await readFile(location, 'utf8');
    assert.deepEqual(parseConfig(location, result), parseConfig(location, initial));
    if (target === 'codex-cli') assert.equal(result, initial);
    assert.equal((await inspect(target)).status, 'missing');
    assert.equal((await agent(...remove)).code, 1);
    assert.equal((await agent(target, '--remove')).changed, false);
    assert.equal((await run('undo', removed.change_id)).changed, true);
    assert.equal(await readFile(location, 'utf8'), installed);
    assert.equal((await run('undo', done.change_id)).changed, true);
    assert.equal(await readFile(location, 'utf8'), initial);
  });
}

test('a bundled server bound to another config directory is not a local registration', async t => {
  const { env, agent, inspect, home } = await fixture(t);
  env.MODELSELL_CONFIG_DIR = path.join(home, 'first account store');
  const args = ['claude', '--install', '--bundled', '--profile', 'work'];
  const result = await agent(...args);
  assert.ok(result.changed);
  const entry = await inspect('claude');
  const original = await readFile(result.file, 'utf8');
  env.MODELSELL_CONFIG_DIR = path.join(home, 'other account store');
  assert.equal((await inspect('claude')).status, 'conflict');
  assert.equal((await agent(...args)).code, 1);
  assert.equal((await agent('claude', '--remove', '--registration-id', entry.registration_id)).code, 1);
  assert.equal(await readFile(result.file, 'utf8'), original);
});

test('a different registration between preview and removal cannot be deleted, including scope changes', async t => {
  const { agent, inspect, write, home } = await fixture(t);
  const legacy = { type: 'stdio', command: 'modelsell', args: ['mcp'], env: {} };
  const local = { projects: { [home]: { mcpServers: { modelsell: legacy }, trusted: true } } };
  const file = await write('.claude.json', JSON.stringify(local));
  const original = await inspect('claude');
  assert.ok(original.removable && !original.bundled && !original.read_only);
  assert.equal(original.scope, 'local');
  const remove = ['claude', '--remove', '--registration-id', original.registration_id];
  for (const entry of [
    { ...legacy, args: ['mcp', '--read-only'] },
    { ...legacy, args: ['mcp', '--profile', 'other'] },
    { ...legacy, type: 'http' },
    { ...legacy, url: 'https://other.example' },
    { ...legacy, env: [] },
    { ...legacy, command: '/different/path/modelsell' },
    { ...legacy, env: { KEY: 'unrelated-secret' } }
  ]) {
    const bytes = JSON.stringify({ projects: { [home]: { mcpServers: { modelsell: entry } } } });
    await writeFile(file, bytes);
    assert.equal((await agent(...remove, '--dry-run')).conflict, true);
    assert.equal((await agent(...remove)).code, 1);
    assert.equal(await readFile(file, 'utf8'), bytes);
  }
  await writeFile(file, JSON.stringify({ mcpServers: { modelsell: legacy } }));
  assert.equal((await agent(...remove)).code, 1);
  await writeFile(file, JSON.stringify(local));
  assert.ok((await agent(...remove)).changed);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).projects[home], { trusted: true, mcpServers: {} });
  const project = JSON.stringify({ mcpServers: { modelsell: legacy } });
  const shared = await write('.mcp.json', project);
  assert.equal((await inspect('claude')).removable, false);
  assert.equal((await agent('claude', '--remove')).code, 1);
  assert.equal(await readFile(shared, 'utf8'), project);
});

test('removing Claude local MCP reveals the user registration and warns before writing', async t => {
  const { agent, inspect, home, write, run } = await fixture(t);
  const server = { command: 'modelsell', args: ['mcp', '--profile', 'other'] };
  const config = JSON.stringify({
    projects: { [home]: { mcpServers: { modelsell: { command: 'modelsell', args: ['mcp', '--read-only'] } } } },
    mcpServers: { modelsell: server }
  });
  const file = await write('.claude.json', config);
  const local = await inspect('claude');
  const remove = ['claude', '--remove', '--registration-id', local.registration_id];
  const plan = await agent(...remove, '--dry-run');
  assert.equal(plan.scope, 'local');
  assert.equal(plan.remaining.scope, 'user');
  assert.equal(plan.remaining.read_only, false);
  assert.equal(plan.remaining.profile, 'other');
  assert.equal(await readFile(file, 'utf8'), config);
  const result = await agent(...remove);
  assert.deepEqual(result.remaining, plan.remaining);
  assert.deepEqual(await inspect('claude'), plan.remaining);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).mcpServers.modelsell, server);
  assert.ok((await run('undo', result.change_id)).changed);
  assert.equal(await readFile(file, 'utf8'), config);
});

test('Codex MCP undo preserves later model edits, other servers and comments', async t => {
  const { run, agent, inspect } = await fixture(t);
  const install = await agent('codex', '--install', '--bundled');
  const later = '# latest\nmodel = "other-model"\n[mcp_servers.keep]\ncommand = "keep" # unchanged\n';
  const installed = await readFile(install.file, 'utf8');
  await writeFile(install.file, later + installed);
  assert.ok((await run('undo', install.change_id)).changed);
  assert.equal(await readFile(install.file, 'utf8'), later);
  const entry = '[mcp_servers.modelsell] # header\ncommand = "modelsell"\n# note\nargs = [\n"mcp",\n"--read-only"\n]\n';
  await writeFile(install.file, entry);
  const removed = await agent('codex', '--remove');
  assert.ok(removed.changed);
  const comments = await readFile(install.file, 'utf8');
  assert.match(comments, /# header\n# note/);
  await writeFile(install.file, comments + later);
  assert.ok((await run('undo', removed.change_id)).changed);
  assert.ok((await readFile(install.file, 'utf8')).startsWith(comments + later));
  assert.ok((await inspect('codex')).read_only);
});

test('Codex undo handles implicit table removal and never discards new comments', async t => {
  const { run, agent, inspect } = await fixture(t);
  const first = await agent('codex', '--install', '--bundled');
  const comment = '# Newly added note\n';
  const original = await readFile(first.file, 'utf8');
  await writeFile(first.file, comment + original);
  assert.ok((await run('undo', first.change_id)).changed);
  assert.equal(await readFile(first.file, 'utf8'), comment);
  await writeFile(first.file, original);
  const removed = await agent('codex', '--remove');
  const later = 'model = "later"\n';
  await writeFile(first.file, later);
  assert.ok((await run('undo', removed.change_id)).changed);
  assert.ok((await readFile(first.file, 'utf8')).startsWith(later));
  assert.ok((await inspect('codex')).removable);
});

test('invalid flags, non-packaged installs and foreign or ambiguous entries fail closed', async t => {
  const { home, agent, inspect, write } = await fixture(t, false);
  for (const args of [
    ['codex', '--install', '--bundled'], ['codex', '--bundled'], ['--remove'], ['opencode', '--remove'],
    ['--installed', '--remove'], ['codex', '--remove', '--install'], ['codex', '--remove', '--profile', 'foo'],
    ['codex', '--remove', '--read-only'], ['workbuddy', '--registration-id', 'ignore'],
    ['claude', '--remove', '--registration-id', 'stale', '--registration-id', 'current']
  ]) assert.equal((await agent(...args)).code, 1, args.join(' '));
  assert.deepEqual(await readdir(home), []);
  for (const content of [
    '[mcp_servers.modelsell]\ncommand = "/some/other/modelsell"\nargs = ["mcp"]',
    '[mcp_servers.modelsell]\ncommand = "modelsell"\nargs = ["mcp"]\nurl = "https://example.org"',
    'mcp_servers = { modelsell = { command = "modelsell", args = ["mcp"] } }',
    '[mcp_servers.modelsell]\ncommand = "modelsell"\nargs = ["mcp", "--extra"]'
  ]) {
    const file = await write('.codex/config.toml', content);
    assert.equal((await inspect('codex')).removable, false);
    assert.equal((await agent('codex', '--remove')).code, 1);
    assert.equal(await readFile(file, 'utf8'), content);
  }
});
