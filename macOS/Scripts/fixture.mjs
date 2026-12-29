// Loopback-only API for the native integration test. Never forward user traffic.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { basename, isAbsolute } from 'node:path';

const [binary, ...args] = process.argv.slice(2);
const home = process.env.SMOKE_ROOT;
if (!home || !isAbsolute(home) || !basename(home).startsWith('studio-test.')) {
  throw new Error('Smoke test requires its private home directory');
}

const text = (endpoints, capabilities = ['tools']) => ({ category: 'text', endpoints, capabilities, rates: [] });
const agent_catalog = {
  'gpt-5.5': text(['openai-response', 'openai']),
  'gpt-5.4': text(['openai-response', 'openai']),
  'gpt-5.4-mini': text(['openai-response']),
  'claude-sonnet-5-5': text(['anthropic']),
  'gemini-3.1-pro-preview': text(['gemini'], ['function_calling']),
  'gpt-image-1.5': { category: 'image', endpoints: ['image-generation'], rates: [] },
  'gpt-4.1': text(['openai-response'], ['vision']),
  'gpt-5.3-codex': { ...text(['openai-response']), catalog_only: ['openai-response'] }
};
const pricing = {
  featured_model_names: ['gpt-5.5'],
  data: Object.entries({ ...agent_catalog, 'gpt-5.5-pro': text(['openai-response']) })
    .map(([model_name, { category, endpoints, capabilities }]) =>
      ({ model_name, category, supported_endpoint_types: endpoints, capabilities }))
};

const keys = new Set(['fake-key-local-only', 'fake-key-empty', 'fake-key-partial', 'fake-key-denied']);
const quota = { total_available: 1284600, total_used: 715400, unlimited_quota: false };
const unlimited = { total_available: 0, total_used: 0, unlimited_quota: true };

// Interleave 108 GPT, 60 Claude and 32 Gemini charges. Each 20-row cycle
// consumes 20,000 quota, 81,800 input tokens and 12,800 output tokens.
const rows = Array.from({ length: 200 }, (_, i) => {
  const slot = i * 37 % 200;
  return {
    type: 2, model_name: slot < 108 ? 'gpt-5.5' : slot < 168 ? 'claude-sonnet-5-5' : 'gemini-3.1-pro-preview',
    quota: 240 + (i % 20) * 80,
    input_tokens: 1240 + (i * 7 % 20) * 300, completion_tokens: 165 + (i * 3 % 20) * 50,
    cache_read_tokens: (i % 5) * 256, cache_write_tokens: (i % 3) * 64
  };
});
rows.splice(160, 0, { type: 5, model_name: 'gpt-5.5', quota: 0 });
rows.splice(119, 0, { type: 6, model_name: 'claude-sonnet-5-5', quota: 500 });
rows.splice(81, 0, { type: 5, model_name: 'gemini-3.1-pro-preview', quota: 0 });
rows.splice(40, 0, { type: 6, model_name: 'gpt-5.5', quota: 500 });
rows.splice(12, 0, { type: 5, model_name: 'claude-sonnet-5-5', quota: 0 });
const now = Math.floor(Date.now() / 1000);
const logs = rows.map((row, i) => ({
  input_tokens: 0, completion_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0,
  ...row, created_at: now - 60 - i * 21 * 60, request_id: 'local-' + i
}));

let challenge;
let redeemed = false;
const client = 'com.modelsell.cli.mac';
const callback = client + '://auth/callback';
const server = createServer(async (request, response) => {
  response.setHeader('content-type', 'application/json');
  const send = body => response.end(JSON.stringify(body));
  // Fail even if the child handles the HTTP error and then exits successfully.
  const reject = (status, error) => {
    process.exitCode = 1;
    console.error('Smoke fixture:', error);
    response.writeHead(status);
    send({ error });
  };
  const { method, url, headers } = request;
  if (method === 'GET' && url.startsWith('/sign-in?')) {
    const login = new URL(url, 'http://127.0.0.1');
    const redirect = login.searchParams.get('redirect');
    if (headers.authorization || headers.cookie || login.searchParams.size !== 1 ||
        !redirect?.startsWith('/api/integrations/desktop/authorize?')) {
      return reject(400, 'expected website sign-in and an internal authorization redirect');
    }
    const params = new URL(redirect, login).searchParams;
    challenge = params.get('code_challenge');
    if (params.size !== 6 || params.get('client_id') !== client || params.get('redirect_uri') !== callback ||
        params.get('response_type') !== 'code' || params.get('code_challenge_method') !== 'S256' ||
        !/^[a-zA-Z0-9_-]{43}$/.test(challenge) || !/^[a-zA-Z0-9_-]{43}$/.test(params.get('state'))) {
      return reject(400, 'invalid desktop PKCE request');
    }
    return send({ state: params.get('state') });
  }
  if (url.startsWith('/api/integrations/desktop/')) {
    if (headers.authorization || headers.cookie || headers.accept !== 'application/json') {
      return reject(400, 'browser login must use the private app channel');
    }
    if (method !== 'POST' || url !== '/api/integrations/desktop/token' || redeemed || !challenge ||
        headers['content-type'] !== 'application/x-www-form-urlencoded') {
      return reject(400, 'unexpected desktop exchange');
    }
    let body = '';
    for await (const chunk of request.setEncoding('utf8')) body += chunk;
    const fields = new URLSearchParams(body);
    if (fields.size !== 5 || fields.get('grant_type') !== 'authorization_code' || fields.get('code') !== 'C'.repeat(43) ||
        fields.get('client_id') !== client || fields.get('redirect_uri') !== callback ||
        createHash('sha256').update(fields.get('code_verifier') || '').digest('base64url') !== challenge) {
      return reject(400, 'PKCE verification failed');
    }
    redeemed = true;
    const key = 'sk-' + 'B'.repeat(48);
    keys.add(key);
    return send({ api_key: key, name: 'ModelSell Mac · fixture', expires_at: now + 86400 });
  }
  if (method !== 'GET') return reject(405, 'unexpected write');
  if (headers.cookie) return reject(400, 'browser cookie sent to model API');
  if (url === '/api/pricing') {
    if (request.headers.authorization) return reject(400, 'private key sent to public route');
    return send(pricing);
  }
  const key = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  if (!keys.has(key)) {
    const endpoint = ['/api/usage/token/', '/api/log/token', '/v1/models'].includes(url) ? url : 'unrecognized route';
    return reject(401, (key ? 'unexpected credentials for ' : 'missing credentials for ') + endpoint);
  }
  if (url === '/v1/models') return send({ data: Object.keys(agent_catalog).map(id => ({ id })), agent_catalog });
  if ((url === '/api/usage/token/' && key === 'fake-key-denied') ||
      (url === '/api/log/token' && key === 'fake-key-partial')) {
    response.writeHead(403);
    return send({ error: { message: 'Access denied for this key.' } });
  }
  if (url === '/api/usage/token/') return send({ data: key === 'fake-key-empty' ? unlimited : quota });
  if (url === '/api/log/token') return send({ data: key === 'fake-key-empty' ? [] : logs });
  return reject(404, 'unexpected API route');
});
server.listen(0, '127.0.0.1', () => {
  const env = { PATH: '/usr/bin:/bin', HOME: home, CFFIXED_USER_HOME: home, SMOKE_ROOT: home,
    TMPDIR: home + '/tmp/', MODELSELL_CONFIG_DIR: home + '/.config/modelsell',
    STUDIO_FIXTURE: 'http://127.0.0.1:' + server.address().port };
  const processUnderTest = spawn(binary, args, { env, stdio: 'inherit' });
  processUnderTest.on('exit', (code, signal) => {
    if (signal) console.error('Smoke process terminated:', signal);
    server.close();
    if (code !== 0) process.exitCode = 1;
  });
});
