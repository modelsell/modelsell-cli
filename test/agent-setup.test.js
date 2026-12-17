import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, rm, stat, symlink, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { agentSetup } from '../src/api/agents.js';
import { DEFAULT_TARGETS } from '../src/config-writer.js';
import { callTool, serveMCP } from '../src/api/mcp.js';
import { runAPI } from '../src/api-cli.js';
import { Readable, Writable } from 'node:stream';

async function fixture(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'modelsell-setup-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return { home, env: { HOME: home, MODELSELL_API_KEY: 'sk-example-private' } };
}

test('agent plans cover every provider target, expose no keys and never write files', async t => {
  const { home, env } = await fixture(t);
  const { clients } = await agentSetup(null, {}, env, home);
  assert.ok(clients.length >= 72);
  assert.equal(new Set(clients.map(c => c.slug)).size, clients.length);
  const targets = [];
  for (const { slug } of clients) {
    const plan = await agentSetup(slug, { 'dry-run': true, install: true }, env, home);
    assert.equal(plan.changed, false);
    assert.ok(plan.documentation.endsWith('/docs/apps/' + slug));
    assert.ok(!JSON.stringify(plan).includes(env.MODELSELL_API_KEY));
    if (plan.optional_provider_change) {
      assert.match(plan.optional_provider_change, /^modelsell configure --target [a-z]+ --use-login$/);
      targets.push(plan.optional_provider_change.split(' ')[3]);
    }
    if (plan.mode === 'mcp') {
      const limited = await agentSetup(slug, { 'read-only': true }, env, home);
      assert.match(JSON.stringify(limited.registration), /--read-only/);
      assert.doesNotMatch(JSON.stringify(plan.registration), /--read-only/);
    }
  }
  assert.deepEqual(targets.sort(), [...DEFAULT_TARGETS].sort());
  assert.deepEqual(await readdir(home), []);
  await assert.rejects(agentSetup('all', { install: true }, env, home));
  await assert.rejects(agentSetup('cursor', { install: true }, env, home));
});

test('client aliases preserve scope, and per-CLI preview flags are forwarded to modelsell', async t => {
  const { home, env } = await fixture(t);
  const plan = id => agentSetup(id, { 'read-only': true }, env, home);
  assert.equal((await plan('通义灵码')).slug, 'qoder-cn');
  assert.equal((await plan('Cursor CLI')).slug, 'grok-build-cli');
  assert.equal((await plan('LangGraph')).registration, 'modelsell mcp --read-only');
  assert.equal((await plan('jan agent')).install_supported, false);
  assert.equal((await plan('vibe')).registration, 'vibe mcp add modelsell --transport stdio --command modelsell --arg mcp --arg=--read-only');
  assert.equal((await plan('openhands')).registration, 'openhands mcp add modelsell --transport stdio modelsell -- mcp --read-only');
  assert.deepEqual((await plan('qoderwork')).registration.mcpServers.modelsell.args, ['mcp', '--read-only']);
  await assert.rejects(plan('constructor'));
  assert.deepEqual(await readdir(home), []);
});

test('client plans distinguish remote OAuth, hosted secrets and local stdio settings', async t => {
  const { home, env } = await fixture(t);
  const plan = (id, flags = {}) => agentSetup(id, flags, env, home);
  for (const slug of ['chatgpt', 'claude-web', 'claude-cowork']) {
    const remote = await plan(slug);
    assert.equal(remote.expected_resource, 'https://modelsell.com/mcp');
    assert.equal(remote.resource_metadata, 'https://modelsell.com/.well-known/oauth-protected-resource/mcp');
    assert.equal(remote.install_supported, false);
    assert.equal(remote.registration, undefined);
    assert.doesNotMatch(JSON.stringify(remote), /--install|modelsell login/);
  }
  const cloud = (await plan('copilot-cloud-agent')).registration.mcpServers.modelsell;
  assert.deepEqual(cloud.args, ['mcp', '--read-only']);
  assert.deepEqual(cloud.tools, ['modelsell_status', 'modelsell_list_models', 'modelsell_describe_model']);
  assert.equal(cloud.env.MODELSELL_API_KEY, '$COPILOT_MCP_MODELSELL_KEY');
  assert.equal((await plan('gitlab-duo')).registration.mcpServers.modelsell.type, 'stdio');
  assert.match((await plan('docker-agent', { 'read-only': true })).registration, /args: \["mcp", "--read-only"\]/);
  assert.equal((await plan('n8n')).mode, 'api');
});

test('WorkBuddy preserves installed servers and the main model, with a private backup and idempotent re-install', async t => {
  const { home, env } = await fixture(t);
  const dir = path.join(home, '.workbuddy');
  await mkdir(dir);
  const original = JSON.stringify({ extra: 42, mcpServers: { keep: { command: 'keep-me' } } });
  await writeFile(path.join(dir, 'mcp.json'), original);
  await writeFile(path.join(dir, 'models.json'), 'private-model-settings');
  const flags = { install: true, 'read-only': true };
  const first = await agentSetup('workbuddy', flags, env, home);
  assert.equal(first.changed, true);
  assert.equal(await readFile(first.backup, 'utf8'), original);
  if (process.platform !== 'win32') assert.equal((await stat(first.backup)).mode & 0o777, 0o600);
  const saved = JSON.parse(await readFile(first.file, 'utf8'));
  assert.equal(saved.extra, 42);
  assert.equal(saved.mcpServers.keep.command, 'keep-me');
  assert.deepEqual(saved.mcpServers.modelsell, { command: 'modelsell', args: ['mcp','--read-only'] });
  assert.equal(await readFile(path.join(dir, 'models.json'), 'utf8'), 'private-model-settings');
  assert.equal((await agentSetup('workbuddy', flags, env, home)).changed, false);
  await assert.rejects(agentSetup('workbuddy', { install: true }, env, home), /overwritten/);
  assert.equal((await readdir(dir)).length, 3);
});

test('WorkBuddy never replaces malformed, conflicting or symbolic configuration files', async t => {
  const { home, env } = await fixture(t);
  const dir = path.join(home, '.workbuddy'), file = path.join(dir, 'mcp.json');
  await mkdir(dir);
  for (const data of ['{', 'null', '{"mcpServers":[]}', '{"mcpServers":{"modelsell":{"command":"other"}}}']) {
    await writeFile(file, data);
    await assert.rejects(agentSetup('workbuddy', { install: true }, env, home));
    assert.equal(await readFile(file, 'utf8'), data);
  }
  if (process.platform === 'win32') return;
  await rm(file);
  await writeFile(path.join(home, 'unrelated'), '{}');
  await symlink(path.join(home, 'unrelated'), file);
  await assert.rejects(agentSetup('workbuddy', { install: true }, env, home));
  assert.equal(await readFile(path.join(home, 'unrelated'), 'utf8'), '{}');
});

test('Codex and Claude use native registration without shell or credential forwarding and stop at name conflicts', async t => {
  const { home, env } = await fixture(t);
  for (const name of ['codex', 'claude']) {
    const exec = async (bin, args, options) => {
      assert.equal(bin, name);
      assert.deepEqual(args, ['mcp','add','modelsell','--','modelsell','mcp']);
      assert.equal(options.shell, false);
      assert.equal(options.env.MODELSELL_API_KEY, undefined);
    };
    const plan = await agentSetup(name, { install: true }, env, home, exec);
    assert.equal(plan.changed, true);
  }
  await mkdir(path.join(home, '.codex'));
  await writeFile(path.join(home, '.codex/config.toml'), '[mcp_servers.modelsell]\ncommand="keep"\n');
  await writeFile(path.join(home, '.mcp.json'), '{"mcpServers":{"modelsell":{"command":"keep"}}}');
  for (const name of ['codex','claude']) await assert.rejects(agentSetup(name, { install: true }, env, home, assert.fail), /overwritten/);
});

test('read-only MCP withholds native submission and task writers, and enforces preview on tools/call', async t => {
  const { home, env } = await fixture(t);
  const flags = { 'read-only': true };
  const requests = [];
  const fetch = async url => {
    requests.push(url.pathname);
    return Response.json(url.pathname === '/api/pricing'
      ? { data: [{ model_name: 'model', supported_endpoint_types: ['openai'] }] }
      : { data: [{ id: 'model' }] });
  };
  const options = { runAPI, flags, cwd: home, env, fetch };
  let output = '';
  const stdout = new Writable({ write(b, _, cb) { output += b; cb(); } });
  await serveMCP({ ...options, stdin: Readable.from(['{"id":1,"method":"tools/list"}\n']), stdout });
  const names = JSON.parse(output).result.tools.map(item => item.name);
  assert.ok(names.includes('modelsell_run_model'));
  assert.ok(!names.includes('modelsell_api_request'));
  assert.ok(!names.includes('modelsell_get_task'));
  for (const args of [{ model: 'model' }, { model: 'model', dry_run: false }, { model: 'model', dry_run: 'true' }, { model: '--base-url=other', dry_run: true }]) {
    await assert.rejects(callTool('modelsell_run_model', args, options), { code: -32602 });
  }
  await assert.rejects(callTool('modelsell_api_request', { path: '/v1/models' }, options), { code: -32602 });
  await assert.rejects(callTool('modelsell_list_models', { query: '--base-url=other' }, options), { code: -32602 });
  await assert.rejects(callTool('modelsell_list_models', { api_key: 'not an input' }, options), { code: -32602 });
  assert.deepEqual(requests, []);
  const result = await callTool('modelsell_run_model', { model: 'model', prompt: 'hi', dry_run: true }, options);
  assert.equal(JSON.parse(result.content[0].text).submit, false);
  assert.deepEqual(requests, ['/api/pricing', '/v1/models']);
});
