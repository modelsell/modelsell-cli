import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import TOML from '@iarna/toml';
import { run } from '../src/cli.js';
import { applyConfiguration, DEFAULT_TARGETS } from '../src/config-writer.js';
import { ChangeSet, parseConfig } from '../src/api/changes.js';
import { stageAgentSwitch } from '../src/agent-network.js';
import { saveJSON } from '../src/api/config.js';

const west = 'https://api.modelsell.cc', hk = 'https://api-hk.modelsell.cc';
const secret = 'team-secret-for-tests';
const read = file => readFile(file, 'utf8');
const snapshot = async files => new Map(await Promise.all([...new Set(files)].map(async file => [file, await read(file)])));
const semantic = (file, text) => ['.env', 'crushrc'].includes(path.basename(file)) ? text : parseConfig(file, text);

async function fixture(t, account = 'team') {
  const HOME = await mkdtemp(path.join(os.tmpdir(), 'ms-switch-'));
  t.after(() => rm(HOME, { recursive: true, force: true }));
  const root = path.join(HOME, "team's private config");
  const env = { HOME, MODELSELL_CONFIG_DIR: root, MODELSELL_API_KEY: 'ambient-secret', MODELSELL_PROFILE: 'other',
    CODEX_HOME: path.join(HOME, 'Codex files'), CLAUDE_CONFIG_DIR: path.join(HOME, 'Claude files'),
    XDG_CONFIG_HOME: path.join(HOME, 'XDG files'), WORKBUDDY_CONFIG_DIR: path.join(HOME, 'Work Buddy'),
    CODEBUDDY_CONFIG_DIR: path.join(HOME, 'Code Buddy') };
  const directory = profile => profile === 'default' ? root : path.join(root, 'profiles', profile);
  const credentials = path.join(directory(account), 'credentials.json');
  await saveJSON(credentials, { apiKey: secret, baseUrl: west });
  async function configure(targets = DEFAULT_TARGETS, profile = account, apiKey = secret, baseUrl = west) {
    const configDir = directory(profile);
    const authCommand = { command: '/opt/Model Sell/bin/node', args: ["/opt/Model Sell's CLI/modelsell.js"] };
    const models = Object.fromEntries(targets.map(id => [id, id + '-chosen-by-user']));
    const result = await applyConfiguration({ homeDir: HOME, env, rootDir: root, configDir, profile,
      apiKey, baseUrl, targets, authCommand, models });
    return result.targets.flatMap(target => target.files);
  }
  async function invoke(args, reject = false) {
    let output = '';
    const stream = { write(s) { output += s; } };
    const requests = [];
    const code = await run([...args, '--json'], env, {
      cwd: HOME, stdout: stream, stderr: stream, fetch: async (url, init) => {
        requests.push([url.href, init.method, init.headers.Authorization, init.redirect]);
        return reject ? Response.json({ error: { message: secret } }, { status: 401 }) : Response.json({ data: [] });
      }
    });
    assert.doesNotMatch(output, /secret/);
    const data = JSON.parse(output);
    if (args[0] === 'undo') assert.deepEqual(requests, []);
    else if (!code) assert.deepEqual(requests, [[args[args.indexOf('--base-url') + 1] + '/v1/models', 'GET', 'Bearer ' + secret, 'error']]);
    return { code, data };
  }
  const use = (from = west, to = hk, reject = false) => invoke(['network', 'use', '--profile', account,
    '--base-url', to, '--from-url', from, '--yes'], reject);
  return { HOME, env, root, credentials, configure, invoke, use };
}

test('network use moves all eleven configured agents and their helpers together, with one undo and repeatable switches', async t => {
  const { HOME, root, credentials, configure, invoke, use } = await fixture(t);
  const jsonc = path.join(HOME, '.config/opencode/opencode.jsonc');
  await mkdir(path.dirname(jsonc), { recursive: true });
  await writeFile(jsonc, '{"theme":"dark","provider":{"mine":{"options":{"baseURL":"https://example.org/v1"}}}}');
  const files = [...await configure(), credentials];
  await writeFile(jsonc, '// my OpenCode settings\n' + (await read(jsonc)).replace(/}\s*$/, ',\n}\n'));
  for (const file of files.filter(f => ['.env', 'crushrc'].includes(path.basename(f)))) {
    await writeFile(file, '# custom start\n' + await read(file) + '# custom end\n');
  }
  const original = await snapshot(files);
  async function verify(origin) {
    for (const [file, before] of original) {
      const expected = before.replaceAll(west, origin);
      assert.deepEqual(semantic(file, await read(file)), semantic(file, expected), path.relative(HOME, file));
    }
    assert.match(await read(jsonc), /my OpenCode settings/);
  }
  async function move(from, to) {
    const { code, data } = await use(from, to);
    assert.equal(code, 0, data.error?.message);
    assert.deepEqual([...data.updated_agents].sort(), [...DEFAULT_TARGETS].sort());
    assert.ok(data.change_id);
    assert.doesNotMatch(await read(path.join(root, 'changes', data.change_id + '.json')), /secret/);
    await verify(to);
    return data.change_id;
  }
  const change = await move(west, hk);
  assert.equal((await invoke(['undo', change])).code, 0);
  assert.deepEqual(await snapshot(files), original);
  await move(west, hk);
  await move(hk, west);
});

test('network use leaves other logins, custom origins, unmanaged values and missing agents alone', async t => {
  const { HOME, credentials, configure, use } = await fixture(t);
  const mine = await configure(['gemini', 'workbuddy']);
  const others = [...await configure(['codex', 'crush', 'droid', 'claude'], 'other', 'other-secret'),
    ...await configure(['qwen', 'kimi'], 'custom', secret, 'https://custom.example')];
  const buddy = mine.find(f => f.endsWith('models.json')), envFile = mine.find(f => f.endsWith('.env'));
  const rows = JSON.parse(await read(buddy));
  const untouched = [{ ...rows[0], id: 'another-account', apiKey: 'other-secret' },
    { ...rows[0], id: 'custom', url: west + '/custom/v1/chat/completions' }];
  await writeFile(buddy, JSON.stringify([...rows, ...untouched]));
  await writeFile(envFile, await read(envFile) + 'export UNRELATED_URL=' + west + '\n');
  const before = await snapshot(others);
  const directories = await readdir(HOME);
  const { code, data } = await use();
  assert.equal(code, 0, data.error?.message);
  assert.deepEqual([...data.updated_agents].sort(), ['gemini', 'workbuddy']);
  assert.equal(JSON.parse(await read(credentials)).baseUrl, hk);
  assert.deepEqual(JSON.parse(await read(buddy)), [...rows.map(r => ({ ...r, url: hk + '/v1/chat/completions' })), ...untouched]);
  assert.ok((await read(envFile)).includes('export UNRELATED_URL=' + west + '\n'));
  assert.deepEqual(await snapshot(others), before);
  assert.deepEqual(await readdir(HOME), directories);
});

test('rejected validation leaves every agent and the login intact', async t => {
  const { credentials, configure, use } = await fixture(t);
  const files = [...await configure(), credentials];
  const before = await snapshot(files);
  assert.equal((await use(west, hk, true)).code, 1);
  assert.deepEqual(await snapshot(files), before);
});

test('a profile named auth still switches each token helper and its corresponding endpoint', async t => {
  const { configure, use } = await fixture(t, 'auth');
  const targets = ['codex', 'crush', 'droid'];
  const before = await snapshot(await configure(targets));
  const { code, data } = await use();
  assert.equal(code, 0, data.error?.message);
  assert.deepEqual([...data.updated_agents].sort(), targets);
  for (const [file, original] of before) {
    assert.deepEqual(semantic(file, await read(file)), semantic(file, original.replaceAll(west, hk)));
  }
});

test('a conflicting credential lock leaves no private backups or receipts from the failed switch', async t => {
  const { credentials, root, configure, use } = await fixture(t);
  const files = [...await configure(), credentials];
  const before = await snapshot(files);
  await writeFile(credentials + '.lock', String(process.pid), { flag: 'wx' });
  const dirs = new Set([path.join(root, 'changes'), ...files.map(file => path.dirname(file))]);
  const listing = () => Promise.all([...dirs].map(async dir => (await readdir(dir)).sort()));
  const initial = await listing();
  assert.equal((await use()).code, 1);
  assert.deepEqual(await snapshot(files), before);
  assert.deepEqual(await listing(), initial);
});

test('default profile retains comments, unrelated identical URLs and later edits when undo is stale', async t => {
  const { configure, credentials, use, invoke } = await fixture(t, 'default');
  const [codex] = await configure(['codex']);
  const [claude] = await configure(['claude']);
  const original = await read(codex);
  const extra = '\n# Keep ' + west + '\n[model_providers.other]\nbase_url = "' + west + '/v1"\n';
  await writeFile(codex, original + extra);
  const { code, data } = await use();
  assert.equal(code, 0);
  assert.equal(await read(codex), original.replaceAll(west, hk) + extra);
  assert.equal((await invoke(['undo', data.change_id, '--dry-run'])).code, 0);
  await saveJSON(credentials, { apiKey: 'new-secret', baseUrl: hk });
  const current = await snapshot([credentials, codex, claude]);
  assert.equal((await invoke(['undo', data.change_id])).code, 1);
  assert.deepEqual(await snapshot(current.keys()), current);
});

test('a newly configured agent between scan and commit prevents a split switch', async t => {
  const { env, root, configure, credentials } = await fixture(t);
  const changes = new ChangeSet(root);
  await changes.stage(credentials, JSON.stringify({ apiKey: secret, baseUrl: hk }), true);
  assert.deepEqual(await stageAgentSwitch(changes, env, { profile: 'team', apiKey: secret, baseUrl: west, next: hk }), []);
  const before = await snapshot(await configure(['codex']));
  await assert.rejects(changes.finish(false, { nodeSwitch: true }), /conflict/);
  assert.deepEqual(await snapshot(before.keys()), before);
});

test('a concurrent edit during a switch rolls back earlier files and preserves the user edit', async t => {
  const { env, root, configure, credentials } = await fixture(t);
  const files = await configure(['codex', 'claude', 'gemini']);
  const changes = new ChangeSet(root);
  await changes.stage(credentials, JSON.stringify({ apiKey: secret, baseUrl: hk }), true);
  const targets = await stageAgentSwitch(changes, env, { profile: 'team', apiKey: secret, baseUrl: west, next: hk });
  assert.deepEqual(targets, ['codex', 'claude', 'gemini']);
  const last = files.find(file => file.endsWith('.env'));
  await writeFile(last, await read(last) + '# edited during switch\n');
  const current = await snapshot(files);
  const dirs = new Set([path.join(root, 'changes'), ...files.map(file => path.dirname(file))]);
  const listing = () => Promise.all([...dirs].map(async dir => (await readdir(dir)).sort()));
  const prior = await listing();
  await assert.rejects(changes.finish(false, { nodeSwitch: true }), /conflict/);
  assert.deepEqual(await snapshot(files), current);
  assert.deepEqual(await listing(), prior);
});

test('undo stops when a new Agent depends on the switched endpoint', async t => {
  const { credentials, configure, invoke, use } = await fixture(t);
  const [claude] = await configure(['claude']);
  const { data } = await use();
  const [codex] = await configure(['codex'], 'team', secret, hk);
  const before = await snapshot([credentials, claude, codex]);
  for (const flags of [['--dry-run'], []]) {
    const result = await invoke(['undo', data.change_id, ...flags]);
    assert.equal(result.code, 1);
    assert.match(result.data.error.message, /新增了 Agent/);
    assert.deepEqual(await snapshot(before.keys()), before);
  }
  assert.deepEqual((await use(hk, west)).data.updated_agents.sort(), ['claude', 'codex']);
});

test('relative CLI config roots yield a reversible switch', async t => {
  const { env, root, credentials, configure, invoke, use } = await fixture(t);
  const [claude] = await configure(['claude']);
  const before = await snapshot([credentials, claude]);
  env.MODELSELL_CONFIG_DIR = path.relative(process.cwd(), root);
  const { code, data } = await use();
  assert.equal(code, 0);
  assert.equal((await invoke(['undo', data.change_id])).code, 0);
  assert.deepEqual(await snapshot(before.keys()), before);
});

test('legacy helpers track the active profile and skip ambiguous shell overrides', async t => {
  const { env, root, configure, use, credentials } = await fixture(t, 'default');
  const files = (await configure(['codex', 'crush', 'droid'])).filter(file => file !== credentials);
  for (const file of files) {
    let text = await read(file);
    if (file.endsWith('.toml')) {
      const data = parseConfig(file, text);
      const args = data.model_providers.modelsell.auth.args;
      data.model_providers.modelsell.auth.args = [...args.slice(0, args.indexOf('--config-dir')), '--base-url', west];
      text = TOML.stringify(data);
    } else {
      text = text.replaceAll(/auth token --config-dir .*? --base-url /g, 'auth token --base-url ').replaceAll(' --profile default', '');
    }
    assert.doesNotMatch(text, /--profile|--config-dir/);
    await writeFile(file, text);
  }
  const before = await snapshot(files);
  delete env.MODELSELL_API_KEY;
  delete env.MODELSELL_PROFILE;
  await saveJSON(path.join(root, 'active-profile.json'), { profile: 'team' });
  await saveJSON(path.join(root, 'profiles/team/credentials.json'), { apiKey: 'other-secret', baseUrl: west });
  assert.deepEqual((await use()).data.updated_agents, []);
  assert.deepEqual(await snapshot(files), before);
  await saveJSON(path.join(root, 'active-profile.json'), { profile: 'default' });
  env.MODELSELL_PROFILE = 'team';
  assert.deepEqual((await use(hk, west)).data.updated_agents, []);
  assert.deepEqual((await use()).data.updated_agents, []);
  assert.deepEqual(await snapshot(files), before);
  await use(hk, west);
  delete env.MODELSELL_PROFILE;
  assert.deepEqual((await use()).data.updated_agents.sort(), ['codex', 'crush', 'droid']);
});

for (const signal of ['SIGTERM', 'SIGKILL']) {
  test('interruption after the first agent rename: ' + signal, { skip: process.platform === 'win32' }, async t => {
    const { env, credentials, configure, use } = await fixture(t);
    const files = await configure(['codex', 'claude']);
    const before = await snapshot([...files, credentials]);
    // Signal only a child operating on a private HOME. Hook the actual first
    // Agent rename so the test never depends on filesystem polling or timing.
    const { spawnSync } = await import('node:child_process');
    const source = [
      "import fs from 'node:fs/promises';",
      "import { syncBuiltinESMExports } from 'node:module';",
      "import { switchNode } from " + JSON.stringify(new URL('../src/api/network.js', import.meta.url).href) + ";",
      "const rename = fs.rename; let sent = false;",
      "fs.rename = async (from, to) => {",
      "  await rename(from, to);",
      "  if (sent || !to.endsWith('config.toml')) return;",
      "  sent = true; process.kill(process.pid, process.env.TEST_SIGNAL);",
      "  await new Promise(resolve => setTimeout(resolve, 20));",
      "};",
      "syncBuiltinESMExports();",
      "await switchNode(process.env, { profile: 'team', 'base-url': '" + hk + "', yes: true },",
      "  { timeout: 1000, fetch: async () => Response.json({ data: [] }) });",
      "if (!sent) process.exitCode = 2;"
    ].join('\n');
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', source],
      { env: { ...env, TEST_SIGNAL: signal }, encoding: 'utf8', timeout: 10000 });
    if (signal === 'SIGKILL') {
      assert.equal(result.signal, signal, result.stderr);
      assert.match(await read(files[0]), /api-hk/);
      assert.equal(await read(credentials), before.get(credentials));
      const restored = await use();
      assert.equal(restored.code, 1);
      assert.match(restored.data.error.message, /已恢复/);
      assert.deepEqual(await snapshot(before.keys()), before);
      assert.equal((await use()).code, 0);
    } else {
      assert.equal(result.status, 0, result.stderr);
    }
    for (const [file, original] of before) assert.equal(await read(file), original.replaceAll(west, hk));
    for (const ending of ['.lock', '.switching']) await assert.rejects(read(credentials + ending), { code: 'ENOENT' });
  });
}
