import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run } from '../src/cli.js';
import { runAPI } from '../src/api-cli.js';
import { callTool } from '../src/api/mcp.js';
import { normalizeDecision, prepareDecision } from '../src/api/decisions.js';
import { recommend } from '../src/api/advice.js';

const openai = 'openai-decisions', gemini = 'gemini-decisions', system = 'typesafe-systemone';
const row = (id, ...types) => ({ id, category: 'decisions', input_modalities: ['text'], supported_endpoint_types: types, protocol_scope: 'key-groups' });
const data = { scope: 'api-key', endpoints: {}, models: [
  { ...row('mixed', 'openai', openai), category: 'text' },
  row('jev', system, openai), row('gem', gemini), row('chat', 'openai'),
  { ...row('limited', openai, system), catalog_only: [openai] }
] };
const short = { input: ['@literal'], question: ['已付款？', '是否转交？'] };
const request = (model, flags = short) => prepareDecision({ model, data, flags });
const json = (model, body, flags = {}) => prepareDecision({
  model, data, flags: { ...flags, 'input-file': '-' }, stdin: Readable.from([JSON.stringify(body)])
});

test('recommend decision includes mixed chat models and excludes metadata-only endpoints', () => {
  for (const task of ['decision', '决策', '分类']) {
    const result = recommend(data, task, { modality: 'text', limit: 10 });
    assert.equal(result.task, 'decision');
    assert.equal(result.matched, 4);
    assert.equal(result.models.find(m => m.model === 'limited').endpoint, system);
    assert.equal(result.models.find(m => m.model === 'mixed').endpoint, openai);
  }
  assert.equal(recommend(data, 'decision', { endpoint: openai }).matched, 2);
  assert.equal(recommend(data, 'decision', { endpoint: 'openai' }).matched, 0);
});

test('one decision input supports repeatable text questions and protocol selection by key scope', async () => {
  const open = await request('mixed');
  assert.equal(open.route, '/v1/decisions');
  assert.deepEqual(open.body, { model: 'mixed', input: '@literal', questions: [
    { type: 'predicate', instructions: '已付款？', name: 'q1' },
    { type: 'predicate', instructions: '是否转交？', name: 'q2' }
  ] });
  const native = await request('limited');
  assert.equal(native.route, '/v1/systemone');
  assert.equal(native.body.state, '@literal');
  assert.equal(native.body.input, undefined);
  assert.deepEqual(native.body.questions.q2, { type: 'noul', instructions: '是否转交？' });
  assert.equal((await request('jev', { ...short, endpoint: system })).endpoint, system);
  const google = await request('gem');
  assert.equal(google.route, '/v1beta/decisions');
  assert.deepEqual(google.body.questions, native.body.questions);
  assert.equal(google.body.input, '@literal');
  assert.equal(google.body.state, undefined);
  const byName = await request('mixed', { prompt: 'x', question: [JSON.stringify({ name: 'route', instructions: 'route?', choices: ['billing', 'support'] })] });
  assert.deepEqual(byName.body.questions[0].choices, [{ value: 'billing' }, { value: 'support' }]);
});

test('protocol selection resolves named criteria locally and never overrides an explicit endpoint', async () => {
  const body = { input: 'demo', questions: { urgent: { type: 'noul', instructions: 'urgent?', criteria: { true: 'today', false: 'later' } } } };
  const prepared = await json('jev', body);
  assert.equal(prepared.endpoint, system);
  assert.deepEqual(prepared.body.questions, body.questions);
  await assert.rejects(json('jev', body, { endpoint: openai }), /criteria/);
  const many = { input: ['Hi'], question: Array(201).fill('Yes?') };
  const native = { ...data, models: [row('cloudflare/clef-2', openai)] };
  await assert.rejects(prepareDecision({ data: native, model: 'cloudflare/clef-2', flags: many }), /number/);
  assert.equal((await request('mixed', many)).body.questions.length, 201);
  await assert.rejects(request('mixed', { ...many, question: Array(401).fill('Yes?') }), /number/);
});

test('System One preserves structured state and maps classifier and score questions without losing order', async () => {
  const state = { amount: 0, verified: false };
  const prepared = await json('jev', { state, questions: [
    { name: 'team', type: 'choice', instructions: 'route?', choices: ['billing', { value: 'other', description: 'Other issue' }] },
    { name: 'level', type: 'score', instructions: 'rate?', levels: ['low', 'high'] },
    'refund?'
  ] });
  assert.equal(prepared.endpoint, system);
  assert.deepEqual(prepared.body.state, state);
  assert.deepEqual(prepared.body.questions.team.criteria, { billing: 'billing', other: 'Other issue' });
  assert.deepEqual(prepared.body.questions.level.criteria, ['low', 'high']);
  const response = { answers: {
    q3: { type: 'noul', noul: 0, confidence: 1 },
    level: { type: 'score', score: 0.25, probabilities: { 0: 0.75, 1: 0.25 }, confidence: 0.75 },
    team: { type: 'choice', choice: 'billing', probabilities: { billing: 1, other: 0 } }
  }, usage: { input_tokens: 15, output_tokens: 0 } };
  const result = normalizeDecision(response, prepared);
  assert.deepEqual(result.answers.map(a => a.name), ['team', 'level', 'q3']);
  assert.equal(result.answers[0].choice, 'billing');
  assert.deepEqual(result.answers[0].probabilities[1], { value: 'other', probability: 0 });
  assert.equal(result.answers[1].score, 0.25);
  assert.deepEqual(result.answers[1].probabilities[0], { value: 0, label: 'low', probability: 0.75 });
  assert.deepEqual(result.answers[2], { name: 'q3', type: 'predicate', probability: 0, confidence: 1 });
  assert.deepEqual(result.usage, response.usage);
});

test('OpenAI Decisions preserves false and explicit refusals, and rejects incomplete answers', async () => {
  const prepared = await json('mixed', { input: 'test', questions: {
    flag: { type: 'choice', instructions: 'urgent?', choices: [false, true] },
    level: { type: 'score', instructions: 'level?', criteria: ['low', 'high'] },
    predicate: { type: 'noul', instructions: 'works?' }
  } });
  assert.deepEqual(prepared.body.questions[1].levels, [{ label: 'low' }, { label: 'high' }]);
  const raw = { answers: [
    { name: 'flag', type: 'choice', choice: false, probabilities: [{ value: true, probability: 0 }, { value: false, probability: 1 }] },
    { name: 'level', type: 'refusal', refusal: 'cannot answer' },
    { name: 'predicate', type: 'predicate', probability: 0 }
  ] };
  const { answers } = normalizeDecision(raw, prepared);
  assert.equal(answers[0].choice, false);
  const broken = structuredClone(raw);
  broken.answers[0].probabilities[0].value = false;
  assert.throws(() => normalizeDecision(broken, prepared), /probability/);
  assert.deepEqual(answers[0].probabilities[0], { value: false, probability: 1 });
  assert.equal(answers[1].refusal, 'cannot answer');
  assert.equal(answers[2].probability, 0);
  assert.throws(() => normalizeDecision({ answers: [] }, prepared), /incomplete/);
  assert.throws(() => normalizeDecision({ answers: [...raw.answers].reverse() }, prepared), /order/);
  raw.answers[2].probability = null;
  assert.throws(() => normalizeDecision(raw, prepared), /probability/);
});

test('Gemini Decisions validates IDs and maps native token usage and probabilities', async () => {
  const prepared = await json('gem', { input: { type: 'text', text: 'Hi' }, questions: { urgent: 'urgent?' } });
  const result = normalizeDecision({
    answers: { urgent: { type: 'noul', noul: 0.02, confidence: 0.98 } },
    usage: { total_input_tokens: 55, total_output_tokens: 0 }
  }, prepared);
  assert.equal(result.answers[0].probability, 0.02);
  assert.equal(result.usage.input_tokens, 55);
  assert.equal(result.usage.output_tokens, 0);
  await assert.rejects(json('gem', { input: 'x', questions: { 'wrong.name': 'test' } }), /name/);
  await assert.rejects(json('gem', { input: 'x', questions: Array(1001).fill('x') }), /number/);
});

test('decision input and authorization are validated before preparing a billable request', async () => {
  const publicData = { ...data, scope: 'public' };
  await assert.rejects(prepareDecision({ model: 'mixed', data: publicData, flags: short }), /login/);
  await prepareDecision({ model: 'mixed', data: publicData, flags: { ...short, 'dry-run': true } });
  await assert.rejects(request('missing'), /catalog/);
  await assert.rejects(request('chat'), /endpoint/);
  await assert.rejects(request('limited', { ...short, endpoint: openai }), /endpoint/);
  await assert.rejects(request('mixed', { ...short, endpoint: 'openai' }), /endpoint/);
  for (const key of ['stream', 'no-wait', 'path', 'file', 'ref-image', 'ref-video', 'ref-audio', 'all', 'multipart']) {
    await assert.rejects(request('mixed', { ...short, [key]: true }), /Unsupported option/);
  }
  await assert.rejects(request('mixed', { ...short, prompt: 'conflict' }), /one decision input/);
  await assert.rejects(request('mixed', { ...short, question: ['{bad'] }), /JSON/);
  await assert.rejects(json('mixed', { input: 'x', questions: ['Hi'], model: 'other' }), /conflicts/);
  await assert.rejects(json('mixed', { input: 'x', questions: ['Hi'], stream: false }), /Unsupported/);
  await assert.rejects(json('mixed', { input: { type: 'text', text: 'X' }, questions: ['Hi'] }), /Invalid decision input/);
  const base = { instructions: 'test', name: 'test' };
  for (const bad of [[], [base, base], [''], [{ ...base, type: 'box' }], [{ ...base, choices: ['a'] }],
    [{ ...base, choices: [false, false] }], [{ ...base, choices: ['a', 'b'], levels: ['a', 'b'] }],
    [{ ...base, type: 'choice', criteria: ['a', 'b'] }], [{ ...base, type: 'score', levels: ['x', 3] }]]) {
    await assert.rejects(json('mixed', { input: 'x', questions: bad }));
  }
});

async function sandbox(t) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'modelsell-decisions-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const env = { HOME: cwd, MODELSELL_API_KEY: 'decision-test-only', MODELSELL_BASE_URL: 'https://gateway.example' };
  const posts = [];
  const response = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json', 'X-Oneapi-Request-Id': 'req_decision' } });
  const fetch = async (url, options) => {
    if (url.pathname === '/api/pricing') {
      assert.equal(options.headers.Authorization, undefined);
      return response({ data: data.models.map(m => ({ ...m, model_name: m.id })) });
    }
    assert.equal(options.headers.Authorization, 'Bearer decision-test-only');
    if (url.pathname === '/v1/models') {
      return response({
        data: [{ id: 'mixed' }, { id: 'gem' }, { id: 'jev' }],
        agent_catalog: {
          mixed: { endpoints: ['openai', openai], rates: [] },
          gem: { endpoints: [gemini], rates: [] },
          jev: { endpoints: [system], rates: [] }
        }
      });
    }
    assert.equal(options.method, 'POST');
    const body = JSON.parse(options.body);
    posts.push({ path: url.pathname, body });
    if (url.pathname === '/v1/decisions') return response({
      model: 'routed-model', answers: body.questions.map(({ name }) => ({ name, type: 'predicate', probability: 0 })),
      usage: { input_tokens: 19, output_tokens: 0 }
    });
    if (['/v1/systemone', '/v1beta/decisions'].includes(url.pathname)) return response({
      answers: { urgent: { type: 'noul', noul: 0.9 } }, usage: { total_input_tokens: 7, total_output_tokens: 0 }
    });
    throw new Error('Unexpected route ' + url.pathname);
  };
  async function cli(args, command = 'decide') {
    let out = '';
    const code = await run([command, ...args, '--json'], env, { fetch, cwd, stdout: { write(s) { out += s; } } });
    assert.ok(!out.includes(env.MODELSELL_API_KEY));
    return { code, result: JSON.parse(out) };
  }
  const tool = (args, readOnly) => callTool('modelsell_decide', args, { runAPI, cwd, env, flags: { 'read-only': readOnly }, fetch });
  return { cwd, cli, tool, posts };
}

test('decide CLI previews and submits once, preserving native responses, literal @ text and JSON output', async t => {
  const { cwd, cli, posts } = await sandbox(t);
  const args = ['mixed', '--input', '@never-read', '--question', 'one?', '--question', 'two?'];
  const preview = await cli([...args, '--dry-run']);
  assert.equal(preview.code, 0);
  assert.equal(preview.result.submit, false);
  assert.equal(preview.result.path, '/v1/decisions');
  assert.equal(preview.result.body.input, '@never-read');
  assert.equal(preview.result.body.questions.length, 2);
  assert.equal(posts.length, 0);
  const { code, result } = await cli([...args, '--output', 'response.json']);
  assert.equal(code, 0);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body, preview.result.body);
  assert.equal(result.endpoint, openai);
  assert.equal(result.answers[0].probability, 0);
  assert.equal(result.usage.output_tokens, 0);
  assert.equal(result.response.model, 'routed-model');
  assert.equal(result.request_id, 'req_decision');
  assert.deepEqual(JSON.parse(await readFile(path.join(cwd, 'response.json'), 'utf8')), result.response);
  await writeFile(path.join(cwd, 'questions.json'), JSON.stringify({ state: { text: 'Hi' }, questions: { urgent: 'urgent?' } }));
  const fromFile = await cli(['jev', '--input-file', 'questions.json']);
  assert.equal(fromFile.code, 0);
  assert.equal(fromFile.result.answers[0].probability, 0.9);
  assert.equal(posts[1].path, '/v1/systemone');
  assert.deepEqual(posts[1].body.state, { text: 'Hi' });
});

test('decide CLI rejects invalid or unauthorized options and models without POST', async t => {
  const { cli, posts } = await sandbox(t);
  for (const args of [
    ['limited'], ['jev', '--endpoint', openai], ['mixed', '--path', '/other'], ['mixed', '--all'],
    ['mixed', '--stream'], ['mixed', '--ref-image', './private.png'], ['mixed', '--unrecognized', 'field']
  ]) {
    const { code } = await cli([...args, '--input', 'text', '--question', 'test?']);
    assert.equal(code, 1, args.join(' '));
  }
  assert.equal(posts.length, 0);
});

test('modelsell_decide MCP enforces read-only preview and supports named and ordered questions', async t => {
  const { tool, posts } = await sandbox(t);
  const req = { input: '@never-read', model: 'gem', questions: { urgent: 'Urgent?' } };
  await assert.rejects(tool(req, true));
  await assert.rejects(tool({ ...req, dry_run: false }, true));
  const preview = await tool({ ...req, dry_run: true }, true);
  assert.equal(preview.isError, false, preview.content[0].text);
  assert.equal(JSON.parse(preview.content[0].text).submit, false);
  assert.equal(posts.length, 0);
  const answer = await tool(req, false);
  assert.equal(answer.isError, false, answer.content[0].text);
  const parsed = JSON.parse(answer.content[0].text);
  assert.equal(parsed.answers[0].name, 'urgent');
  assert.equal(parsed.usage.input_tokens, 7);
  assert.equal(posts[0].path, '/v1beta/decisions');
  assert.equal(posts[0].body.input, '@never-read');
  const ordered = await tool({ model: 'mixed', input: 'X', questions: ['one?', { name: 'two', instructions: 'two?' }] }, false);
  assert.equal(ordered.isError, false, ordered.content[0].text);
  assert.deepEqual(JSON.parse(ordered.content[0].text).answers.map(q => q.name), ['q1', 'two']);
  assert.equal(posts.length, 2);
});

test('normal prompts on mixed models use chat, explicit decision JSON is preserved and questions are mandatory', async t => {
  const { cli, posts } = await sandbox(t);
  const chat = await cli(['mixed', '-p', 'Hello', '--dry-run'], 'run');
  assert.equal(chat.code, 0);
  assert.equal(chat.result.path, '/v1/chat/completions');
  assert.deepEqual(chat.result.body.messages, [{ role: 'user', content: 'Hello' }]);
  const decision = await cli(['mixed', '-p', 'Hello', '--endpoint', openai, '--dry-run',
    '-i', 'questions=[{"name":"ok","type":"predicate","instructions":"ok?"}]'], 'run');
  assert.equal(decision.code, 0);
  assert.equal(decision.result.path, '/v1/decisions');
  assert.equal(decision.result.body.input, 'Hello');
  assert.equal(decision.result.body.questions[0].name, 'ok');
  for (const model of ['jev', 'gem']) {
    const result = await cli([model, '-p', 'Hello', '--dry-run'], 'run');
    assert.equal(result.code, 1);
    assert.match(result.result.error.message, /questions/);
  }
  assert.equal(posts.length, 0);
});
