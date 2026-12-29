import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { runAPI } from '../src/api-cli.js';
import { VERSION } from '../src/version.js';

async function fixture(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'ms-doctor-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bins = ['first', 'last'].map(d => path.join(home, d));
  const env = { HOME: home, PATH: bins.join(path.delimiter) };
  const calls = [];
  const file = async (name, data) => {
    const dest = path.join(home, name);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, data, { mode: 0o700 });
    return dest;
  };
  const bin = name => name + (process.platform === 'win32' ? '.cmd' : '');
  for (const name of ['first/modelsell','last/modelsell','first/codex']) {
    await file(bin(name), '#!/bin/sh\ntouch "' + path.join(home, 'executed') + '"\nexit 1\n');
  }
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status,
      headers: { 'content-type': 'application/json', 'x-oneapi-request-id': 'test-id' } });
    if (url.pathname === '/api/pricing') return json({ data: [] });
    if (url.pathname === '/v1/models') return json({ data: [{ id: 'model' }], agent_catalog: {
      model: { endpoints: ['openai-response'], category: 'text', capabilities: ['tools'], rates: [] }
    } });
    if (url.pathname === '/api/usage/token/') {
      return json({ data: { unlimited_quota: false, total_available: 100, expires_at: -1 } });
    }
    if (url.pathname === '/v1/models/denied') return json({ error: { code: 'denied', message: 'private metadata' } }, 403);
    if (url.pathname === '/modelsell-cli/latest') return json({ name: 'modelsell-cli', version: '99.1.0' });
    throw new Error('unexpected request');
  };
  async function invoke(...args) {
    let out = '', err = '';
    const code = await runAPI([...args, '--json'], env, { cwd: home, fetch,
      stdout: { write(text) { out += text; } }, stderr: { write(text) { err += text; } } });
    assert.doesNotMatch(out + err, /fixture-secret|private metadata/);
    return { code, ...JSON.parse(out) };
  }
  return { invoke, home, env, calls, file };
}

test('doctor inspects the active CLI and local MCP without running a client, writing files or contacting a gateway', async t => {
  const { home, invoke, calls, file } = await fixture(t);
  await file('.codex/config.toml', [
    'model = "model"', 'model_provider = "modelsell"', '[model_providers.modelsell]',
    'base_url = "https://other.example/v1"', 'api_key = "fixture-secret"', '[model_providers.modelsell.auth]',
    'command = ' + JSON.stringify(path.join(home, 'missing')), 'args = ["auth", "token", "--profile", "team"]',
    '[mcp_servers.modelsell]', 'command = "modelsell"', 'args = ["mcp", "--read-only", "--profile", "team"]'
  ].join('\n'));
  const info = await invoke('doctor','--offline','--target','codex');
  assert.equal(info.code, 1);
  assert.equal(info.mcp.local_handshake, true);
  assert.equal(info.mcp.external_client, 'not-tested');
  assert.equal(info.mcp.version, VERSION);
  assert.equal(info.path_entries.length, 2);
  assert.equal(info.clients[0].registration.profile, 'team');
  assert.equal(info.clients[0].provider.helper_found, false);
  assert.equal(info.network, 'skipped');
  assert.match(info.warnings.join(' '), /Multiple CLI installations.*API address differs/);
  assert.equal(calls.length, 0);
  assert.deepEqual((await readdir(home)).sort(), ['.codex','first','last']);
});

test('doctor separates key verification, scoped protocols, explicit denials and quota, with read-only requests', async t => {
  const { invoke, env, calls, file } = await fixture(t);
  const publicOnly = await invoke('doctor','--target','codex');
  assert.equal(publicOnly.configured, false);
  assert.equal(publicOnly.verified, false);
  assert.equal(publicOnly.code, 1);
  env.MODELSELL_API_KEY = 'fixture-secret';
  await file('.claude/settings.json', JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://other.example', ANTHROPIC_AUTH_TOKEN: 'fixture-secret' } }));
  const info = await invoke('doctor','--target','codex','--model','model');
  assert.equal(info.code, 0);
  assert.equal(info.verified, true);
  assert.equal(info.clients[0].compatibility.verified, true);
  assert.equal(info.quota.remaining, 100);
  const bad = await invoke('doctor','--target','claude','--model','model');
  assert.equal(bad.code, 1);
  assert.equal(bad.clients[0].compatibility.compatible, false);
  const denied = await invoke('doctor','--target','codex','--model','denied');
  assert.equal(denied.code, 1);
  assert.deepEqual(denied.model_error, { status: 403, request_id: 'test-id', code: 'denied' });
  for (const { url, init } of calls) {
    assert.equal(init.method, 'GET');
    const pricing = url.pathname === '/api/pricing';
    assert.equal(url.hostname, pricing ? 'modelsell.cc' : 'api.modelsell.cc');
    assert.equal(init.headers.Authorization, pricing ? undefined : 'Bearer fixture-secret');
  }
});

test('detected installation previews, registers once, skips conflicts, and undoes only its own change', async t => {
  const { home, invoke, file, calls } = await fixture(t);
  await file('.workbuddy/models.json', '[]');
  const conflict = await file('.codex/config.toml', '[mcp_servers.modelsell]\ncommand="another"');
  const malformed = await file('.claude.json', '{');
  const found = await invoke('agent','detect');
  assert.equal(found.clients.find(c => c.target === 'claude').registration.status, 'invalid');
  assert.equal(found.clients.find(c => c.target === 'codex').registration.status, 'conflict');
  const command = ['agent','--installed','--install','--profile','team'];
  const preview = await invoke(...command, '--dry-run');
  const plan = preview.results.find(r => r.target === 'workbuddy');
  assert.equal(plan.would_change, true);
  assert.equal(plan.writes_credentials, false);
  assert.equal(preview.changed, false);
  assert.deepEqual(await readdir(path.join(home, '.workbuddy')), ['models.json']);
  const registered = await invoke(...command);
  assert.equal(registered.changed, true);
  const registration = registered.results.find(r => r.target === 'workbuddy');
  const config = JSON.parse(await readFile(registration.file, 'utf8'));
  assert.deepEqual(config.mcpServers.modelsell.args, ['mcp','--read-only','--profile','team']);
  assert.equal((await invoke(...command)).changed, false);
  assert.equal((await invoke('undo', registration.change_id)).code, 0);
  await assert.rejects(readFile(registration.file), { code: 'ENOENT' });
  assert.equal(await readFile(conflict, 'utf8'), '[mcp_servers.modelsell]\ncommand="another"');
  assert.equal(await readFile(malformed, 'utf8'), '{');
  assert.equal(calls.length, 0);
});

test('upgrade is an explicit check, independent of project, profile and key', async t => {
  const { invoke, file, calls, env } = await fixture(t);
  env.MODELSELL_API_KEY = 'fixture-secret';
  env.MODELSELL_BASE_URL = 'https://other.example';
  await file('modelsell.json', 'invalid');
  assert.equal((await invoke('upgrade')).code, 1);
  const check = await invoke('upgrade','--check');
  assert.equal(check.changed, false);
  assert.equal(check.update_available, true);
  assert.equal(check.current, VERSION);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.href, 'https://registry.npmjs.org/modelsell-cli/latest');
  assert.equal(calls[0].init.headers?.Authorization, undefined);
});
