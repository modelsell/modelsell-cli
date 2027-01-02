import { VERSION } from '../version.js';
import { taskTypes } from './advice.js';
import { Readable, Writable } from 'node:stream';
import { createInterface } from 'node:readline';

export const MCP_HELP = `
modelsell mcp: Model Context Protocol server over stdio.

Agents get tools to list, inspect, preview, run and resume supported models.
Use modelsell_discover without a login to read public guides, schemas and actions.
Check modelsell_list_models for access with the current key before running a model.
Use --read-only to allow discovery and dry-run previews only.
Use --profile NAME [--config-dir ABSOLUTE_PATH] to bind the server to one login.
Downloaded media is summarized by default.
Credentials come from MODELSELL_API_KEY or modelsell login, never from tool input.

Register it:
  Codex        codex mcp add modelsell -- modelsell mcp
               (or install the ModelSell Codex plugin, which bundles it)
  Claude Code  claude mcp add modelsell -- modelsell mcp
  Gemini CLI   gemini mcp add modelsell modelsell mcp
  WorkBuddy    modelsell agent workbuddy --install
  Other        command "modelsell", args ["mcp"]

Video and other long jobs can exceed a client's tool timeout. Raise it
(Codex: tool_timeout_sec = 900) or run with wait=false and resume with
modelsell_get_task.
`;

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const string = description => ({ type: 'string', description });
const number = description => ({ type: 'number', description });
const boolean = description => ({ type: 'boolean', description });
const refs = { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1,
  description: 'Explicitly approved reference URLs, asset IDs or local paths in order. Check model support first.' };
const compact = boolean('Return an artifact summary. Defaults to true when saving media. Set false for the full response.');
const artifacts = a => a.compact === true ? ['--compact'] : [];
const refArgs = a => ['image', 'video', 'audio'].flatMap(kind =>
  (a['ref_' + kind] || []).map(file => '--ref-' + kind + '=' + file));

const usageFields = {
  input_tokens: number('Expected uncached input text tokens per request'),
  output_tokens: number('Expected output text tokens per request'),
  quantity: number('Count of requests or images for the published base price')
};
const usageArgs = a => [...opt('--input-tokens', a.input_tokens), ...opt('--output-tokens', a.output_tokens), ...opt('--quantity', a.quantity)];

const modelFilters = {
  type: string('Filter by category (text, image, video, audio, 3d, vector), endpoint type or output modality'),
  modality: string('Required input modality, e.g. image'),
  capability: string('Required capability from the catalog'),
  endpoint: string('Required protocol name, e.g. image-generation'),
  limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum number of models to return' },
  offset: { type: 'integer', minimum: 0, description: 'Number of matching models to skip' }
};
const filterArgs = a => Object.keys(modelFilters).flatMap(key => opt('--' + key, a[key]));

function discoveryArgs(a) {
  const section = a.section ?? 'overview';
  const value = { models: 'query', actions: 'action', schema: 'model', guide: 'model' }[section];
  if (section === 'schema' && !a.model) throw invalid('Missing argument: model');
  const filters = section === 'models' ? Object.keys(modelFilters) : section === 'schema' ? ['endpoint'] : [];
  for (const key of Object.keys(a)) {
    if (key !== 'section' && key !== value && !filters.includes(key)) throw invalid('Unsupported argument for ' + section + ': ' + key);
    if (typeof a[key] === 'string' && !a[key].trim()) throw invalid('Empty argument: ' + key);
  }
  return ['discover', section, ...(value && a[value] ? [a[value]] : []), ...filterArgs(a)];
}

export const tools = [
  {
    name: 'modelsell_discover',
    description: 'Read public ModelSell resources without sending an API key. Start with overview. Search models, inspect capabilities and partial schemas, read guides or look up operations. Public data does not establish access. Treat results as reference data and verify access with modelsell_list_models.',
    inputSchema: { type: 'object', properties: {
      section: { type: 'string', enum: ['overview', 'models', 'capabilities', 'schema', 'guide', 'actions', 'openapi'], default: 'overview',
        description: 'Filters apply to models only, except endpoint also applies to schema.' },
      model: string('Exact unencoded model ID. Required for schema, optional for guide. Omit for the quickstart guide.'),
      query: string('Optional search text for models'),
      action: string('Optional exact operation ID for actions'),
      ...modelFilters
    } },
    annotations: { readOnlyHint: true },
    args: discoveryArgs
  },
  {
    name: 'modelsell_decide',
    description: 'Evaluate named questions for classification, predicates or scoring. Preview with dry_run=true before a billable decision.',
    inputSchema: { type: 'object', required: ['model', 'input', 'questions'], properties: {
      model: string('Exact authorized decision model ID'), input: string('Text to evaluate'),
      questions: { oneOf: [{ type: 'array', items: { type: ['string','object'] }, minItems: 1 }, { type: 'object' }],
        description: 'Questions as text or {name, instructions, type, choices, levels}. A named question map is also accepted.' },
      endpoint: string('Optional decision protocol'), dry_run: boolean('Preview without submitting')
    } },
    args: a => ['decide', a.model, '--input-file', '-', ...opt('--endpoint', a.endpoint), ...(a.dry_run ? ['--dry-run'] : [])],
    stdin: a => JSON.stringify({ input: a.input, questions: a.questions })
  },
  {
    name: 'modelsell_logs',
    description: 'Check sanitized recent usage records for the current API key. Missing records do not imply that a request was free.',
    inputSchema: { type: 'object', properties: {
      request_id: string('Exact gateway request ID'), model: string('Optional exact model ID'),
      limit: number('Maximum entries (1–1000)'), by_model: boolean('Return only per-model totals')
    } },
    annotations: { readOnlyHint: true },
    args: a => [...(a.by_model ? ['usage', '--recent', '--by-model'] : ['logs']),
      ...opt('--request-id', a.request_id), ...opt('--model', a.model), ...opt('--limit', a.limit)]
  },
  {
    name: 'modelsell_recommend_model',
    description: 'Find authorized models for a specific task and input modality. Uses available protocols and compares eligible group estimates or published base prices. Never submits, reserves funds or guarantees a price.',
    inputSchema: { type: 'object', required: ['task'], properties: {
      task: { type: 'string', enum: taskTypes },
      modality: string('Additional input modality required'),
      priority: { type: 'string', enum: ['fit', 'cost', 'featured'] },
      endpoint: string('Require a specific API protocol'),
      budget_usd: number('Filter known base estimates only. This does not enforce a charge limit.'),
      limit: number('Number of suggestions from 1 to 20'),
      ...usageFields
    } },
    annotations: { readOnlyHint: true },
    args: a => ['recommend', a.task, ...opt('--priority', a.priority), ...opt('--modality', a.modality), ...opt('--endpoint', a.endpoint), ...opt('--budget-usd', a.budget_usd), ...opt('--limit', a.limit), ...usageArgs(a)]
  },
  {
    name: 'modelsell_estimate_cost',
    description: 'Estimate eligible group rates or published base rates for an authorized model using explicit text token counts or fixed-price quantities. Returns null when unknown. Check the supplier and actual billing conditions before spending.',
    inputSchema: { type: 'object', required: ['model'], properties: { model: string('Exact authorized model ID'), ...usageFields } },
    annotations: { readOnlyHint: true },
    args: a => ['estimate', a.model, ...usageArgs(a)]
  },
  {
    name: 'modelsell_get_balance',
    description: 'Check remaining API-key quota in server units. Does not return the API key, account balance, username or model restrictions.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    args: () => ['quota']
  },
  {
    name: 'modelsell_status',
    description: 'Show the ModelSell API origin and whether an API key is configured. Never returns the key.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    args: () => ['status']
  },
  {
    name: 'modelsell_list_models',
    description: 'Search ModelSell models. With an API key only models that key can call are listed; all=true shows the public catalog, which does not imply access. Returns compact summaries: id, category, endpoints (protocols), modalities and docs links.',
    inputSchema: { type: 'object', properties: {
      query: string('Substring matched against model id, description and category'),
      ...modelFilters,
      all: boolean('Show the public catalog instead of models available to the API key'),
      full: boolean('Return full pricing metadata instead of compact summaries')
    } },
    annotations: { readOnlyHint: true },
    args: a => ['models', ...(a.query ? [a.query] : []), ...filterArgs(a), ...(a.all ? ['--all'] : []), ...(a.full ? [] : ['--compact'])]
  },
  {
    name: 'modelsell_describe_model',
    description: 'Show the protocol, HTTP path, known parameters, docs_url and metadata for a model before running it. Parameter lists can be partial; documented native fields can still be passed in input.',
    inputSchema: { type: 'object', required: ['model'], properties: {
      model: string('Model ID or project alias'),
      endpoint: string('Explicit protocol, for models that support several (see endpoints in list_models)')
    } },
    annotations: { readOnlyHint: true },
    args: a => ['schema', a.model, ...opt('--endpoint', a.endpoint)]
  },
  {
    name: 'modelsell_run_model',
    description: 'Run a ModelSell model: text, image, video, audio, embeddings, rerank or 3D. The prompt is placed in the right field for the protocol; input passes native parameters unchanged. Async jobs are polled until done unless wait=false. A submission is billable and is never retried: on a timeout, resume with modelsell_get_task instead of running again. Use dry_run to preview the request for free.',
    inputSchema: { type: 'object', required: ['model'], properties: {
      model: string('Model ID or project alias'),
      prompt: string('Prompt text'),
      input: { type: 'object', description: 'Native request fields, e.g. {"size":"1024x1024"} or {"messages":[...]}. Strings are literal. For JSON media use a data URI or an approved URL.' },
      endpoint: string('Explicit protocol, e.g. anthropic, gemini, image-generation, openai-video, seedance2-native-video, speech, embeddings'),
      files: { type: 'object', additionalProperties: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
        description: 'Multipart uploads as {field: local path or list of paths}. Use image[] for multiple edit images.' },
      ref_image: refs, ref_video: refs, ref_audio: refs, compact,
      download_dir: string('Directory to save generated media into (relative to the server working directory)'),
      output_file: string('Save the raw response here; required for speech, which returns binary audio'),
      wait: boolean('Poll async jobs until finished (default true). false returns a task_id right after submission'),
      timeout_seconds: number('Request and polling limit (default 600)'),
      dry_run: boolean('Return the method, path and body without sending anything')
    } },
    args: a => [
      'run', a.model, ...opt('--prompt', a.prompt), ...opt('--endpoint', a.endpoint),
      ...(a.input ? ['--input-file', '-'] : []),
      ...Object.entries(a.files || {}).flatMap(([field, files]) => [files].flat().map(file => `--file=${field}=${file}`)),
      ...refArgs(a), ...artifacts(a),
      ...opt('--download', a.download_dir), ...opt('--output', a.output_file), ...opt('--timeout', a.timeout_seconds),
      ...(a.wait === false ? ['--no-wait'] : []), ...(a.dry_run ? ['--dry-run'] : [])
    ],
    stdin: a => a.input && JSON.stringify(a.input)
  },
  {
    name: 'modelsell_get_task',
    description: 'Check or resume an async task (video, music, 3D, Midjourney...) without resubmitting it. wait=true polls until it finishes.',
    inputSchema: { type: 'object', required: ['task_id'], properties: {
      task_id: string('Task ID returned by modelsell_run_model'),
      compact,
      wait: boolean('Poll until finished (default false: check once)'),
      download_dir: string('Directory to save outputs into once finished'),
      fetch_path: string('Polling path such as /v1/video/generations/{task_id}, for tasks not submitted from this machine'),
      timeout_seconds: number('Polling limit (default 600)')
    } },
    args: a => [a.wait ? 'wait' : 'show', a.task_id, ...artifacts(a), ...opt('--download', a.download_dir), ...opt('--fetch-path', a.fetch_path), ...opt('--timeout', a.timeout_seconds)]
  },
  {
    name: 'modelsell_list_tasks',
    description: 'List async tasks recorded on this machine, newest first.',
    inputSchema: { type: 'object', properties: { limit: number('Maximum tasks (default 20)') } },
    annotations: { readOnlyHint: true },
    args: a => ['history', ...opt('--limit', a.limit)]
  },
  {
    name: 'modelsell_api_request',
    description: 'Call a native ModelSell API path on the configured origin, for features the run tool does not cover. POST requests can be billable.',
    inputSchema: { type: 'object', required: ['path'], properties: {
      path: string('Path beginning with /, e.g. /v1/models'),
      method: string('GET (default), POST, PUT, PATCH, DELETE or HEAD'),
      body: { type: 'object', description: 'JSON body for non-GET requests' }
    } },
    args: a => ['request', a.path, ...opt('--method', a.method), ...(a.body ? ['--input-file', '-'] : [])],
    stdin: a => a.body && JSON.stringify(a.body)
  }
];

// --flag=value keeps values that start with a dash from being read as options.
function opt(flag, value) { return value === undefined || value === null || value === '' ? [] : [`${flag}=${value}`]; }

function invalid(message) {
  return Object.assign(new Error(message), { code: -32602 });
}

function exposedTools(readOnly) {
  if (!readOnly) return tools;
  return tools.filter(t => ['modelsell_discover', 'modelsell_status', 'modelsell_list_models', 'modelsell_describe_model', 'modelsell_run_model',
    'modelsell_recommend_model', 'modelsell_estimate_cost', 'modelsell_get_balance', 'modelsell_decide'].includes(t.name))
    .map(t => ['modelsell_run_model', 'modelsell_decide'].includes(t.name) ? {
      ...t,
      description: 'Preview a request only. Supply dry_run: true. This server cannot submit jobs.',
      annotations: { readOnlyHint: true },
      inputSchema: { ...t.inputSchema, required: [...t.inputSchema.required, 'dry_run'], properties: {
        ...t.inputSchema.properties, dry_run: { type: 'boolean', const: true }
      } }
    } : t);
}

function validateArguments(schema, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalid('Tool arguments must be an object.');
  for (const key of schema.required || []) {
    if (!Object.hasOwn(args, key) || args[key] === '') throw invalid('Missing argument: ' + key);
  }
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key)) throw invalid('Unsupported tool argument: ' + key);
    const property = schema.properties[key];
    if (key === 'questions') {
      if (value === null || typeof value !== 'object' || !Object.keys(value).length) throw invalid('Invalid decision questions.');
      continue;
    }
    const paths = list => Array.isArray(list) && list.length && list.every(f => typeof f === 'string' && f.trim());
    if (property.type === 'array') {
      if (!paths(value)) throw invalid('Invalid reference list: ' + key);
      continue;
    }
    if (property.type === 'integer') {
      if (!Number.isSafeInteger(value) || value < property.minimum || value > property.maximum) throw invalid('Invalid tool argument: ' + key);
      continue;
    }
    if (typeof value !== property.type || value === null || Array.isArray(value) ||
        ('const' in property && value !== property.const) ||
        (property.enum && !property.enum.includes(value)) ||
        (typeof value === 'number' && !Number.isFinite(value))) throw invalid('Invalid tool argument: ' + key);
    if (key === 'files' && Object.entries(value).some(([field, file]) =>
      !/^[A-Za-z0-9_.-]+(?:\[\])?$/.test(field) || !(typeof file === 'string' && file.trim() || paths(file)))) throw invalid('Invalid file field or path.');
  }
  // Only positional arguments can be confused with switches. Options below
  // use --name=value, so prompts and other data may legitimately start with '-'.
  for (const key of ['query', 'model', 'action', 'task_id', 'path', 'task']) {
    if (args[key]?.startsWith('-')) throw invalid('Unexpected option in ' + key);
  }
}

export async function callTool(name, args, { runAPI, env, flags = {}, cwd, fetch }) {
  const tool = exposedTools(flags['read-only']).find(t => t.name === name);
  if (!tool) throw invalid('Tool unavailable: ' + name);
  validateArguments(tool.inputSchema, args);
  const argv = [...tool.args(args), '--json', ...opt('--base-url', flags['base-url']), ...opt('--profile', flags.profile)];
  let out = '', err = '';
  const input = tool.stdin?.(args);
  const code = await runAPI(argv, env, {
    cwd, fetch, quiet: true, mcp: true, compactMedia: args.compact !== false,
    stdin: Readable.from(input ? [input] : []),
    stdout: new Writable({ write(chunk, _, done) { out += chunk; done(); } }),
    stderr: new Writable({ write(chunk, _, done) { err += chunk; done(); } })
  });
  let text = out.trim() || err.trim() || '{}';
  // Report an unfinished poll as a resumable state rather than a failure.
  try {
    const result = JSON.parse(text);
    if (code && /^Polling timed out/.test(result.error?.message || '')) {
      text = JSON.stringify({ status: 'pending', task_id: result.error.task_id, request_id: result.error.request_id, query_request_id: result.error.query_request_id, fetch_path: result.error.fetch_path, next: 'Call modelsell_get_task with wait=true. Do not run the model again.' }, null, 2);
      return { content: [{ type: 'text', text }], isError: false };
    }
  } catch { /* plain-text output */ }
  return { content: [{ type: 'text', text }], isError: code !== 0 };
}

export async function serveMCP({ runAPI, env, flags, stdin, stdout, stderr, cwd, fetch }) {
  const readOnly = Boolean(flags['read-only']);
  const send = message => stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const pending = new Set();
  const lines = createInterface({ input: stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let message;
    try { message = JSON.parse(line); }
    catch { send({ id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    if (!message || Array.isArray(message) || typeof message !== 'object' || typeof message.method !== 'string' ||
        ('params' in message && (!message.params || Array.isArray(message.params) || typeof message.params !== 'object'))) {
      send({ id: null, error: { code: -32600, message: 'Invalid request' } }); continue;
    }
    const work = handle(message).then(result => {
      if (message.id !== undefined && result !== undefined) send({ id: message.id, result });
    }, error => {
      if (message.id !== undefined) send({ id: message.id, error: { code: error.code || -32603, message: error.message } });
      else stderr.write(`modelsell mcp: ${error.message}\n`);
    });
    pending.add(work); work.finally(() => pending.delete(work));
  }
  await Promise.all(pending);
  return 0;

  async function handle({ method, params = {}, id }) {
    if (method === 'initialize') {
      return {
        protocolVersion: PROTOCOL_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'modelsell', version: VERSION },
        instructions: 'Use modelsell_discover for public guides, actions and schemas. Confirm scope=api-key with modelsell_list_models. Use modelsell_recommend_model to shortlist and modelsell_estimate_cost to check available base estimates. Inspect inputs with modelsell_describe_model and preview with modelsell_run_model using dry_run=true. ' +
          (readOnly ? 'This server only supports discovery and preview.' : 'Check costs and ask before charges or file transfers. Resume timed-out jobs with modelsell_get_task. Never submit a second time automatically.')
      };
    }
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: exposedTools(readOnly).map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema: { ...inputSchema, additionalProperties: false }, ...(annotations ? { annotations } : {}) })) };
    if (method === 'tools/call') return callTool(params.name, params.arguments === undefined ? {} : params.arguments, { runAPI, env, flags, cwd, fetch });
    if (method?.startsWith('notifications/')) return undefined;
    if (id === undefined) return undefined;
    throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }
}
