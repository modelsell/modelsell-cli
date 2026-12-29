import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, stat, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import TOML from '@iarna/toml';
import { run } from '../src/cli.js';
import { DEFAULT_TARGETS } from '../src/config-writer.js';
import { agentSetup, inspectRegistration } from '../src/api/agents.js';
import { ChangeSet, undoChange } from '../src/api/changes.js';

const secret = 'fixture-never-log-this-key';
const base = 'https://tenant.example';
const text = (model_name, supported_endpoint_types, capabilities = ['tools']) => ({ model_name, category: 'text', supported_endpoint_types, capabilities });
const models = [
  text('gpt-10', ['openai', 'openai-response']), text('gemini-3-pro', ['gemini', 'openai']),
  text('claude-sonnet-5', ['anthropic', 'openai']), text('chat-only', ['openai']),
  text('gpt-90', ['openai', 'openai-response'], ['vision']), text('gpt-99', ['openai', 'openai-response']),
  text('gpt-not-allowed', ['openai', 'openai-response'])
];
const agent_catalog = Object.fromEntries(models.slice(0, -1).map(m => [m.model_name, {
  category: m.category, capabilities: m.capabilities, endpoints: m.supported_endpoint_types,
  catalog_only: m.model_name === 'gpt-99' ? ['openai-response'] : [], rates: []
}]));
const fetch = async (url, options) => {
  assert.equal(url.origin, base);
  assert.equal(options.method, 'GET');
  if (url.pathname === '/api/pricing') {
    assert.equal(options.headers.Authorization, undefined);
    return Response.json({ data: models });
  }
  assert.equal(url.pathname, '/v1/models');
  assert.equal(options.headers.Authorization, 'Bearer ' + secret);
  return Response.json({ data: Object.keys(agent_catalog).map(id => ({ id })), agent_catalog });
};

async function fixture(t) {
  const HOME = await mkdtemp(path.join(os.tmpdir(), 'modelsell-config-'));
  t.after(() => rm(HOME, { recursive: true, force: true }));
  const root = path.join(HOME, 'private');
  const env = { HOME, MODELSELL_CONFIG_DIR: root, MODELSELL_API_KEY: secret, MODELSELL_BASE_URL: base };
  const configure = async (...args) => {
    let out = '';
    const code = await run(['configure', '--json', ...args], env, { fetch, log: line => { out += line; } });
    assert.ok(!out.includes(secret));
    if (code !== 0) throw new Error(JSON.parse(out).error.message);
    return JSON.parse(out);
  };
  return { env, root, HOME, configure };
}

test('configure --use-login cannot restore a superseded key or copy it into an Agent', async t => {
  for (const target of ['claude', 'codex']) {
    const { env, root, HOME } = await fixture(t);
    const file = path.join(root, 'credentials.json');
    await mkdir(root);
    await writeFile(file, JSON.stringify({ baseUrl: base, apiKey: secret }));
    const newer = JSON.stringify({ baseUrl: base, apiKey: 'replacement-key' });
    let out = '';
    const code = await run(['configure', '--json', '--profile', 'default', '--use-login', '--target', target], env, {
      fetch: async (url, init) => {
        if (url.pathname === '/v1/models') await writeFile(file, newer);
        return fetch(url, init);
      },
      log: line => { out += line; }
    });
    assert.equal(code, 1, target);
    assert.doesNotMatch(out, /replacement-key|fixture-never/);
    assert.equal(await readFile(file, 'utf8'), newer);
    assert.deepEqual(await readdir(HOME), ['private']);
    assert.deepEqual(await readdir(root), ['credentials.json']);
  }
});

test('an explicit key cannot replace a login created during model validation', async t => {
  const { env, root, HOME } = await fixture(t);
  const credentials = path.join(root, 'credentials.json');
  const newer = JSON.stringify({ baseUrl: base, apiKey: 'fresh-login' });
  const code = await run(['configure', '--json', '--target', 'codex'], env, {
    fetch: async (url, init) => {
      if (url.pathname === '/v1/models') {
        await mkdir(root);
        await writeFile(credentials, newer);
      }
      return fetch(url, init);
    }, log() {}
  });
  assert.equal(code, 1);
  assert.deepEqual(await readdir(HOME), ['private']);
  assert.equal(await readFile(credentials, 'utf8'), newer);
});

test('a confirmed preview only writes to the files and content that were reviewed', async t => {
  const { HOME, configure } = await fixture(t);
  const file = path.join(HOME, '.config/opencode/opencode.json');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file + 'c', '{}');
  const args = ['--target', 'opencode'];
  const plan = await configure(...args, '--dry-run');
  assert.match(plan.preview_id, /^[a-f0-9]{64}$/);
  assert.equal(plan.files[0].path, file + 'c');
  await writeFile(file, '{}');
  await assert.rejects(configure(...args, '--preview-id', plan.preview_id), /重新预览/);
  const next = await configure(...args, '--dry-run');
  assert.equal(next.files[0].path, file);
  await writeFile(file, '{"theme":"dark"}');
  await assert.rejects(configure(...args, '--preview-id', next.preview_id), /重新预览/);
  assert.equal(await readFile(file, 'utf8'), '{"theme":"dark"}');
  assert.deepEqual((await readdir(path.dirname(file))).sort(), ['opencode.json', 'opencode.jsonc']);
  const current = await configure(...args, '--dry-run');
  const result = await configure(...args, '--preview-id', current.preview_id, '--model', current.models.opencode);
  assert.ok(result.changed);
  assert.equal(await readFile(file + 'c', 'utf8'), '{}');
});

test('all eleven targets preview actual file changes, apply once, and undo without touching unrelated files', async t => {
  const { env, root, HOME, configure } = await fixture(t);
  const dir = path.join(HOME, '.claude'), settings = path.join(dir, 'settings.json');
  await mkdir(dir);
  const original = '{"theme":"dark","env":{"ANTHROPIC_AUTH_TOKEN":"old-secret"}}\n';
  await writeFile(settings, original);
  const preview = await configure('--target', 'all', '--dry-run');
  assert.equal(preview.dry_run, true);
  assert.equal(preview.changed, false);
  assert.equal(preview.would_change, true);
  assert.equal(preview.models.codex, 'gpt-10');
  assert.equal(preview.checks.codex.verified, true);
  assert.equal(preview.targets.length, DEFAULT_TARGETS.length);
  assert.equal(new Set(preview.files.map(f => f.path)).size, preview.files.length);
  assert.equal(preview.files.filter(f => f.path.endsWith('credentials.json')).length, 1);
  assert.equal(preview.files.find(f => f.path === settings).writes_credentials, true);
  assert.ok(!JSON.stringify(preview).includes('old-secret'));
  assert.deepEqual(await readdir(HOME), ['.claude']);
  assert.deepEqual(await readdir(dir), ['settings.json']);
  assert.equal(await readFile(settings, 'utf8'), original);

  const result = await configure('--target', 'all', '--yes', '--preview-id', preview.preview_id);
  const receipt = path.join(root, 'changes', result.change_id + '.json');
  assert.doesNotMatch(await readFile(receipt, 'utf8'), /old-secret|fixture-never/);
  for (const file of [receipt, ...result.files.flatMap(f => [f.path, f.backup].filter(Boolean))]) {
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  }
  const codex = TOML.parse(await readFile(path.join(HOME, '.codex/config.toml'), 'utf8'));
  assert.deepEqual(codex.model_providers.modelsell.auth.args.slice(-2), ['--profile', 'default']);
  const changed = await readFile(settings, 'utf8');
  assert.equal((await undoChange(result.change_id, { env, dryRun: true })).changed, false);
  assert.equal(await readFile(settings, 'utf8'), changed);
  await undoChange(result.change_id, { env });
  assert.equal(await readFile(settings, 'utf8'), original);
  for (const file of result.files) if (file.action === 'create') await assert.rejects(stat(file.path), { code: 'ENOENT' });
  await assert.rejects(undoChange(result.change_id, { env }), /already undone/);
  await assert.rejects(undoChange('../bad-path', { env }), /valid change ID/);
});

test('explicit overrides and interactive answers cannot bypass protocol, tool or account restrictions', async t => {
  const { env, HOME, configure } = await fixture(t);
  for (const id of ['chat-only', 'gpt-not-allowed', 'gpt-90', 'gpt-99']) {
    await assert.rejects(configure('--target', 'workbuddy,codex', '--codex-model', id), /compatible authorized/);
    await assert.rejects(configure('--target', 'codex', '--model', id), /compatible authorized/);
  }
  await assert.rejects(run(['configure', '--target', 'codex'], env,
    { fetch, log() {}, question: async prompt => prompt.startsWith('Base URL') ? '' : 'chat-only' }), /openai-response/);
  await assert.rejects(run(['configure', '--target', 'codex', '--yes'], env,
    { fetch: async () => { throw new Error('offline'); }, log() {} }), /access/);
  assert.deepEqual(await readdir(HOME), []);
});

test('undo cannot restore an old key onto a different login origin', async t => {
  const { root, configure, env } = await fixture(t);
  await mkdir(root);
  const credentials = path.join(root, 'credentials.json');
  await writeFile(credentials, JSON.stringify({ baseUrl: base, apiKey: 'previous' }));
  const result = await configure('--target', 'codex');
  const file = result.files.find(row => row.path.endsWith('config.toml')).path;
  const original = await readFile(file, 'utf8');
  const rotated = JSON.stringify({ baseUrl: 'https://other.example', apiKey: secret });
  await writeFile(credentials, rotated);
  await assert.rejects(undoChange(result.change_id, { env }), /conflict/);
  assert.equal(await readFile(file, 'utf8'), original);
  assert.equal(await readFile(credentials, 'utf8'), rotated);
});

test('a malformed last target aborts all writes, including backups and credentials', async t => {
  const { HOME, configure } = await fixture(t);
  const dir = path.join(HOME, '.workbuddy');
  await mkdir(dir);
  await writeFile(path.join(dir, 'models.json'), '{');
  await assert.rejects(configure('--target', 'codex,workbuddy'), /parse configuration/);
  assert.deepEqual(await readdir(HOME), ['.workbuddy']);
  assert.deepEqual(await readdir(dir), ['models.json']);
});

test('named profile is pinned even if environment credentials differ and a public catalog is unavailable', async t => {
  const { HOME, root, env } = await fixture(t);
  const profile = path.join(root, 'profiles', 'alpha');
  await mkdir(profile, { recursive: true });
  await writeFile(path.join(profile, 'credentials.json'), JSON.stringify({ baseUrl: base, apiKey: secret }));
  env.MODELSELL_BASE_URL = 'https://other.example';
  env.MODELSELL_API_KEY = 'unrelated-key';
  const count = [];
  await run(['configure', '--profile', 'Alpha', '--target', 'codex,crush,droid', '--yes'], env, {
    log() {}, fetch: async (url, options) => {
      count.push(url.origin);
      if (url.pathname === '/api/pricing') throw new Error('offline public catalog');
      return fetch(url, options);
    }
  });
  assert.deepEqual(count, [base, base]);
  const toml = TOML.parse(await readFile(path.join(HOME, '.codex/config.toml'), 'utf8'));
  assert.deepEqual(toml.model_providers.modelsell.auth.args.slice(-2), ['--profile', 'alpha']);
  const args = toml.model_providers.modelsell.auth.args;
  assert.equal(args[args.indexOf('--config-dir') + 1], root);
  const other = { ...env, MODELSELL_CONFIG_DIR: path.join(HOME, 'another login') };
  let token = '';
  assert.equal(await run(args.slice(args.indexOf('auth')), other, { stdout: { write: data => { token += data; } } }), 0);
  assert.equal(token.trim(), secret);
  for (const name of ['.config/crush/crushrc', '.factory/settings.json']) {
    assert.match(await readFile(path.join(HOME, name), 'utf8'), /--profile alpha/);
  }
  assert.equal((await readdir(root)).includes('credentials.json'), false);
});

test('undo merges unrelated edits in JSON, arrays, TOML, .env and crushrc', async t => {
  const { HOME, env, configure } = await fixture(t);
  const envFile = path.join(HOME, '.gemini/.env');
  await mkdir(path.dirname(envFile));
  await writeFile(envFile, '# initial comment\nGEMINI_MODEL=old\nexport CUSTOM="keep me"\n');
  const result = await configure('--target', 'workbuddy,codex,claude,gemini,crush');
  const wb = path.join(HOME, '.workbuddy/models.json'), cc = path.join(HOME, '.claude/settings.json');
  const codex = path.join(HOME, '.codex/config.toml'), crush = path.join(HOME, '.config/crush/crushrc');
  const existing = async file => JSON.parse(await readFile(file, 'utf8'));
  await writeFile(wb, JSON.stringify([...(await existing(wb)), { id: 'mine' }]));
  const settings = await existing(cc);
  settings.env.KEEP = 'custom';
  await writeFile(cc, JSON.stringify(settings));
  await writeFile(codex, 'theme = "dark"\n' + await readFile(codex, 'utf8'));
  await writeFile(envFile, await readFile(envFile, 'utf8') + '# new comment\nADD=42\n');
  await writeFile(crush, await readFile(crush, 'utf8') + 'mine\n');
  await undoChange(result.change_id, { env });
  assert.deepEqual(await existing(wb), [{ id: 'mine' }]);
  assert.deepEqual(await existing(cc), { env: { KEEP: 'custom' } });
  assert.deepEqual(TOML.parse(await readFile(codex, 'utf8')), { theme: 'dark' });
  assert.equal(await readFile(envFile, 'utf8'), '# initial comment\nGEMINI_MODEL=old\nexport CUSTOM="keep me"\n# new comment\nADD=42\n');
  assert.equal((await readFile(crush, 'utf8')).trim(), 'mine');
});

test('undo stops at a managed-field conflict before touching any target', async t => {
  const { HOME, env, configure } = await fixture(t);
  const result = await configure('--target', 'codex,claude');
  const file = path.join(HOME, '.claude/settings.json');
  const data = JSON.parse(await readFile(file, 'utf8'));
  data.model = 'manually-changed';
  await writeFile(file, JSON.stringify(data));
  await assert.rejects(undoChange(result.change_id, { env }), /conflict/);
  assert.equal(await readFile(file, 'utf8'), JSON.stringify(data));
  assert.ok((await stat(path.join(HOME, '.codex/config.toml'))).isFile());
});

test('changed files are rechecked during apply and previous writes roll back', async t => {
  const { HOME, root } = await fixture(t);
  const files = new ChangeSet(root), first = path.join(HOME, 'first.json'), last = path.join(HOME, 'last.json');
  await writeFile(first, '{"user":"original"}');
  await files.stage(first, '{"user":"updated"}');
  await files.stage(last, '{"user":"new"}');
  await writeFile(last, '{"user":"concurrent"}');
  await assert.rejects(files.finish(), /conflict/);
  assert.equal(await readFile(first, 'utf8'), '{"user":"original"}');
  assert.equal(await readFile(last, 'utf8'), '{"user":"concurrent"}');
  if (process.platform !== 'win32') {
    const link = path.join(HOME, 'symlink.json');
    await symlink(first, link);
    await assert.rejects(files.stage(link, '{}'), /safely read/);
  }
});

test('automatic MCP previews reflect conflicts and installs can be undone for all three clients', async t => {
  for (const target of ['workbuddy', 'codex', 'claude']) {
    const { env, HOME } = await fixture(t);
    const flags = { install: true, 'read-only': true, profile: 'alpha' };
    const preview = await agentSetup(target, { ...flags, 'dry-run': true }, env, HOME, assert.fail);
    assert.equal(preview.would_change, true);
    assert.deepEqual(await readdir(HOME), []);
    const done = await agentSetup(target, flags, env, HOME, async (bin, args) => {
      assert.equal(bin, target);
      const entry = { command: 'modelsell', args: args.slice(5) };
      if (target === 'codex') {
        await mkdir(path.dirname(preview.file));
        await writeFile(preview.file, TOML.stringify({ mcp_servers: { modelsell: entry } }));
      } else {
        const project = { mcpServers: { modelsell: entry }, trust: true };
        await writeFile(preview.file, JSON.stringify({ projects: { [HOME]: project } }));
      }
    });
    assert.ok(done.change_id);
    const state = await inspectRegistration(target, env, HOME);
    assert.equal(state.status, 'registered');
    assert.equal(state.read_only, true);
    assert.equal(state.profile, 'alpha');
    const collision = await agentSetup(target, { install: true, 'dry-run': true }, env, HOME, assert.fail);
    assert.equal(collision.conflict, true);
    assert.equal(collision.would_change, false);
    await undoChange(done.change_id, { env });
    assert.equal((await inspectRegistration(target, env, HOME)).status, 'missing');
    if (target === 'claude') {
      const data = JSON.parse(await readFile(preview.file, 'utf8'));
      assert.equal(data.projects[HOME].trust, true);
    }
  }
});

test('multi-protocol clients can select a scoped Responses-only model without leaking it to chat-only clients', async t => {
  const { HOME, env } = await fixture(t);
  const catalogs = {
    'gpt-10': { category: 'text', endpoints: ['openai-response'], rates: [], capabilities: ['tools'] },
    'chat-only': { category: 'text', endpoints: ['openai'], rates: [], capabilities: ['tools'] }
  };
  await run(['configure', '--target', 'openclaw,workbuddy,droid,qwen,kimi', '--yes'], env, {
    fetch: (url, options) => url.pathname === '/v1/models'
      ? Response.json({ data: Object.keys(catalogs).map(id => ({ id })), agent_catalog: catalogs }) : fetch(url, options),
    log() {}
  });
  const openclaw = JSON.parse(await readFile(path.join(HOME, '.openclaw/openclaw.json'), 'utf8'));
  assert.equal(openclaw.agents.defaults.model.primary, 'modelsell-responses/gpt-10');
  const workbuddy = JSON.parse(await readFile(path.join(HOME, '.workbuddy/models.json'), 'utf8'));
  assert.deepEqual(workbuddy.map(m => m.id), ['chat-only']);
});

test('JSON argument errors do not echo a misplaced secret', async t => {
  const { env } = await fixture(t);
  let output;
  const code = await run(['configure', '--dry-run', '--json', secret], env, { log: line => { output = line; } });
  assert.equal(code, 1);
  assert.ok(JSON.parse(output).error.message);
  assert.ok(!output.includes(secret));
});
