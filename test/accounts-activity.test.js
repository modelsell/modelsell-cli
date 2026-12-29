import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { mkdtemp, readFile, writeFile, rm, stat, symlink, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { runAPI } from '../src/api-cli.js';
import { callTool } from '../src/api/mcp.js';
import { saveJSON } from '../src/api/config.js';
import { rememberTask } from '../src/api/tasks.js';

const response = (data, id, status = 200) => new Response(JSON.stringify(data), { status,
  headers: { 'content-type': 'application/json', ...(id ? { 'x-oneapi-request-id': id } : {}) } });
const pricing = { data: [
  { model_name: 'chat', category: 'text', supported_endpoint_types: ['openai'] },
  { model_name: 'clip', category: 'video', supported_endpoint_types: ['openai-video'] },
  { model_name: 'image', category: 'image', supported_endpoint_types: ['image-generation'] }
] };

async function fixture(t, handler = () => {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'ms-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = path.join(home, 'cli');
  const env = { HOME: home, MODELSELL_CONFIG_DIR: dir };
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const result = await handler(url, init);
    if (result) return result;
    if (url.pathname === '/api/pricing') return response(pricing);
    if (url.pathname === '/v1/models') return response({ data: pricing.data.map(m => ({ id: m.model_name })) }, 'discovery');
    if (url.pathname === '/v1/video/generations') return response({ id: 'job', status: 'queued' }, 'submit');
    if (url.pathname === '/v1/video/generations/job') return response({ id: 'job', status: 'completed' }, 'query');
    throw new Error('Unexpected fetch: ' + url);
  };
  const invoke = async (argv, input = '', extra = {}) => {
    let out = '', err = '';
    const status = await runAPI([...argv, '--json'], { ...env, ...extra }, {
      cwd: home, fetch, stdin: Readable.from([input]), stdout: { write(s) { out += s; } }, stderr: { write(s) { err += s; } }
    });
    return { status, out, err, data: argv.includes('--stream') ? out.trim().split('\n').map(JSON.parse) : JSON.parse(out) };
  };
  return { home, dir, env, calls, invoke, fetch };
}

test('named profiles isolate origins, environment overrides, helpers and MCP calls; removal clears only the selected login', async t => {
  const { env, dir, invoke, calls, home, fetch } = await fixture(t, (url, init) => {
    if (init.headers.Authorization === 'Bearer rejected') return response({ error: { message: 'rejected' } }, 'invalid', 401);
  });
  await saveJSON(path.join(dir, 'credentials.json'), { baseUrl: 'https://old.example', apiKey: 'old-secret' });
  const command = ['profile','add','Team','--base-url','https://team.example/v1','--key-stdin'];
  assert.equal((await invoke(command, 'team-secret')).status, 0);
  assert.equal((await invoke(command, 'another')).status, 1);
  assert.equal((await invoke(['profile','current'])).data.profile, 'default');
  const file = path.join(dir, 'profiles/team/credentials.json');
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await invoke(['profile','use','Team'])).data.active, 'team');
  const list = await invoke(['profile','list']);
  assert.equal(list.data.profiles.length, 2);
  assert.doesNotMatch(list.out, /secret/);
  await writeFile(path.join(home, 'modelsell.json'), '{"profile":"default","baseUrl":"https://untrusted.example"}');
  const ambient = { MODELSELL_API_KEY: 'ambient-secret', MODELSELL_BASE_URL: 'https://ambient.example' };
  const team = await invoke(['status'], '', ambient);
  assert.equal(team.data.base_url, 'https://team.example');
  assert.equal(team.data.credential_source, 'stored');
  assert.equal((await invoke(['status','--base-url','https://different.example'])).data.authenticated, false);
  assert.equal((await invoke(['profile','remove','team'])).status, 1);
  assert.equal((await invoke(['login','--profile','team','--key-stdin'], 'rejected')).status, 1);
  const tool = await callTool('modelsell_list_models', {}, { runAPI, env: { ...env,...ambient }, cwd: home, fetch, flags: { profile: 'team' } });
  assert.ok(!tool.isError);
  assert.equal(calls.at(-1).url.origin, 'https://team.example');
  assert.equal(calls.at(-1).init.headers.Authorization, 'Bearer team-secret');
  let token = '';
  await runAPI(['auth','token','--profile','default','--base-url','https://old.example'], { ...env,...ambient },
    { cwd: home, stdout: { write(s) { token += s; } } });
  assert.equal(token.trim(), 'old-secret');
  assert.equal((await invoke(['profile','use','default'])).status, 0);
  assert.equal((await invoke(['profile','remove','team'])).data.removed, 'team');
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  assert.equal((await invoke(['status'])).data.base_url, 'https://old.example');
});

test('refreshing a login only validates against its original, still active endpoint', async t => {
  const { dir, invoke, calls } = await fixture(t);
  const base = 'https://original.example', other = 'https://changed.example';
  const file = path.join(dir, 'credentials.json');
  const refresh = (from, to) => invoke(['login', '--profile', 'default', '--from-url', from, '--base-url', to, '--key-stdin'], 'new-key');
  assert.equal((await refresh(base, base)).status, 1);
  await saveJSON(file, { baseUrl: base, apiKey: 'initial-key' });
  assert.equal((await refresh(other, base)).status, 1);
  assert.equal((await refresh(base, other)).status, 1);
  assert.equal(calls.length, 0);
  assert.equal((await refresh(base, base)).status, 0);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { baseUrl: base, apiKey: 'new-key' });
});

test('a login still being validated cannot replace a later login or undo a logout', async t => {
  for (const mode of ['create', 'replace', 'logout']) {
    const later = { apiKey: 'later-key', baseUrl: 'https://later.example' };
    const { dir, invoke } = await fixture(t, async () => {
      await saveJSON(file, mode === 'logout' ? {} : later);
    });
    const file = path.join(dir, 'profiles/work/credentials.json');
    if (mode !== 'create') await saveJSON(file, { apiKey: 'first-key', baseUrl: 'https://first.example' });
    const command = mode === 'create' ? ['profile', 'add', 'work'] : ['login', '--profile', 'work'];
    const result = await invoke([...command, '--key-stdin'], 'delayed-key');
    assert.equal(result.status, 1, mode);
    assert.doesNotMatch(result.out, /later-key|first-key|delayed-key/);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), mode === 'logout' ? {} : later);
  }
});

test('profile names cannot escape the account directory or select a symlink', async t => {
  const { dir, calls, invoke } = await fixture(t);
  for (const name of ['../bad', 'user/file', '..', 'NUL', 'CON', 'a.b', 'x'.repeat(49)]) {
    assert.equal((await invoke(['profile','add',name,'--key-stdin'], 'key')).status, 1);
  }
  if (process.platform !== 'win32') {
    await mkdir(path.join(dir, 'profiles'), { recursive: true });
    await symlink(dir, path.join(dir, 'profiles/symlink'));
    assert.equal((await invoke(['login','--profile','symlink','--key-stdin'], 'key')).status, 1);
  }
  assert.equal(calls.length, 0);
});

test('history is isolated per account and per key; old tasks need explicit local selection', async t => {
  const { invoke, calls, dir } = await fixture(t);
  for (const name of ['alice','bob']) await invoke(['login','--profile',name,'--key-stdin'], name + '-secret');
  const first = await invoke(['run','clip','--profile','alice','--no-wait','-p','test']);
  assert.equal(first.data.request_id, 'submit');
  assert.equal(first.data.task_id, 'job');
  assert.equal((await invoke(['history','--profile','bob'])).data.tasks.length, 0);
  assert.equal((await invoke(['wait','job','--profile','bob'])).status, 1);
  const done = await invoke(['wait','job','--profile','alice']);
  assert.equal(done.data.request_id, 'submit');
  assert.equal(done.data.query_request_id, 'query');
  assert.equal((await invoke(['history','--profile','alice'])).data.tasks[0].query_request_id, 'query');
  await invoke(['login','--profile','alice','--key-stdin'], 'replacement');
  assert.equal((await invoke(['history','--profile','alice'])).data.tasks.length, 0);
  assert.equal(calls.filter(r => r.init.method === 'POST').length, 1);
  await rememberTask({ dir, baseUrl: 'https://api.modelsell.cc' }, { id: 'legacy', fetch_path: '/v1/tasks/legacy' });
  assert.equal((await invoke(['history'])).data.tasks.length, 0);
  assert.equal((await invoke(['history','--legacy'])).data.tasks[0].id, 'legacy');
  assert.equal((await invoke(['history','--legacy','--profile','bob'])).status, 1);
});

test('logs filter the full recent window before limiting, hide raw fields and reconcile refunds', async t => {
  const source = [
    { type: 5, model_name: 'other', request_id: 'bad', created_at: 123, quota: 888 },
    { type: 6, model_name: 'chat', quota: 8, request_id: 'a', created_at: 122 },
    { type: 2, model_name: 'chat', quota: 13, input_tokens: 11, prompt_tokens: 20, completion_tokens: 3,
      cache_read_tokens: 2, cache_write_tokens: 1, use_time: 2, request_id: 'a', created_at: 120 },
    { type: 2, model_name: 'other', quota: 7, input_tokens: 0, prompt_tokens: 5, completion_tokens: 1, created_at: 80 }
  ];
  const f = await fixture(t, url => {
    assert.equal(url.pathname, '/api/log/token');
    assert.equal(url.search, '');
    return response({ success: true, data: source.map(row => ({ ...row, ip: 'private', username: 'private', content: 'private', other: 'private' })) });
  });
  f.env.MODELSELL_API_KEY = 'dummy';
  const log = await f.invoke(['logs','--request-id','a','--limit','1']);
  assert.equal(log.data.matched, 2);
  assert.equal(log.data.logs[0].type, 'refund');
  assert.equal(log.data.limited, true);
  assert.doesNotMatch(log.out, /private/);
  const all = await f.invoke(['usage','--recent','--by-model']);
  assert.equal(all.data.totals.net_quota, 12);
  assert.equal(all.data.totals.input_tokens, 16);
  assert.equal(all.data.totals.errors, 1);
  assert.equal(all.data.by_model.find(r => r.model === 'chat').net_quota, 5);
  assert.equal(all.data.window.oldest, 80);
  const noMatch = await f.invoke(['logs','--request-id','not-in-window']);
  assert.equal(noMatch.data.matched, 0);
  assert.match(noMatch.data.note, /No matching recent/);
  assert.equal((await f.invoke(['logs','--limit','0'])).status, 1);
  const mcp = { runAPI, env: f.env, cwd: f.home, fetch: f.fetch };
  const result = await callTool('modelsell_logs', { request_id: 'a' }, mcp);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.equal(JSON.parse(result.content[0].text).totals.net_quota, 5);
  await assert.rejects(callTool('modelsell_logs', {}, { ...mcp, flags: { 'read-only': true } }));
});

test('HTTP, business, binary and SSE responses retain request IDs without replacing native IDs', async t => {
  const f = await fixture(t, url => {
    if (url.pathname === '/http') return response({ error: { message: 'permission denied', code: 'token_model_forbidden' } }, 'trace1', 403);
    if (url.pathname === '/error') return response({ success: false, message: 'bad response' }, 'trace2');
    if (url.pathname === '/ok') return response({ request_id: 'native' }, 'trace3');
    if (url.pathname === '/stream') return new Response('data: {"text":"a"}\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream', 'x-oneapi-request-id': 'trace4' } });
    if (url.pathname === '/binary') return new Response(Buffer.from('x'), { headers: { 'content-type': 'audio/mpeg', 'x-oneapi-request-id': 'trace5' } });
  });
  f.env.MODELSELL_API_KEY = 'dummy';
  const http = await f.invoke(['request','/http']);
  assert.equal(http.data.error.request_id, 'trace1');
  assert.equal(http.data.error.code, 'token_model_forbidden');
  assert.equal((await f.invoke(['request','/error'])).data.error.request_id, 'trace2');
  const ok = await f.invoke(['request','/ok']);
  assert.equal(ok.data.request_id, 'trace3');
  assert.equal(ok.data.response.request_id, 'native');
  const sse = await f.invoke(['request','/stream','--stream']);
  assert.equal(sse.data[0].request_id, 'trace4');
  assert.equal(sse.data[1].text, 'a');
  assert.equal((await f.invoke(['request','/binary','--output','data.mp3'])).data.request_id, 'trace5');
  const binary = (await f.invoke(['request','/binary','--output','compact.mp3','--compact'])).data;
  assert.deepEqual(binary.artifacts, [{ path: binary.file, type: 'audio/mpeg', bytes: 1 }]);
  assert.equal(binary.request_id, 'trace5');
});

test('MCP compacts a saved image, persists unsaved inline data and allows explicit full responses', async t => {
  const payload = Buffer.alloc(1024 * 1024).toString('base64');
  const f = await fixture(t, url => url.pathname === '/v1/images/generations'
    ? response({ data: [{ b64_json: payload }], usage: { images: 1 } }, 'img-trace') : null);
  f.env.MODELSELL_API_KEY = 'mock';
  const run = async options => {
    const r = await callTool('modelsell_run_model', { model: 'image', prompt: 'demo', ...options },
      { runAPI, env: f.env, cwd: f.home, fetch: f.fetch });
    assert.equal(r.isError, false);
    return r.content[0].text;
  };
  const text = await run({ download_dir: 'output' });
  assert.ok(text.length < 1500);
  const saved = JSON.parse(text);
  assert.equal(saved.artifacts[0].bytes, 1024 * 1024);
  assert.equal(saved.request_id, 'img-trace');
  assert.equal(saved.usage.images, 1);
  const raw = JSON.parse(await run({}));
  assert.equal(JSON.parse(await readFile(raw.raw_file, 'utf8')).data[0].b64_json, payload);
  assert.equal(JSON.parse(await run({ compact: false })).response.data[0].b64_json, payload);
  const ordinary = await f.invoke(['run','image','-p','demo']);
  assert.ok(ordinary.data.response.data[0].b64_json);
});
