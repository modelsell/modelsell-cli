import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runAPI } from '../src/api-cli.js';
import reference from '../src/api/reference/index.cjs';

const manifest = {
  name: 'ModelSell', version: '1', scope: 'public', models: '/agents/models.json',
  capabilities: '/agents/capabilities.json', actions: '/agents/actions.json', openapi: '/openapi/models.json',
  model_schema: '/agents/models/{id}/schema.json', model_guide: '/agents/models/{id}/README.md',
  getting_started: '/agents/getting-started.md'
};
const id = 'vendor/model A+B';
const image = { id, category: 'image', endpoints: ['image-generation', 'edit'], catalog_only: ['edit'] };
const pricing = { data: [{ model_name: id, category: 'image', supported_endpoint_types: image.endpoints,
  capabilities: ['generate'], input_modalities: ['text'], output_modalities: ['image'], description: 'Model A',
  supported_endpoints: {
    'image-generation': { method: 'POST', path: '/v1/images/generations', config: {
      headers: 'private-header', example: { prompt: 'private-prompt' }, parameters: { duration: { type: 'integer' } }
    } },
    edit: { path: '/incomplete', method: 'POST' }
  }
}] };
const markdown = text => new Response(text, { headers: { 'content-type': 'text/markdown; charset=utf-8' } });
const missing = () => new Response('Missing', { status: 404 });

async function fixture(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'modelsell-discover-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { HOME: home, MODELSELL_CONFIG_DIR: home, MODELSELL_API_KEY: 'key-for-test' };
  await writeFile(path.join(home, 'modelsell.json'), 'broken project');
  const requests = [];
  const data = {
    '/agent.json': manifest,
    '/agents/models.json': { models: [image, { id: 'unused', category: 'image', endpoints: ['image-generation'] }] },
    '/agents/capabilities.json': { count: 2, categories: { image: [id, 'unused'] },
      capabilities: { generate: [id, 'hidden'] }, input_modalities: { text: [id] }, output_modalities: { image: [id] } },
    '/agents/models/vendor%2Fmodel%20A%2BB/schema.json': { scope: 'public', model: id,
      endpoints: [{ type: 'image-generation', partial: true }, { type: 'edit', catalog_only: true }] },
    '/agents/models/vendor%2Fmodel%20A%2BB/README.md': () => markdown('# Model A\n'),
    '/agents/getting-started.md': () => markdown('# First request\n'),
    '/agents/actions.json': reference.actions,
    '/openapi/models.json': reference.openapi,
    '/api/pricing': pricing
  };
  const fetch = async (url, init) => {
    requests.push(url);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.body, undefined);
    assert.deepEqual([...new Headers(init.headers).keys()].sort(), ['accept', 'user-agent']);
    assert.equal(init.headers.Accept, url.pathname.endsWith('.md') ? 'text/markdown' : 'application/json');
    const result = data[url.pathname];
    return typeof result === 'function' ? result() : result ? Response.json(result) : missing();
  };
  const run = async (...args) => {
    let text = '';
    const code = await runAPI(['discover', ...args, '--json'], env, {
      fetch, cwd: home, stdout: { write: chunk => { text += chunk; } }
    });
    assert.doesNotMatch(text, /key-for-test|private-header|private-prompt/);
    const value = JSON.parse(text);
    assert.equal(code, value.error ? 1 : 0);
    if (!code) assert.equal(value.scope, 'public');
    return value;
  };
  return { run, requests, data, home, env };
}

test('v1 discovery joins capability indexes by exact ID, keeps catalog-only flags and escapes an ID once', async t => {
  const { run, requests } = await fixture(t);
  assert.equal((await run()).source, 'agent-v1');
  const models = await run('models', 'vendor', '--type', 'image', '--capability', 'generate',
    '--endpoint', 'image-generation', '--modality', 'text', '--limit', '1');
  assert.equal(models.total, 1);
  assert.deepEqual(models.models, [{ ...image, input: ['text'], output: ['image'], capabilities: ['generate'] }]);
  assert.deepEqual((await run('schema', id, '--endpoint', 'edit')).endpoints, [{ type: 'edit', catalog_only: true }]);
  assert.equal((await run('guide', id)).markdown, '# Model A\n');
  assert.equal((await run('guide')).markdown, '# First request\n');
  assert.equal((await run('capabilities')).count, 2);
  assert.ok(requests.every(u => u.origin === 'https://modelsell.cc' && !u.search));
});

test('action and OpenAPI metadata are read-only and agree on operations, cost and protocols', async t => {
  const { run } = await fixture(t);
  const { document } = await run('openapi');
  const { actions } = await run('actions');
  assert.equal(actions.length, 16);
  assert.equal(actions.find(a => a.id === 'get_authorization_guide').path, '/auth.md');
  assert.equal(actions.find(a => a.id === 'get_ai_catalog').path, '/.well-known/ai-catalog.json');
  const filters = actions.find(a => a.id === 'list_public_models').parameters;
  assert.deepEqual(filters.map(f => f.name).sort(), ['capability', 'endpoint', 'limit', 'modality', 'offset', 'q', 'type']);
  assert.equal(Object.keys(document.paths).length, 9);
  for (const a of actions) {
    if (a.auth === 'none') {
      assert.equal(a.method, 'GET');
      assert.equal(a.billable, false);
    } else {
      const op = document.paths[a.path][a.method.toLowerCase()];
      assert.equal(op.operationId, a.id);
      assert.equal(op['x-billable'], a.billable);
    }
  }
  const image = await run('actions', 'generate_image');
  assert.equal(image.actions.length, 1);
  assert.equal(image.actions[0].links.poll.operationId, 'get_image_task');
  assert.match((await run('actions', 'unknown')).error.message, /Unknown action/);
});

test('pre-v1 sites use explicit source labels, exact metadata, and no arbitrary protocol config', async t => {
  const { run, data, env } = await fixture(t);
  env.MODELSELL_BASE_URL = 'https://api-hk.modelsell.cc';
  data['/agent.json'] = missing;
  assert.equal((await run('overview')).source, 'legacy-pricing');
  const schema = await run('schema', id);
  assert.equal(schema.endpoints[0].catalog_only, true);
  assert.equal(schema.endpoints[0].request_schema.properties.model.const, id);
  assert.deepEqual(schema.endpoints[0].request_schema.required, ['model', 'prompt']);
  assert.deepEqual(schema.endpoints[0].request_schema.properties.duration, { type: 'integer' });
  assert.equal(schema.endpoints[1].available, false);
  assert.equal((await run('models', '--type', 'image')).models[0].id, id);
  assert.deepEqual((await run('capabilities')).capabilities.generate, [id]);
  assert.match((await run('guide', id)).markdown, /images\/generations/);
  assert.equal((await run('guide')).source, 'cli-help');
  assert.match((await run('schema', 'unknown')).error.message, /Unknown public model/);
  data['/agent.json'] = () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } });
  for (const section of ['actions', 'openapi']) assert.equal((await run(section)).source, 'bundled-reference');
});

test('pinned custom origins keep their path prefix and never inherit official bundled operations', async t => {
  const { run, data, home, requests } = await fixture(t);
  const dir = path.join(home, 'profiles', 'local');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'credentials.json'), JSON.stringify({ apiKey: 'key-for-test', baseUrl: 'https://custom.example/service' }));
  data['/service/api/pricing'] = pricing;
  const args = ['--profile', 'local'];
  assert.equal((await run('models', ...args)).models[0].id, id);
  assert.deepEqual(requests.map(r => r.href), ['https://custom.example/service/agent.json', 'https://custom.example/service/api/pricing']);
  assert.match((await run('actions', ...args)).error.message, /does not publish/);
  assert.match((await run('openapi', ...args)).error.message, /does not publish/);
  assert.ok(requests.every(r => r.origin === 'https://custom.example'));
});

test('missing model, wrong contract and errors on active sites cannot silently use legacy metadata', async t => {
  const { run, data, requests } = await fixture(t);
  assert.equal((await run('schema', 'absent')).error.status, 404);
  assert.match((await run('schema', id, '--endpoint', 'chat')).error.message, /not listed/);
  data['/agents/models/vendor%2Fmodel%20A%2BB/schema.json'] = { scope: 'public', model: 'another', endpoints: [] };
  assert.match((await run('schema', id)).error.message, /mismatched/);
  data['/agent.json'] = { ...manifest, model_schema: 'https://elsewhere.example/{id}' };
  assert.match((await run('schema', id)).error.message, /unsupported discovery link/);
  data['/agent.json'] = { ...manifest, version: '9' };
  assert.match((await run('models')).error.message, /Unsupported public/);
  for (const status of [401, 403, 429, 500]) {
    data['/agent.json'] = () => new Response('failed', { status });
    assert.equal((await run('actions')).error.status, status);
  }
  assert.ok(requests.every(r => r.origin === 'https://modelsell.cc' && !r.pathname.includes('pricing')));
});

test('invalid discovery inputs are rejected before network requests', async t => {
  const { run, requests } = await fixture(t);
  for (const args of [
    ['unknown'], ['models', '--limit', '0'], ['models', '--header', 'X-Extra: value'],
    ['schema'], ['schema', 'a', 'b'], ['guide', '../x'], ['schema', 'x%2Fy'],
    ['schema', '/x'], ['guide', 'x?query'], ['actions', '--dry-run'], ['actions', '--endpoint', 'openai']
  ]) assert.ok((await run(...args)).error, args.join(' '));
  assert.equal(requests.length, 0);
});

test('public search sends a single encoded server-side page, preserves filtering metadata and ignores untrusted fields', async t => {
  const { run, requests, data } = await fixture(t);
  data['/agent.json'] = { ...manifest, model_search: { path: manifest.models, max_limit: 100 } };
  const row = { ...image, input_modalities: ['text'], output_modalities: ['image'], capabilities: ['generate'], config: 'private-header' };
  const page = data[manifest.models] = { version: '1', scope: 'public', count: 1, total: 3, offset: 1, models: [row] };
  const result = await run('models', 'A+B&x', '--type', 'image', '--modality', 'text', '--capability', 'generate',
    '--endpoint', 'image-generation', '--limit', '1', '--offset', '1');
  assert.deepEqual(requests.map(u => u.pathname), ['/agent.json', manifest.models]);
  assert.deepEqual(Object.fromEntries(requests.at(-1).searchParams), { q: 'A+B&x', type: 'image', modality: 'text',
    capability: 'generate', endpoint: 'image-generation', limit: '1', offset: '1' });
  assert.deepEqual(result.models, [{ ...image, input: ['text'], output: ['image'], capabilities: ['generate'] }]);
  assert.equal(result.total, 3);
  assert.equal(result.has_more, true);
  assert.equal(result.offset, 1);
  page.offset = 5;
  assert.match((await run('models')).error.message, /Invalid public model page/);
  page.offset = 0;
  page.count = page.total = 1;
  row.capabilities = [42];
  assert.match((await run('models')).error.message, /Invalid public model metadata/);
});

test('older discovery manifests and legacy catalogs paginate locally and validate offsets before network', async t => {
  const { run, data, requests } = await fixture(t);
  for (const offset of ['-1', '2.5', '2147483648', '7e2']) assert.match((await run('models', '--offset', offset)).error.message, /offset/);
  assert.equal(requests.length, 0);
  data['/agent.json'] = { ...manifest, model_search: { path: 'https://external.invalid' } };
  const second = await run('models', '--limit', '1', '--offset', '1');
  assert.equal(second.models[0].id, 'unused');
  assert.equal(second.has_more, false);
  assert.equal(second.total, 2);
  delete data['/agent.json'];
  const result = await run('models', '--offset', '5');
  assert.deepEqual(result.models, []);
  assert.equal(result.has_more, false);
  assert.equal(result.total, 1);
  assert.ok(requests.every(u => u.origin === 'https://modelsell.cc' && !u.search));
});

test('a public search query ending in .md still requests JSON based on the resource pathname', async t => {
  const { run, data, requests } = await fixture(t);
  data['/agent.json'] = { ...manifest, model_search: { path: manifest.models, max_limit: 100 } };
  data[manifest.models] = { version: '1', scope: 'public', count: 0, total: 0, offset: 0, models: [] };
  const result = await run('models', 'readme.md');
  assert.equal(requests.at(-1).searchParams.get('q'), 'readme.md');
  assert.deepEqual(result.models, []);
  assert.equal((await run('guide')).markdown, '# First request\n');
});
