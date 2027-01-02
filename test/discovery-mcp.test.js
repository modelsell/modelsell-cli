import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Readable, Writable } from 'node:stream';
import { runAPI } from '../src/api-cli.js';
import { callTool, serveMCP } from '../src/api/mcp.js';

const name = 'modelsell_discover';

test('public discovery is available on regular and read-only servers', async () => {
  for (const readOnly of [true, false]) {
    let output = '';
    const stdout = new Writable({ write(chunk, _, done) { output += chunk; done(); } });
    await serveMCP({
      env: {}, flags: { 'read-only': readOnly }, stdout,
      stdin: Readable.from(['{"id":1,"method":"tools/list"}\n'])
    });
    const { tools } = JSON.parse(output).result;
    const discovery = tools.find(tool => tool.name === name);
    assert.equal(discovery.annotations.readOnlyHint, true);
    assert.equal(discovery.inputSchema.additionalProperties, false);
    assert.equal(discovery.inputSchema.properties.section.default, 'overview');
    assert.equal(tools.some(tool => tool.name === 'modelsell_api_request'), !readOnly);
  }
});

test('discovery maps sections and scoped filters to CLI arguments with server-selected settings', async () => {
  const options = {
    flags: { 'read-only': true, 'base-url': 'https://tenant.example', profile: 'team' },
    runAPI: async (args, env, io) => {
      assert.equal(io.mcp, true);
      io.stdout.write(JSON.stringify(args));
      return 0;
    }
  };
  const filters = { query: 'a model', type: 'image', modality: 'text', capability: 'edit', endpoint: 'image-edit', limit: 3, offset: 4 };
  const expected = ['a model', '--type=image', '--modality=text', '--capability=edit', '--endpoint=image-edit', '--limit=3', '--offset=4'];
  const suffix = ['--json', '--base-url=https://tenant.example', '--profile=team'];
  for (const [args, argv] of [
    [{}, ['overview']],
    [{ section: 'models', ...filters }, ['models', ...expected]],
    [{ section: 'schema', model: 'vendor/id', endpoint: 'chat' }, ['schema', 'vendor/id', '--endpoint=chat']],
    [{ section: 'actions' }, ['actions']],
    [{ section: 'actions', action: 'generate_video' }, ['actions', 'generate_video']],
    [{ section: 'guide' }, ['guide']],
    [{ section: 'guide', model: 'vendor/id' }, ['guide', 'vendor/id']],
    [{ section: 'capabilities' }, ['capabilities']],
    [{ section: 'openapi' }, ['openapi']],
    [{ section: 'models', endpoint: '--profile=other' }, ['models', '--endpoint=--profile=other']]
  ]) {
    const result = await callTool(name, args, options);
    assert.deepEqual(JSON.parse(result.content[0].text), ['discover', ...argv, ...suffix]);
  }
  const list = await callTool('modelsell_list_models', filters, options);
  assert.deepEqual(JSON.parse(list.content[0].text), ['models', ...expected, '--compact', ...suffix]);
});

test('discovery validates section arguments before invoking the CLI', async () => {
  const options = { runAPI: assert.fail };
  for (const args of [
    { section: 'run' }, { section: 'schema' }, { section: 'schema', model: ' ' },
    { section: 'schema', model: '--base-url=other' }, { section: 'actions', action: '--profile=other' },
    { section: 'models', query: '--help' }, { section: 'guide', model: 'a', endpoint: 'chat' },
    { section: 'actions', model: 'a' }, { section: 'overview', action: 'chat' },
    { section: 'openapi', query: 'a' }, { section: 'capabilities', limit: 2 },
    { base_url: 'https://other.example' }, { profile: 'other' }, { api_key: 'ignored' }
  ]) {
    await assert.rejects(callTool(name, args, options), { code: -32602 });
  }
  for (const limit of [0, 1.5, 101, '10']) {
    await assert.rejects(callTool(name, { section: 'models', limit }, options), { code: -32602 });
    await assert.rejects(callTool('modelsell_list_models', { limit }, options), { code: -32602 });
  }
});

test('public discovery never sends the key, while model filters keep the authorized scope', async t => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'modelsell-mcp-public-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const env = { HOME: cwd, MODELSELL_CONFIG_DIR: cwd };
  const requests = [];
  const fetch = async (url, init) => {
    const auth = new Headers(init.headers).get('authorization');
    requests.push([url.pathname, auth]);
    assert.equal(init.method, 'GET');
    if (url.pathname === '/v1/models') {
      assert.equal(url.origin, 'https://api.modelsell.cc');
      return Response.json({ data: [{ id: 'other' }, { id: 'permitted' }] });
    }
    assert.equal(url.origin, 'https://modelsell.cc');
    assert.equal(auth, null);
    if (url.pathname === '/agent.json') {
      return Response.json({
        version: '1', scope: 'public', name: 'ModelSell', api_origin: 'https://api.modelsell.cc',
        models: '/agents/models.json', capabilities: '/agents/capabilities.json', actions: '/agents/actions.json',
        model_schema: '/agents/models/{id}/schema.json', model_guide: '/agents/models/{id}/README.md',
        catalog: '/.well-known/api-catalog', getting_started: '/agents/getting-started.md', openapi: '/openapi/models.json'
      });
    }
    assert.equal(url.pathname, '/api/pricing');
    return Response.json({
      data: ['public-only', 'other', 'permitted'].map(model_name => ({
        model_name, category: 'image', supported_endpoint_types: ['image-generation'], input_modalities: ['text'],
        capabilities: model_name === 'other' ? [] : ['generate']
      }))
    });
  };
  const options = { runAPI, env, cwd, fetch, flags: { 'read-only': true } };
  for (const key of ['', 'dummy-mcp-key']) {
    env.MODELSELL_API_KEY = key;
    const result = await callTool(name, {}, options);
    assert.equal(result.isError, false, result.content[0].text);
    const overview = JSON.parse(result.content[0].text);
    assert.equal(overview.scope, 'public');
    assert.equal(overview.source, 'agent-v1');
    assert.equal(overview.section, 'overview');
    assert.doesNotMatch(result.content[0].text, /dummy-mcp-key/);
  }
  assert.deepEqual(requests, [['/agent.json', null], ['/agent.json', null]]);
  const result = await callTool('modelsell_list_models', {
    type: 'image', modality: 'text', capability: 'generate', endpoint: 'image-generation', limit: 1
  }, options);
  assert.equal(result.isError, false, result.content[0].text);
  const data = JSON.parse(result.content[0].text);
  assert.equal(data.scope, 'api-key');
  assert.deepEqual(data.models.map(m => m.id), ['permitted']);
  assert.deepEqual(requests.slice(2), [['/api/pricing', null], ['/v1/models', 'Bearer dummy-mcp-key']]);
});
