import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { runAPI } from '../src/api-cli.js';

const origin = 'https://modelsell.com';
const device = '/api/integrations/mcp/device';
const grant = { access_token: 'secret-authorization', token_type: 'Bearer', scope: 'models.read', expires_in: 3599, client_id: 'ms_device_test' };
const start = { user_code: 'ABCDE-23456', device_code: 'secret-device', verification_uri: origin + '/activate', expires_in: 600, interval: 5 };
const paid = 'models.read models.run';
const error = code => Response.json({ error: code }, { status: 400 });
const rpc = result => Response.json({ id: 1, jsonrpc: '2.0', result: { structuredContent: result } });
const runArgs = ['demo', '--endpoint', 'openai-response', '-p', '@literal', '--max-tokens', '12'];
const approved = [...runArgs, '--preview-id', 'one-use', '--confirm'];

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'modelsell-device-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'device.json');
  await writeFile(path.join(dir, 'credentials.json'), '{"apiKey":"api-key-private","baseUrl":"https://private.invalid"}');
  await writeFile(path.join(dir, 'modelsell.json'), 'invalid project');
  const env = { MODELSELL_CONFIG_DIR: dir, MODELSELL_BASE_URL: 'https://untrusted.invalid', MODELSELL_API_KEY: 'env-key-private' };
  let clock = 1700000000000;
  const calls = [], actions = [], delays = [];
  const fetch = async (url, init) => {
    calls.push({ url, ...init });
    const next = actions.shift();
    if (typeof next === 'function') return next(init);
    return next instanceof Response ? next : Response.json(next);
  };
  const run = async (...args) => {
    let out = '', err = '';
    const code = await runAPI([...args, '--json'], env, {
      cwd: dir, fetch, now: () => clock, sleep: async delay => { delays.push(delay); clock += delay; },
      stdout: { write: text => { out += text; } }, stderr: { write: text => { err += text; } }
    });
    assert.doesNotMatch(out + err, /secret-authorization|secret-device|env-key-private|api-key-private/);
    const data = JSON.parse(out);
    assert.equal(code, data.error ? 1 : 0);
    return data;
  };
  const login = async (scope = 'models.read') => {
    actions.push(start, { ...grant, scope });
    assert.equal((await run('auth', 'register', '--agent', ...(scope === paid ? ['--allow-run'] : []))).status, 'pending_claim');
    assert.equal((await run('auth', 'login', '--device', '--wait')).scope, scope);
  };
  t.after(() => {
    for (const request of calls) {
      assert.ok(request.url.startsWith(origin + '/'));
      assert.equal(request.headers.Origin, origin);
      assert.equal(request.redirect, 'error');
      assert.equal(request.credentials, 'omit');
      assert.equal(request.method, 'POST');
      assert.equal(request.headers.Authorization, request.url === origin + '/mcp' ? 'Bearer ' + grant.access_token : undefined);
      assert.doesNotMatch(JSON.stringify(request), /env-key-private|api-key-private|private.invalid/);
    }
    assert.equal(actions.length, 0);
  });
  return { run, file, calls, actions, delays, login, dir, env, tick: ms => { clock += ms; } };
}

test('read-only authorization is resumable, honors polling backoff and never exposes device or bearer credentials', async t => {
  const { run, actions, file, calls, delays, dir } = await fixture(t);
  actions.push(start, error('authorization_pending'), error('slow_down'), grant);
  const first = await run('auth', 'register', '--agent', '--name', '小助手');
  assert.equal(first.next, 'modelsell auth login --device --wait --profile default');
  assert.equal(first.user_code, start.user_code);
  assert.equal(first.authenticated, false);
  assert.equal(first.verification_uri, start.verification_uri);
  assert.equal((await run('auth', 'login', '--device')).status, 'pending_claim');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, origin + device);
  assert.deepEqual(JSON.parse(calls[0].body), { client_name: '小助手', scope: 'models.read' });
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await run('auth', 'login', '--device', '--wait')).authenticated, true);
  assert.deepEqual(delays, [5000, 5000, 10000]);
  for (const request of calls.slice(1)) {
    assert.deepEqual(JSON.parse(request.body), { device_code: start.device_code });
    assert.equal(request.url, origin + device + '/token');
  }
  const stored = await readFile(file, 'utf8');
  assert.ok(stored.includes(grant.access_token));
  assert.ok(!stored.includes(start.device_code));
  assert.equal((await run('auth', 'login', '--device')).status, 'authorized');
  assert.ok((await run('auth', 'register', '--agent')).error);
  assert.ok((await run('device', 'run', ...approved)).error);
  assert.ok((await run('device', 'task', 'task-1', '--endpoint', 'video')).error);
  assert.ok((await run('receipt', 'x')).error);
  assert.equal(calls.length, 4);

  actions.push(rpc({ scope: 'models.read', authenticated: true }), rpc({ remaining_quota: 0 }), rpc({ submit: false }));
  assert.equal((await run('auth', 'permissions')).scope, 'models.read');
  assert.equal((await run('budget')).remaining_quota, 0);
  assert.equal((await run('device', 'preview', ...runArgs)).submit, false);
  assert.deepEqual(calls.slice(-3).map(r => JSON.parse(r.body).params.name), ['modelsell_status', 'modelsell_get_balance', 'modelsell_run_model']);
  assert.deepEqual(JSON.parse(calls.at(-1).body).params.arguments,
    { model: 'demo', prompt: '@literal', endpoint: 'openai-response', max_tokens: 12, dry_run: true });
  actions.push(new Response('secret-authorization', { status: 503 }));
  assert.equal((await run('auth', 'revoke')).error.status, 503);
  assert.equal(await readFile(file, 'utf8'), stored);
  for (const response of [
    Response.json({ error: 'secret-authorization' }),
    new Response('<html>Sign in</html>'),
    new Response(null, { status: 202 })
  ]) {
    actions.push(response);
    const failure = await run('auth', 'revoke');
    assert.equal(failure.error?.code, 'revocation_unconfirmed');
    assert.equal(await readFile(file, 'utf8'), stored);
  }
  actions.push(new Response(null));
  assert.equal((await run('auth', 'revoke')).status, 'revoked');
  assert.equal(calls.at(-1).url, origin + '/api/integrations/mcp/revoke');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(calls.at(-1).body)), { token: grant.access_token, client_id: grant.client_id });
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  assert.equal((await run('auth', 'revoke')).status, 'no_grant');
  assert.equal(JSON.parse(await readFile(path.join(dir, 'credentials.json'), 'utf8')).apiKey, 'api-key-private');
});

test('paid grant supports model queries and requires explicit preview confirmation, no retry on network ambiguity', async t => {
  const { run, actions, login, calls } = await fixture(t);
  await login(paid);
  assert.equal(JSON.parse(calls[0].body).scope, paid);
  for (const args of [
    ['device', 'run', ...runArgs, '--confirm'], ['device', 'run', ...runArgs, '--preview-id', 'one-use'],
    ['device', 'run', ...approved, '--dry-run'], ['device', 'preview', ...approved],
    ['device', 'run', ...approved, '--budget-usd', '0'], ['device', 'run', ...approved, '--confirm'],
    ['auth', 'token', '--device'], ['device', 'models', '--base-url', 'https://elsewhere.invalid']
  ]) assert.ok((await run(...args)).error);
  assert.equal(calls.length, 2);
  actions.push(rpc({ models: ['demo'] }), rpc({ model: { id: 'demo' } }), rpc({ estimated_usd: null }));
  assert.deepEqual((await run('device', 'models', '--limit', '5', '--offset', '1')).models, ['demo']);
  assert.equal((await run('device', 'describe', 'demo')).model.id, 'demo');
  assert.equal((await run('device', 'estimate', 'demo', '--input-tokens', '0', '--output-tokens', '2')).estimated_usd, null);
  assert.deepEqual(JSON.parse(calls.at(-1).body).params.arguments, { model: 'demo', input_tokens: 0, output_tokens: 2 });
  actions.push(rpc({ submit: false, preview_id: 'one-use', submission_id: 'submission1' }), () => { throw new Error('secret-authorization'); });
  const preview = await run('device', 'preview', ...runArgs);
  const result = await run('device', 'run', ...approved);
  assert.equal(result.error.code, 'submission_unconfirmed');
  assert.match(result.error.message, /modelsell receipt SUBMISSION_ID --profile default/);
  assert.equal(result.error.retryable, false);
  assert.equal(calls.length, 7);
  assert.deepEqual(JSON.parse(calls.at(-1).body).params.arguments, { model: 'demo', endpoint: 'openai-response',
    prompt: '@literal', max_tokens: 12, dry_run: false, preview_id: preview.preview_id });
  actions.push(rpc({ state: 'pending', charged_usd: null }), rpc({ result: { status: 'running' } }));
  assert.equal((await run('receipt', preview.submission_id)).charged_usd, null);
  assert.deepEqual(JSON.parse(calls.at(-1).body).params, { name: 'modelsell_receipt', arguments: { request_id: 'submission1' } });
  assert.equal((await run('device', 'task', 'TASK', '--endpoint', 'video')).result.status, 'running');
  assert.deepEqual(JSON.parse(calls.at(-1).body).params, { name: 'modelsell_get_task', arguments: { task_id: 'TASK', endpoint: 'video' } });
});

test('denial, server expiry, local expiry and scope escalation do not retain a usable credential', async t => {
  const { run, actions, file, tick, calls } = await fixture(t);
  for (const reason of ['access_denied', 'expired_token']) {
    actions.push(start, error(reason));
    assert.equal((await run('auth', 'login', '--device', '--wait')).error.code, reason);
    await assert.rejects(readFile(file), { code: 'ENOENT' });
  }
  actions.push(start);
  await run('auth', 'register', '--agent');
  tick(601000);
  assert.equal((await run('auth', 'login', '--device')).error.code, 'expired_token');
  assert.equal(calls.length, 5);
  actions.push(start, { ...grant, scope: paid }, new Response(null));
  assert.ok((await run('auth', 'login', '--device', '--wait')).error);
  assert.equal(calls.at(-1).url, origin + '/api/integrations/mcp/revoke');
  assert.equal((await run('auth', 'revoke')).status, 'pending_discarded_locally');
  await assert.rejects(readFile(file), { code: 'ENOENT' });
});

test('verification origin, profile and RPC responses remain isolated, offline sandbox never sends a request', async t => {
  const { run, actions, file, calls, tick } = await fixture(t);
  const simulation = await run('sandbox', 'anything', '-p', '@literal');
  assert.equal(simulation.submit, false);
  assert.equal(simulation.request.path, '/v1/chat/completions');
  assert.deepEqual(simulation.request.body.messages, [{ role: 'user', content: '@literal' }]);
  assert.equal((await run('sandbox', '--endpoint', 'image-generation')).request.path, '/v1/images/generations');
  assert.ok((await run('sandbox', '--endpoint', 'constructor')).error);
  assert.ok((await run('auth', 'register', '--agent', '--name', 'bad/name')).error);
  assert.equal(calls.length, 0);
  actions.push({ ...start, verification_uri: 'https://elsewhere.invalid/activate' });
  assert.ok((await run('auth', 'register', '--agent')).error);
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  actions.push(start, grant);
  assert.equal((await run('auth', 'login', '--device', '--wait', '--profile', 'alice')).status, 'authorized');
  assert.ok((await run('budget', '--profile', 'bob')).error);
  assert.ok((await run('budget')).error);
  actions.push(rpc({ text: grant.access_token }), Response.json({ id: 1, jsonrpc: '2.0', result: { isError: true, content: ['secret-authorization'] } }));
  assert.ok((await run('budget', '--profile', 'alice')).error);
  assert.ok((await run('auth', 'permissions', '--profile', 'alice')).error);
  tick(3600000);
  assert.equal((await run('budget', '--profile', 'alice')).error.code, 'expired_token');
  assert.equal(calls.length, 5);
});

test('device follow-ups pin the resolved profile even after switching accounts', async t => {
  const { run, env, actions, calls, file, login } = await fixture(t);
  await login(paid);
  const original = await readFile(file, 'utf8');
  env.MODELSELL_PROFILE = 'Default';
  actions.push(start);
  const pending = await run('auth', 'register', '--agent', '--profile', 'Robot_1');
  const next = 'modelsell auth login --device --wait --profile robot_1';
  assert.equal(pending.next, next);
  env.MODELSELL_PROFILE = 'ROBOT_1';
  assert.equal((await run('auth', 'login', '--device')).next, next);
  assert.ok((await run('budget')).error.message.includes(next));
  const conflict = await run('auth', 'register', '--agent', '--name', 'Another');
  const discard = 'modelsell auth revoke --profile robot_1';
  assert.ok(conflict.error.message.includes(discard));

  // The active selection may change between receiving and running a hint.
  delete env.MODELSELL_PROFILE;
  const resume = command => run(...command.split(' ').slice(1));
  assert.equal((await resume(discard)).status, 'pending_discarded_locally');
  assert.equal(calls.length, 3);
  assert.equal(await readFile(file, 'utf8'), original);
  actions.push(start);
  await run('auth', 'register', '--agent', '--profile', 'robot_1');
  assert.equal((await run('profile', 'use', 'robot_1')).active, 'robot_1');
  const selected = await run('auth', 'login', '--device');
  assert.equal(selected.next, next);
  assert.equal((await run('profile', 'use', 'default')).active, 'default');
  actions.push({ ...grant, client_id: 'ms_device_robot' });
  const authorized = await resume(selected.next);
  assert.equal(authorized.status, 'authorized');
  assert.equal(authorized.scope, 'models.read');
  assert.ok((await run('auth', 'register', '--agent', '--profile', 'robot_1')).error.message.includes(discard));
  actions.push(new Response(null));
  assert.equal((await resume(discard)).status, 'revoked');
  assert.equal(new URLSearchParams(calls.at(-1).body).get('client_id'), 'ms_device_robot');
  const missing = (await run('budget', '--profile', 'missing')).error.message;
  assert.match(missing, /auth register --agent --profile missing/);
  assert.match(missing, /auth login --device --wait --profile missing/);
  assert.equal(await readFile(file, 'utf8'), original);
});

test('profiles expose local device state only, including named profiles without API keys', async t => {
  const { run, actions, dir, tick, calls } = await fixture(t);
  actions.push(start, grant);
  await run('auth', 'register', '--agent', '--name', 'Private Name', '--profile', 'robot');
  const pending = await run('profile', 'list');
  assert.deepEqual(pending.profiles.find(row => row.profile === 'robot'),
    { profile: 'robot', configured: false, base_url: null, device_status: 'pending_claim' });
  assert.doesNotMatch(JSON.stringify(pending), /ABCDE-23456|Private Name|ms_device_test/);
  assert.match((await run('profile', 'remove', 'robot')).error.message, /modelsell auth revoke --profile robot/);
  assert.equal((await run('auth', 'login', '--device', '--wait', '--profile', 'robot')).status, 'authorized');
  assert.equal((await run('profile', 'use', 'robot')).device_status, 'saved');
  const current = await run('profile', 'current');
  assert.equal(current.profile, 'robot');
  assert.equal(current.configured, false);
  assert.equal(current.device_status, 'saved');
  assert.doesNotMatch(JSON.stringify(current), /ABCDE-23456|Private Name|ms_device_test/);
  await run('profile', 'use', 'default');
  const file = path.join(dir, 'profiles', 'robot', 'credentials.json');
  const credential = JSON.stringify({ baseUrl: 'https://example.invalid', apiKey: 'api-key-private' });
  await writeFile(file, credential);
  assert.match((await run('profile', 'remove', 'robot')).error.message, /modelsell auth revoke --profile robot/);
  assert.equal(await readFile(file, 'utf8'), credential);
  assert.equal((await run('logout', '--profile', 'robot')).stored_credentials_removed, true);
  const afterLogout = (await run('profile', 'list')).profiles.find(row => row.profile === 'robot');
  assert.equal(afterLogout.device_status, 'saved');
  assert.equal(afterLogout.configured, false);
  tick(3600000);
  assert.equal((await run('profile', 'list')).profiles.find(row => row.profile === 'robot').device_status, 'expired');
  assert.equal(calls.length, 2);
  actions.push(new Response(null));
  assert.equal((await run('auth', 'revoke', '--profile', 'robot')).status, 'revoked');
  assert.equal((await run('profile', 'list')).profiles.some(row => row.profile === 'robot'), false);
});

test('profile removal preserves both credentials until the device is revoked', async t => {
  const { run, actions, dir } = await fixture(t);
  actions.push(start, grant);
  await run('auth', 'login', '--device', '--wait', '--profile', 'combined');
  const file = path.join(dir, 'profiles', 'combined', 'credentials.json');
  await writeFile(file, JSON.stringify({ baseUrl: 'https://example.invalid', apiKey: 'api-key-private' }));
  assert.match((await run('profile', 'remove', 'combined')).error.message, /modelsell auth revoke --profile combined/);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).apiKey, 'api-key-private');
  actions.push(new Response(null));
  assert.equal((await run('auth', 'revoke', '--profile', 'combined')).status, 'revoked');
  assert.equal((await run('profile', 'remove', 'combined')).removed, 'combined');
  await assert.rejects(readFile(file), { code: 'ENOENT' });
});
