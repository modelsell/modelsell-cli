import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { run } from '../src/cli.js';
import { callTool } from '../src/api/mcp.js';
import { scopedModels } from '../src/api/catalog.js';
import { estimateFor } from '../src/api/advice.js';
import { runAPI } from '../src/api-cli.js';
import { saveJSON } from '../src/api/config.js';
import { recommend } from '../src/api/advice.js';
import { VERSION } from '../src/version.js';

const saved = { baseUrl: 'https://tenant.example', apiKey: 'dummy-policy-key' };
const base = ['configure', '--yes', '--use-login'];
const textModel = { model_name: 'custom', category: 'text', supported_endpoint_types: ['openai'] };
const pricing = { data: [textModel, { ...textModel, model_name: 'gpt-99', supported_endpoint_types: ['openai', 'openai-response'] }] };
const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
const get = response => async (url, init) => {
  assert.equal(url.origin, saved.baseUrl);
  if (url.pathname === '/api/pricing') {
    assert.equal(init.headers.Authorization, undefined);
    return json(pricing);
  }
  assert.equal(url.pathname, '/v1/models');
  assert.equal(init.headers.Authorization, 'Bearer ' + saved.apiKey);
  return response();
};
const scoped = () => json({ data: [{ id: 'custom' }] });

async function settings(t) {
  const HOME = await mkdtemp(path.join(os.tmpdir(), 'modelsell-policy-'));
  t.after(() => rm(HOME, { force: true, recursive: true }));
  const MODELSELL_CONFIG_DIR = path.join(HOME, 'private');
  await saveJSON(path.join(MODELSELL_CONFIG_DIR, 'credentials.json'), saved);
  return { HOME, MODELSELL_CONFIG_DIR, WORKBUDDY_CONFIG_DIR: path.join(HOME, 'custom-workbuddy') };
}

test('CLI and Codex plugin share a version', async () => {
  for (const manifest of ['package.json', 'plugins/modelsell/.codex-plugin/plugin.json']) {
    assert.equal(JSON.parse(await readFile(new URL('../' + manifest, import.meta.url))).version, VERSION);
  }
});

test('provider provisioning stops before writing any target if access cannot be verified', async t => {
  const env = await settings(t);
  const cli = (args, fetch) => run([...base, ...args], env, { fetch, log() {} });
  for (const response of [() => new Response('', { status: 401 }), () => json({ data: [] }), () => json({})]) {
    await assert.rejects(cli(['--target', 'workbuddy'], get(response)), /access|authorized/);
  }
  await assert.rejects(cli(['--target', 'workbuddy,codex'], get(scoped)), /compatible/);
  await assert.rejects(cli(['--target', 'codex'], async () => { throw new Error('offline'); }), /offline/);
  await assert.rejects(cli(['--target', 'workbuddy', '--base-url', 'https://other.example'], get(scoped)), /saved login/);
  await assert.rejects(cli(['--target', ','], get(scoped)));
  await assert.rejects(cli(['--targte', 'workbuddy'], get(scoped)), /targte/);
  await assert.rejects(cli(['--target', 'workbuddy', '--api-key', 'other'], get(scoped)), /one credential/);
  assert.deepEqual(await readdir(env.HOME), ['private']);
});

test('a restricted key only configures authorized defaults, using private backups and the selected directory', async t => {
  const env = await settings(t);
  const messages = [];
  const settingsFile = path.join(env.WORKBUDDY_CONFIG_DIR, 'models.json');
  await saveJSON(settingsFile, [{ id: 'custom', url: saved.baseUrl + '/v1/chat/completions', name: 'old' }]);
  for (let i = 0; i < 2; ++i) {
    await run([...base, '--target', 'workbuddy'], env, { fetch: get(scoped), log: text => messages.push(text) });
  }
  assert.ok(!messages.join('').includes(saved.apiKey));
  const files = await readdir(env.WORKBUDDY_CONFIG_DIR);
  // The first change must back up the old record. An identical second run
  // should not leave an extra copy of the new credential on disk.
  assert.equal(files.length, 2);
  const backup = files.find(name => name.startsWith('models.json.bak.'));
  assert.equal(JSON.parse(await readFile(path.join(env.WORKBUDDY_CONFIG_DIR, backup), 'utf8'))[0].name, 'old');
  assert.equal(JSON.parse(await readFile(settingsFile, 'utf8'))[0].apiKey, saved.apiKey);
  for (const file of files) {
    const filename = path.join(env.WORKBUDDY_CONFIG_DIR, file);
    if (process.platform !== 'win32') assert.equal((await stat(filename)).mode & 0o777, 0o600);
    const content = await readFile(filename, 'utf8');
    assert.match(content, /custom/);
    assert.doesNotMatch(content, /gpt-|claude-|gemini-/);
  }
});

test('the fit preference ranks task endpoints before editorial picks', () => {
  const model = { category: 'text', capabilities: ['tools'] };
  const data = { scope: 'api-key', endpoints: {}, featured: new Set(['popular']), models: [
    { ...model, id: 'popular', supported_endpoint_types: ['openai'] },
    { ...model, id: 'specialized', supported_endpoint_types: ['openai-response'] }
  ] };
  assert.equal(recommend(data, 'coding', {}).models[0].model, 'specialized');
  assert.equal(recommend(data, 'coding', { priority: 'featured' }).models[0].model, 'popular');
  assert.throws(() => recommend(data, 'coding', { 'output-tokens': -1 }), /integer/);
});

test('MCP sends @ markers as text and cannot force a model outside the authorized catalog', async t => {
  const env = await settings(t);
  const bodies = [];
  const fetch = (url, init) => {
    if (init.method === 'POST') {
      bodies.push(JSON.parse(init.body));
      return json({ choices: [{ message: { content: 'ok' } }] });
    }
    return get(scoped)(url, init);
  };
  const call = model => callTool('modelsell_run_model', { model, endpoint: 'openai', prompt: '@private/credentials.json' },
    { env, cwd: env.HOME, runAPI, fetch });
  assert.equal((await call('gpt-99')).isError, true);
  assert.equal((await call('custom')).isError, false);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].messages[0].content, '@private/credentials.json');
});

test('discovery intersects protocols and estimates a range across all eligible rates', () => {
  const model = { ...textModel, category: 'text', input_modalities: ['text'], capabilities: ['tools'],
    supported_endpoint_types: ['openai', 'anthropic'], supported_endpoints: { openai: {}, anthropic: {} } };
  const hint = { endpoints: ['openai'], rates: [
    { unit: 'tokens', input_per_million_usd: 1, output_per_million_usd: 2 },
    { unit: 'tokens', input_per_million_usd: 2, output_per_million_usd: 3 },
  ] };
  const data = { scope: 'api-key', endpoints: {}, models: scopedModels({ data: [model] },
    { data: [{ id: 'custom' }], agent_catalog: { custom: hint, forbidden: hint } }) };
  assert.equal(data.models.length, 1);
  assert.deepEqual(data.models[0].supported_endpoint_types, ['openai']);
  assert.deepEqual(Object.keys(data.models[0].supported_endpoints), ['openai']);
  const counts = { 'input-tokens': 1000, 'output-tokens': 1000 };
  const quote = estimateFor(data, 'custom', counts);
  assert.equal(quote.basis, 'eligible-group-rates');
  assert.deepEqual(quote.estimated_range_usd, { min: 0.003, max: 0.005 });
  assert.equal(quote.estimated_usd, 0.005);
  assert.equal(recommend(data, 'coding', { ...counts, 'budget-usd': 0.004 }).matched, 0);
  assert.equal(recommend(data, 'coding', { ...counts, 'budget-usd': 0.005 }).matched, 1);
  hint.rates.push({ unit: 'unknown' });
  assert.equal(estimateFor(data, 'custom', counts).estimated_usd, null);
  assert.equal(recommend(data, 'coding', { ...counts, 'budget-usd': 1 }).matched, 0);
  assert.throws(() => scopedModels({ data: [model] }, { data: [{ id: 'custom' }], agent_catalog: { custom: {} } }));
});

test('partial scoped metadata cannot reintroduce public endpoints or rates', () => {
  const pricing = { data: [{ model_name: 'missing', category: 'text', supported_endpoint_types: ['openai'],
    supported_endpoints: { openai: {} }, quota_type: 1, model_price: 0.01 }] };
  const data = { scope: 'api-key', endpoints: {}, models: scopedModels(pricing, { data: [{ id: 'missing' }], agent_catalog: {} }) };
  assert.deepEqual(data.models[0].supported_endpoint_types, []);
  assert.deepEqual(data.models[0].supported_endpoints, {});
  assert.equal(estimateFor(data, 'missing', {}).estimated_usd, null);
  assert.equal(recommend(data, 'text', {}).matched, 0);
  const hints = { missing: { category: 'image', endpoints: ['gemini'], rates: [] } };
  const image = scopedModels(pricing, { data: [{ id: 'missing' }], agent_catalog: hints })[0];
  assert.equal(image.category, 'image');
  assert.equal(recommend({ ...data, models: [image] }, 'image', {}).models[0].endpoint, 'gemini');
  assert.deepEqual(scopedModels(pricing, { data: [{ id: 'missing' }] })[0].supported_endpoint_types, ['openai']);
  hints.missing.catalog_only = ['openai'];
  assert.throws(() => scopedModels(pricing, { data: [{ id: 'missing' }], agent_catalog: hints }));
});

test('neither provider setup nor explicit MCP endpoints can restore a different group’s protocol', async t => {
  const env = await settings(t);
  const fetch = async (url, init) => {
    if (url.pathname === '/api/pricing') return json(pricing);
    assert.equal(url.pathname, '/v1/models');
    assert.equal(init.headers['X-ModelSell-Discovery'], 'agent-v1');
    return json({ data: [{ id: 'gpt-99' }], agent_catalog: {
      'gpt-99': { endpoints: ['openai'], rates: [{ unit: 'image', unit_usd: 0.02 }] },
    } });
  };
  await assert.rejects(run([...base, '--target', 'codex'], env, { fetch, log() {} }), /compatible/);
  const options = { env, cwd: env.HOME, runAPI, fetch };
  const reply = await callTool('modelsell_run_model', { model: 'gpt-99', endpoint: 'openai-response', dry_run: true }, options);
  assert.equal(reply.isError, true);
  assert.match(reply.content[0].text, /eligible groups/);
  const result = await callTool('modelsell_estimate_cost', { model: 'gpt-99', quantity: 5 }, options);
  assert.equal(JSON.parse(result.content[0].text).estimated_usd, 0.1);
});
