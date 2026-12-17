import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runAPI } from '../src/api-cli.js';
import { callTool } from '../src/api/mcp.js';
import { recommend, estimateFor, quotaSummary } from '../src/api/advice.js';
import { resolveProtocol, prepareRequest } from '../src/api/protocols.js';
import { taskURL } from '../src/api/tasks.js';

const flat = { id: 'flat', category: 'text', input_modalities: ['text'], supported_endpoint_types: ['openai'], quota_type: 0, model_ratio: 1.5, completion_ratio: 4 };
const dynamic = { ...flat, id: 'dynamic', billing_mode: 'tiered_expr', capabilities: ['tools'] };
const fixed = { id: 'fixed', category: 'image', supported_endpoint_types: ['image-generation'], quota_type: 1, model_price: 0.03, fixed_price_unit: 'image' };
const data = { scope: 'api-key', models: [dynamic, flat, fixed], endpoints: {}, featured: new Set(['dynamic']) };

test('recommendations use key scope, declared inputs and compatible protocols, with no unknown rate under a budget', () => {
  assert.throws(() => recommend({ ...data, scope: 'public' }, 'text', {}), /login/);
  assert.throws(() => recommend(data, 'unknown', {}), /task/);
  assert.throws(() => recommend(data, 'text', { limit: 0 }), /limit/);
  assert.equal(recommend(data, 'text', { modality: 'image' }).matched, 0);
  assert.equal(recommend(data, 'text', { endpoint: 'anthropic' }).matched, 0);
  assert.equal(recommend(data, '代码', {}).models[0].model, 'dynamic');
  assert.equal(recommend(data, 'text', { 'budget-usd': 100 }).matched, 0);
  const priced = recommend(data, 'chat', { 'input-tokens': 1000, 'output-tokens': 500, 'budget-usd': 0.01 });
  assert.equal(priced.submit, false);
  assert.equal(priced.models.length, 1);
  assert.equal(priced.models[0].model, 'flat');
  assert.equal(priced.budget_excluded, 1);
  assert.equal(priced.models[0].estimated_usd, 0.009);
  assert.equal(recommend(data, 'text', { priority: 'cost', 'input-tokens': 1000, 'output-tokens': 500 }).models[0].model, 'flat');
  assert.equal(recommend(data, 'image', { quantity: 1, 'budget-usd': 0.001 }).matched, 0);
});

test('price preview avoids dynamic or missing prices and strips unrelated key details from quota output', () => {
  assert.equal(estimateFor(data, 'fixed', { quantity: 3 }).estimated_usd, 0.09);
  assert.equal(estimateFor(data, 'dynamic', { 'input-tokens': 10, 'output-tokens': 2 }).estimated_usd, null);
  assert.throws(() => estimateFor(data, 'unknown', {}));
  assert.throws(() => estimateFor(data, 'fixed', { quantity: -1 }));
  assert.equal(estimateFor(data, 'flat', { 'input-tokens': 1000, 'output-tokens': 0 }).estimated_usd, 0.003);
  const quota = quotaSummary({ data: { name: 'private', total_available: 0, unlimited_quota: true, model_restriction: ['private'] } });
  assert.equal(quota.unlimited, true);
  assert.equal(quota.remaining, null);
  assert.doesNotMatch(JSON.stringify(quota), /private/);
});

function resolved(id, type, route, extraTypes = []) {
  return resolveProtocol(id, { supported_endpoint_types: [...extraTypes, type], supported_endpoints: { [type]: { path: route, method: 'POST' } } }, {});
}

test('native speech prefers non-streaming endpoints and binds voice_id once, without leaking it into the body', () => {
  const id = 'eleven_flash_v2_5';
  const protocol = resolved(id, 'elevenlabs-tts', '/elevenlabs/v1/text-to-speech/{voice_id}', ['elevenlabs-tts-ws']);
  const result = prepareRequest(protocol, id, { voice_id: 'voice_1', prompt: 'Hi', voice_settings: { stability: 0 } });
  assert.deepEqual(result, { route: '/elevenlabs/v1/text-to-speech/voice_1', body: { model_id: id, text: 'Hi', voice_settings: { stability: 0 } } });
  assert.equal(protocol.binary, true);
  for (const voice_id of [undefined, '../x', 'a?b', '', 'x/y']) {
    assert.throws(() => prepareRequest(protocol, id, { voice_id, text: 'a' }), /voice_id/);
  }
  assert.throws(() => prepareRequest(protocol, id, { voice_id: 'abc', text: 'a', model_id: 'other' }), /conflicts/);
  assert.throws(() => prepareRequest(protocol, id, { voice_id: 'abc' }), /text/);
  const dialogue = resolved(id, 'elevenlabs-dialogue', '/elevenlabs/v1/text-to-dialogue');
  assert.throws(() => prepareRequest(dialogue, id, { inputs: [{}] }), /voice_id/);
  const convert = resolved(id, 'elevenlabs-voice-changer', '/elevenlabs/v1/voice-changer/{voice_id}');
  assert.equal(convert.fileField, 'audio');
  assert.equal(convert.multipart, true);
});

test('live Gemini image operations and native media preserve zero and false and select the right schema', () => {
  const gem = resolved('gem', 'gemini-image-generation', '/v1beta/models/{model}:generateContent');
  const request = prepareRequest(gem, 'gem', { prompt: 'draw' });
  assert.deepEqual(request.body.contents[0].parts, [{ text: 'draw' }]);
  assert.equal(request.body.model, undefined);
  const ark = resolved('ark', 'volcengine-ark-audio-generate', '/api/v3/contents/generations');
  const audio = prepareRequest(ark, 'ark', { prompt: 'music', watermark: false, audio_config: { speech_rate: 0 } });
  assert.deepEqual(audio.body, { model: 'ark', content: [{ type: 'text', text: 'music' }], watermark: false, audio_config: { speech_rate: 0 } });
  const magi = resolved('magi-2', 'higgsfield-magi-2-text-to-video', '/sand/magi-2/text-to-video', ['higgsfield-magi-2-image-to-video']);
  const body = { prompt: 'test', generate_audio: false, seed: 0 };
  assert.deepEqual(prepareRequest(magi, 'magi-2', body).body, body);
  const h3 = resolved('minimax-h3', 'minimax-h3-native', '/v2/video_generation');
  assert.equal(prepareRequest(h3, 'minimax-h3', { prompt: 'test' }).body.model, 'MiniMax-H3');
  assert.throws(() => prepareRequest({ ...h3, path: '/v1/{unknown}' }, 'minimax-h3', { prompt: 'test' }), /Unresolved/);
});

async function mockClient(t, model, server) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'modelsell-native-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const env = { MODELSELL_CONFIG_DIR: cwd, MODELSELL_API_KEY: 'sk-fixture-only', MODELSELL_BASE_URL: 'http://127.0.0.1' };
  const fetch = async (url, init) => {
    if (url.pathname === '/api/pricing') return Response.json({ data: [model, { ...model, model_name: 'unavailable' }] });
    if (url.pathname === '/v1/models') return Response.json({ data: [{ id: model.model_name }] });
    return Response.json(server(url, init));
  };
  async function run(args) {
    let text = '';
    const code = await runAPI([...args,'--json'], env, { cwd, fetch, quiet: true, stdin: Readable.from([]), stdout: { write: s => text += s } });
    return { code, ...JSON.parse(text) };
  }
  const tool = async (name, args = {}) => {
    const result = await callTool('modelsell_' + name, args, { runAPI, env, cwd, fetch });
    return JSON.parse(result.content[0].text);
  };
  return { run, tool };
}

test('Magi-2 returns a resumable request_id, encodes IDs, and polls without duplicate submission', async t => {
  const type = 'higgsfield-magi-2-text-to-video';
  const model = { model_name: 'magi-2', supported_endpoint_types: [type], supported_endpoints: { [type]: { path: '/sand/magi-2/text-to-video', method: 'POST', config: { fetch_path: '/requests/{request_id}/status' } } } };
  const requests = [];
  const { run } = await mockClient(t, model, (url, init) => {
    requests.push(init.method + ' ' + url.pathname);
    if (init.method === 'POST') {
      assert.equal(JSON.parse(init.body).model, undefined);
      return { request_id: 'm-1', status_url: '/requests/m-1/status' };
    }
    return { request_id: 'm-1', status: 'completed', video: { url: 'https://cdn.example/final.mp4' } };
  });
  const submit = await run(['run','magi-2','-p','test','--no-wait']);
  assert.equal(submit.task_id, 'm-1');
  assert.equal(submit.fetch_path, '/requests/m-1/status');
  const result = await run(['wait',submit.task_id]);
  assert.deepEqual(result.outputs, ['https://cdn.example/final.mp4']);
  assert.deepEqual(requests, ['POST /sand/magi-2/text-to-video','GET /requests/m-1/status']);
  assert.equal(taskURL('/v1/videos/{id}', 'foo/bar'), '/v1/videos/foo%2Fbar');
  assert.throws(() => taskURL('/v1/{unknown}', 'abc'));
});

test('recommendation, estimate and quota tools use scoped discovery only and never send generation requests', async t => {
  const { tool, run } = await mockClient(t, { ...fixed, model_name: fixed.id }, (url, init) => {
    assert.equal(url.pathname, '/api/usage/token/');
    assert.equal(init.method, 'GET');
    return { data: { total_available: 300, total_used: 2, name: 'internal', unlimited_quota: false } };
  });
  const rec = await tool('recommend_model', { task: 'image', quantity: 2 });
  assert.deepEqual(rec.models.map(m => m.model), [fixed.id]);
  assert.equal((await tool('estimate_cost', { model: fixed.id, quantity: 2 })).estimated_usd, 0.06);
  const quota = await tool('get_balance');
  assert.equal(quota.remaining, 300);
  assert.equal(quota.name, undefined);
  assert.equal((await run(['run',fixed.id,'--budget-usd','1'])).code, 1);
});

test('WebSocket previews never open a socket or silently select a generic realtime path', async t => {
  for (const [id,type,route] of [
    ['qwen3-tts-realtime','dashscope-audio-websocket','/api-ws/v1/realtime?model={model}'],
    ['scribe_v2_realtime','elevenlabs-transcription-ws','/elevenlabs/v1/speech-to-text/realtime?model_id={model}']
  ]) {
    const { run } = await mockClient(t, { model_name: id, supported_endpoint_types: [type], supported_endpoints: { [type]: { method: 'GET', path: route } } }, assert.fail);
    const preview = await run(['realtime',id,'--dry-run']);
    assert.equal(preview.endpoint, type);
    assert.equal(preview.submit, false);
    assert.equal(preview.path, route.replace('{model}',id));
    assert.equal((await run(['run',id,'--dry-run'])).code,1);
  }
});
