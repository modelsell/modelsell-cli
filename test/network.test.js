import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { run } from '../src/cli.js';
import { saveJSON, DEFAULT_BASE_URL } from '../src/api/config.js';

const urls = ['https://api.modelsell.cc', 'https://api-cn2.modelsell.cc', 'https://api-hk.modelsell.cc',
  'https://api.modelsp.com', 'https://api.lovtokens.com'];
const response = (body, status = 200) => new Response(JSON.stringify(body), { status });
const saved = { baseUrl: urls[0], apiKey: 'saved-secret', note: 'preserve' };
const use = ['use', '--profile', 'Team', '--base-url', urls[1], '--yes'];

async function setup(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'ms-network-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = path.join(home, 'profiles/team');
  const file = path.join(dir, 'credentials.json');
  const env = { HOME: home, MODELSELL_CONFIG_DIR: home, MODELSELL_PROFILE: 'ignored',
    MODELSELL_API_KEY: 'ambient-secret', MODELSELL_BASE_URL: 'https://ignored.invalid' };
  const calls = [];
  async function invoke(args, handler = () => response({ data: [] }), command = 'network') {
    let out = '', err = '';
    const status = await run([command, ...args, '--json'], env, {
      cwd: home, stdout: { write(s) { out += s; } }, stderr: { write(s) { err += s; } },
      fetch: async (url, init) => { calls.push({ url, init }); return handler(url, init); }
    });
    assert.doesNotMatch(out + err, /secret/);
    return { status, data: JSON.parse(out) };
  }
  return { home, dir, file, calls, invoke };
}

test('network list is offline and test runs independent anonymous probes without reading profiles or project files', async t => {
  const { home, calls, invoke } = await setup(t);
  for (const name of ['active-profile.json', 'modelsell.json', 'credentials.json']) await writeFile(path.join(home, name), 'not json');
  const list = await invoke(['list']);
  assert.equal(list.status, 0);
  assert.equal(calls.length, 0);
  const nodes = list.data.nodes;
  assert.deepEqual(nodes.map(n => n.url), urls);
  assert.deepEqual(nodes.filter(n => n.is_default).map(n => n.url), [DEFAULT_BASE_URL]);
  assert.ok(nodes.every(n => n.route && n.description));
  const { status, data } = await invoke(['test'], url => {
    switch (url.origin) {
      case urls[0]: return response({ error: { type: 'new_api_error' } }, 401);
      case urls[1]: return response({ data: [] });
      case urls[2]: return response({ error: { type: 'other' } }, 401);
      case urls[3]: return new Response('<html>Sign in</html>');
      case urls[4]: return Response.redirect('https://ignored.invalid');
    }
  });
  assert.equal(status, 0);
  assert.equal(calls.length, urls.length * 3);
  assert.deepEqual(calls.slice(0, 5).map(c => c.url.origin), urls);
  for (const { url, init } of calls) {
    assert.equal(url.pathname + url.search, '/v1/models');
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.deepEqual(Object.keys(init.headers), ['Accept']);
    assert.equal(init.body, undefined);
  }
  assert.deepEqual(data.nodes.map(n => n.url), urls);
  assert.deepEqual(data.nodes.map(n => n.succeeded), [3, 3, 0, 0, 0]);
  assert.deepEqual(data.nodes.map(n => n.error), [undefined, undefined, 'HTTP 401', '响应异常', '拒绝重定向']);
  for (const node of data.nodes) {
    assert.equal(node.attempts, 3);
    assert.equal(node.reachable, node.succeeded > 0);
    if (node.reachable) assert.ok(Number.isInteger(node.latency_ms) && node.latency_ms >= 0);
    else assert.equal(node.latency_ms, null);
  }
});

test('network test keeps partial results, rejects false successes and reports all nodes offline without leaking exceptions', async t => {
  const { invoke } = await setup(t);
  const rounds = new Map();
  const partial = await invoke(['test'], url => {
    const n = rounds.get(url.origin) ?? 0;
    rounds.set(url.origin, n + 1);
    if (n === 0) return response({ success: false, data: [] });
    return response({ data: [] });
  });
  assert.ok(partial.data.nodes.every(n => n.reachable && n.succeeded === 2 && n.attempts === 3));
  const offline = await invoke(['test'], () => { throw new Error('secret'); });
  assert.equal(offline.status, 0);
  assert.ok(offline.data.nodes.every(n => !n.reachable && n.error === '连接失败' && n.latency_ms === null));
  const timeout = await invoke(['test', '--timeout', '0.005'], (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  assert.equal(timeout.status, 0);
  assert.ok(timeout.data.nodes.every(n => !n.reachable && n.error === '超时' && n.attempts === 3));
});

test('network use requires explicit consent, profile and exact official endpoints before making a request', async t => {
  const { file, calls, invoke } = await setup(t);
  assert.equal((await invoke(use)).status, 1);
  await saveJSON(file, saved);
  for (const args of [use.slice(0, -1), [...use.slice(0, -1), '--yes=false'], ['use', '--base-url', urls[1], '--yes'], ['use', '--profile', 'team', '--yes'],
    [...use, '--from-url', urls[2]], [...use, '--profile', 'other'], [...use, '--header', 'X-Custom:foo'],
    ['test', '--header', 'X-Custom:foo'], ['test', '--base-url', urls[0]], ['list', '--yes']]) {
    assert.equal((await invoke(args)).status, 1);
  }
  for (const address of ['https://other.invalid', urls[0] + '.example', urls[0] + '/v1', urls[0] + '/extra/..',
    urls[0] + '?key=secret', 'https://secret@api.modelsell.cc', 'http://api.modelsell.cc']) {
    assert.equal((await invoke(['use', '--base-url', address, '--profile', 'team', '--yes'])).status, 1);
  }
  assert.deepEqual(JSON.parse(await readFile(file)), saved);
  const custom = { ...saved, baseUrl: 'https://private.example' };
  await saveJSON(file, custom);
  assert.equal((await invoke(use)).status, 1);
  assert.deepEqual(JSON.parse(await readFile(file)), custom);
  assert.equal(calls.length, 0);
});

test('network use validates only the named saved key, preserves metadata and updates no other files', async t => {
  const { home, file, dir, calls, invoke } = await setup(t);
  await saveJSON(file, saved);
  await saveJSON(path.join(home, 'credentials.json'), { ...saved, apiKey: 'other-secret' });
  const result = await invoke([...use, '--from-url', urls[0]]);
  assert.equal(result.status, 0);
  assert.deepEqual(result.data, { authenticated: true, profile: 'team', previous_base_url: urls[0], base_url: urls[1], changed: true, updated_agents: [] });
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url.href, urls[1] + '/v1/models');
  assert.equal(init.method, 'GET');
  assert.equal(init.redirect, 'error');
  assert.equal(init.headers.Authorization, 'Bearer saved-secret');
  assert.deepEqual(JSON.parse(await readFile(file)), { ...saved, baseUrl: urls[1] });
  assert.equal(JSON.parse(await readFile(path.join(home, 'credentials.json'))).apiKey, 'other-secret');
  assert.deepEqual((await readdir(home)).sort(), ['credentials.json', 'profiles']);
  assert.deepEqual(await readdir(dir), ['credentials.json']);
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await invoke(use)).data.changed, false);
  assert.equal((await invoke(['--profile', 'team'], undefined, 'status')).data.authenticated, true);
  assert.equal((await invoke(['--profile', 'team', '--base-url', urls[0]], undefined, 'status')).data.authenticated, false);
});

test('network use never saves or echoes failed validation and detects concurrent credential changes', async t => {
  const { file, dir, invoke } = await setup(t);
  await saveJSON(file, saved);
  const before = await readFile(file, 'utf8');
  for (const handler of [
    () => response({ error: { message: saved.apiKey, type: 'new_api_error' } }, 401),
    () => response({ success: false, data: [], message: saved.apiKey }),
    () => response({ data: 'invalid' }), () => Response.redirect('https://ignored.invalid'),
    () => { throw new Error(saved.apiKey); }
  ]) {
    assert.equal((await invoke(use, handler)).status, 1);
    assert.equal(await readFile(file, 'utf8'), before);
  }
  const newer = { ...saved, apiKey: 'replacement-secret' };
  const concurrent = await invoke(use, async () => {
    await saveJSON(file, newer);
    return response({ data: [] });
  });
  assert.equal(concurrent.status, 1);
  assert.deepEqual(JSON.parse(await readFile(file)), newer);
  assert.deepEqual(await readdir(dir), ['credentials.json']);
});

test('simultaneous node switches cannot both replace the same login snapshot', async t => {
  const { file, invoke } = await setup(t);
  await saveJSON(file, saved);
  let unblock, count = 0;
  const barrier = new Promise(resolve => { unblock = resolve; });
  const fetch = async () => {
    if (++count === 2) unblock();
    await barrier;
    return response({ data: [] });
  };
  const result = await Promise.all([invoke(use, fetch), invoke(['use', '--profile', 'team', '--base-url', urls[2], '--yes'], fetch)]);
  assert.deepEqual(result.map(r => r.status).sort(), [0, 1]);
  assert.equal(JSON.parse(await readFile(file)).baseUrl, result.find(r => !r.status).data.base_url);
});

test('all official nodes share the anonymous website catalog, while custom origins keep their own', async t => {
  const { invoke, calls } = await setup(t);
  for (const url of [...urls, 'https://custom.invalid']) {
    const { status } = await invoke(['--all', '--profile', 'default', '--base-url', url], undefined, 'models');
    assert.equal(status, 0);
    const call = calls.at(-1);
    assert.equal(call.url.href, (urls.includes(url) ? 'https://modelsell.cc' : url) + '/api/pricing');
    assert.equal(call.init.headers.Authorization, undefined);
  }
});
