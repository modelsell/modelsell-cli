import { ChangeSet, parseConfig, replaceBlock, setEnvironment, CRUSH_BEGIN, CRUSH_END } from './api/changes.js';
import path from 'node:path';
import { agentPaths, providerFile, shellQuote, cmdQuote } from './agent-paths.js';
import TOML from '@iarna/toml';
import { modelsForTarget, recommendModels, routeOf } from './agent-models.js';
import { configDir, DEFAULT_BASE_URL } from './api/config.js';

export { DEFAULT_BASE_URL };
export const DEFAULT_TARGETS = ['codex', 'claude', 'gemini', 'openclaw', 'opencode', 'qwen', 'crush', 'droid', 'kimi', 'workbuddy', 'codebuddy'];

export function getDefaultModel(target, recommendations = recommendModels()) {
  const specific = { codex: recommendations.codex, claude: recommendations.claude, gemini: recommendations.gemini, qwen: recommendations.qwen, kimi: recommendations.kimi };
  if (Object.hasOwn(specific, target)) return specific[target];
  if (recommendations.source !== 'catalog') return recommendations.codex;
  return ['openclaw', 'droid'].includes(target) ? recommendations.routed : recommendations.chat;
}

export async function applyConfiguration(options) {
  const normalized = normalizeOptions(options);
  if (options.expectedLogin) {
    await normalized.changes.expectLogin(path.join(normalized.configDir, 'credentials.json'), options.expectedLogin);
  }
  const results = [];
  const writers = {
    codex: configureCodex, claude: configureClaude, gemini: configureGemini, openclaw: configureOpenClaw,
    opencode: configureOpenCode, qwen: configureQwen, crush: configureCrush, droid: configureDroid, kimi: configureKimi,
    workbuddy: options => configureBuddy(options, 'workbuddy'), codebuddy: options => configureBuddy(options, 'codebuddy')
  };

  for (const target of normalized.targets) {
    if (!writers[target]) throw new Error(`Unsupported target: ${target}`);
    const filePath = await providerFile(target, normalized.paths, normalized.changes);
    results.push(await writers[target]({ ...normalized, filePath, recommendations: modelsForTarget(target, normalized.recommendations) }));
  }

  const summary = await normalized.changes.finish(options.dryRun, { previewID: options.previewID });
  return { targets: results, ...summary };
}

function normalizeOptions(options) {
  if (!options?.apiKey?.trim()) {
    throw new Error('API key is required.');
  }

  const homeDir = options.homeDir ?? resolveHomeDir(process.env);
  if (!homeDir) {
    throw new Error('Home directory could not be detected. Set HOME, USERPROFILE, or HOMEDRIVE/HOMEPATH.');
  }

  const targets = options.targets?.length ? options.targets : DEFAULT_TARGETS;
  const root = options.rootDir ?? configDir({ ...(options.env ?? {}), HOME: homeDir });
  return {
    homeDir,
    targets,
    apiKey: options.apiKey.trim(),
    baseUrl: stripTrailingSlash(options.baseUrl || DEFAULT_BASE_URL),
    model: options.model?.trim() || undefined,
    models: options.models ?? {},
    recommendations: options.recommendations ?? recommendModels(),
    authCommand: options.authCommand ?? defaultAuthCommand(),
    configDir: options.configDir ?? root,
    rootDir: path.resolve(root),
    profile: options.profile,
    changes: new ChangeSet(root),
    paths: agentPaths(homeDir, options.env)
  };
}

// Codex sends no credential for a custom provider unless env_key, a bearer token or an auth
// command is configured; auth.json is only used by OpenAI-authenticated providers. An auth
// command keeps the key out of config.toml, works for the desktop app, and leaves a
// ChatGPT login in auth.json untouched.
function defaultAuthCommand() {
  if (process.pkg) return { command: process.execPath, args: [] };
  const script = process.argv[1] && path.resolve(process.argv[1]);
  return script && /modelsell(\.js)?$/.test(script)
    ? { command: process.execPath, args: [script] }
    : { command: 'modelsell', args: [] };
}

async function configureCodex(options) {
  const { filePath } = options;
  const credentialsPath = path.join(options.configDir, 'credentials.json');

  const current = await readSettings(options, filePath);
  const model = pickModel(options, 'codex');
  const provider = {
    name: 'ModelSell',
    base_url: ensureV1Url(options.baseUrl),
    wire_api: 'responses',
    auth: {
      command: options.authCommand.command,
      args: [...authArgs(options)],
      timeout_ms: 10000,
      refresh_interval_ms: 0
    }
  };

  current.model = model;
  current.model_provider = 'modelsell';
  current.model_providers = {
    ...(isPlainObject(current.model_providers) ? current.model_providers : {}),
    modelsell: provider
  };

  await options.changes.stage(filePath, TOML.stringify(current));
  await stageCredentials(options);

  return { target: 'codex', files: [filePath, credentialsPath] };
}

async function configureClaude(options) {
  const { filePath } = options;

  const settings = await readSettings(options, filePath);
  const model = pickModel(options, 'claude');
  const families = options.recommendations.claudeFamilies;
  const env = { ...(isPlainObject(settings.env) ? settings.env : {}) };
  // Any local override would take precedence over the model selected here.
  delete env.ANTHROPIC_MODEL;
  // The model setting works on every Claude Code version and /model can still change it.
  settings.model = model;
  settings.env = {
    ...env,
    ANTHROPIC_AUTH_TOKEN: options.apiKey,
    ANTHROPIC_BASE_URL: options.baseUrl,
    ANTHROPIC_DEFAULT_SONNET_MODEL: families.sonnet,
    ANTHROPIC_DEFAULT_OPUS_MODEL: families.opus,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: families.haiku,
    ANTHROPIC_DEFAULT_FABLE_MODEL: families.fable,
    CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1'
  };

  await writeJson(options, filePath, settings);
  return { target: 'claude', files: [filePath] };
}

async function configureGemini(options) {
  const settingsPath = path.join(options.homeDir, '.gemini', 'settings.json');
  const envPath = options.filePath;

  const model = pickModel(options, 'gemini');
  const settings = await readSettings(options, settingsPath);
  settings.security = mergePlain(settings.security, {
    auth: mergePlain(settings.security?.auth, {
      selectedType: 'gemini-api-key',
      enforcedType: 'gemini-api-key'
    })
  });
  settings.model = mergePlain(settings.model, { name: model });

  await writeJson(options, settingsPath, settings);
  await writeEnvironmentFile(options, envPath, {
    GEMINI_API_KEY: options.apiKey,
    GEMINI_MODEL: model,
    GOOGLE_GEMINI_BASE_URL: options.baseUrl
  });

  return { target: 'gemini', files: [settingsPath, envPath] };
}

// ModelSell routes each authorized model through a compatible adapter.
function openClawProviders(recommendations) {
  const entry = m => ({
    id: m.id,
    name: m.name || m.id,
    input: m.input?.length ? m.input : ['text'],
    ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
    ...(m.maxTokens ? { maxTokens: m.maxTokens } : {})
  });
  const models = route => recommendations.textModels.filter(m => routeOf(m) === route).map(entry);
  return {
    modelsell: { api: 'openai-completions', baseUrl: '${MODELSELL_OPENAI_BASE_URL}', apiKey: '${MODELSELL_API_KEY}', models: models('chat') },
    'modelsell-responses': { api: 'openai-responses', baseUrl: '${MODELSELL_OPENAI_BASE_URL}', apiKey: '${MODELSELL_API_KEY}', models: models('responses') },
    'modelsell-anthropic': { api: 'anthropic-messages', baseUrl: '${MODELSELL_ANTHROPIC_BASE_URL}', apiKey: '${MODELSELL_API_KEY}', models: models('anthropic') }
  };
}

function providerRef(providers, id) {
  const name = Object.keys(providers).find(key => providers[key].models.some(m => m.id === id));
  return name && `${name}/${id}`;
}

async function configureOpenClaw(options) {
  const filePath = path.join(options.homeDir, '.openclaw', 'openclaw.json');
  const envPath = options.filePath;

  const config = await readSettings(options, filePath);
  const providers = openClawProviders(options.recommendations);
  const primaryId = options.models.openclaw || options.model || getDefaultModel('openclaw', options.recommendations);
  const primary = providerRef(providers, primaryId) || `modelsell/${primaryId}`;
  const fallbacks = [options.recommendations.claudeFamilies.sonnet, options.recommendations.gemini, ...options.recommendations.textModels.map(m => m.id)]
    .map(id => providerRef(providers, id)).filter(ref => ref && ref !== primary);

  config.agents = mergePlain(config.agents, {
    defaults: mergePlain(config.agents?.defaults, {
      model: mergePlain(config.agents?.defaults?.model, {
        primary,
        fallbacks: [...new Set(fallbacks)].slice(0, 6)
      }),
      models: mergePlain(config.agents?.defaults?.models, openClawAgentModelAliases(providers))
    })
  });
  config.models = mergePlain(config.models, {
    providers: mergePlain(config.models?.providers, providers)
  });

  await writeJson(options, filePath, config);
  await writeEnvironmentFile(options, envPath, {
    MODELSELL_OPENAI_BASE_URL: ensureV1Url(options.baseUrl),
    MODELSELL_ANTHROPIC_BASE_URL: options.baseUrl,
    MODELSELL_API_KEY: options.apiKey
  });
  return { target: 'openclaw', files: [filePath, envPath] };
}

function openClawAgentModelAliases(providers) {
  const aliases = {};
  for (const [providerName, provider] of Object.entries(providers)) {
    for (const model of provider.models) {
      aliases[`${providerName}/${model.id}`] = { alias: model.name };
    }
  }
  return aliases;
}

async function configureOpenCode(options) {
  const { filePath } = options;

  const config = await readSettings(options, filePath);
  const model = options.models.opencode || options.model || getDefaultModel('opencode', options.recommendations);
  const models = Object.fromEntries(options.recommendations.textModels.map(m => [m.id, {
    name: m.name || m.id,
    ...(m.contextWindow || m.maxTokens ? { limit: { context: m.contextWindow || 200000, output: m.maxTokens || 32000 } } : {})
  }]));
  if (!models[model]) models[model] = { name: model };

  config.$schema ??= 'https://opencode.ai/config.json';
  config.model = `modelsell/${model}`;
  config.provider = mergePlain(config.provider, {
    modelsell: {
      npm: '@ai-sdk/openai-compatible',
      name: 'ModelSell',
      options: { baseURL: ensureV1Url(options.baseUrl), apiKey: options.apiKey },
      models
    }
  });

  await writeJson(options, filePath, config);
  return { target: 'opencode', files: [filePath] };
}

// The recommended text models plus the selected default, so the default is always selectable.
function agentModels(options, model) {
  const models = [...options.recommendations.textModels];
  if (!models.some(m => m.id === model)) models.push({ id: model, name: model, endpoints: ['openai'] });
  return models;
}

const isModelSellUrl = (url, options) => typeof url === 'string' && stripTrailingSlash(url).replace(/\/v1$/, '') === options.baseUrl;
const authArgs = options => [...options.authCommand.args, 'auth', 'token',
  ...(options.profile ? ['--config-dir', options.rootDir] : []),
  '--base-url', options.baseUrl, ...(options.profile ? ['--profile', options.profile] : [])];
function authCommandLine(options, quote = shellQuote) {
  const words = [options.authCommand.command, ...authArgs(options)].map(quote);
  if (words.includes(null)) throw new Error('Unsafe character in a Windows Droid helper path or API address. Choose a path without shell expansions.');
  return words.join(' ');
}

async function configureQwen(options) {
  const { filePath } = options;

  const settings = await readSettings(options, filePath);
  const model = pickModel(options, 'qwen');
  const providers = isPlainObject(settings.modelProviders) ? settings.modelProviders : {};
  // Qwen shares one variable across all routes. Remove our old routes even
  // when changing origins, and never redirect a user-defined route to a new key.
  const keep = {};
  for (const [type, entries] of Object.entries(providers)) {
    const managed = type === 'openai' || type === 'anthropic';
    if (!Array.isArray(entries)) {
      if (managed) throw new Error('Invalid Qwen modelProviders configuration.');
      continue;
    }
    const kept = entries.filter(m => {
      if (m?.envKey !== 'MODELSELL_API_KEY') return true;
      if (managed && typeof m.name === 'string' && m.name.endsWith(' (ModelSell)')) return false;
      throw new Error('Qwen provider already uses MODELSELL_API_KEY. Choose a different envKey for that route first.');
    });
    if (managed) keep[type] = kept;
  }
  const entry = (m, baseUrl) => ({
    id: m.id,
    name: `${m.name || m.id} (ModelSell)`,
    baseUrl,
    envKey: 'MODELSELL_API_KEY',
    ...(routeOf(m) === 'responses' ? { wireApi: 'responses' } : {}),
    ...(m.input?.includes('image') ? { capabilities: { vision: true } } : {}),
    ...(m.contextWindow ? { generationConfig: { contextWindowSize: m.contextWindow } } : {})
  });
  const models = agentModels(options, model);
  settings.modelProviders = {
    ...providers,
    openai: [...(keep.openai || []), ...models.filter(m => routeOf(m) !== 'anthropic').map(m => entry(m, ensureV1Url(options.baseUrl)))],
    // The Anthropic SDK appends /v1/messages itself, so this route takes the bare origin.
    anthropic: [...(keep.anthropic || []), ...models.filter(m => routeOf(m) === 'anthropic').map(m => entry(m, options.baseUrl))]
  };
  settings.env = { ...(isPlainObject(settings.env) ? settings.env : {}), MODELSELL_API_KEY: options.apiKey };
  const selected = models.find(m => m.id === model);
  settings.security = mergePlain(settings.security, {
    auth: mergePlain(settings.security?.auth, { selectedType: selected && routeOf(selected) === 'anthropic' ? 'anthropic' : 'openai' })
  });
  settings.model = mergePlain(settings.model, { name: model });

  await writeJson(options, filePath, settings);
  return { target: 'qwen', files: [filePath] };
}


async function configureCrush(options) {
  const { filePath } = options;

  const model = pickModel(options, 'crush');
  const models = agentModels(options, model);
  const haiku = options.recommendations.claudeFamilies.haiku;
  const small = models.some(m => m.id === haiku) ? haiku : model;
  const flags = m => [
    '--name', `${m.name || m.id} (ModelSell)`,
    ...(m.contextWindow ? ['--context-window', String(m.contextWindow)] : []),
    ...(m.maxTokens ? ['--default-max-tokens', String(Math.min(m.maxTokens, 64000))] : []),
    ...(m.input?.includes('image') ? ['--supports-images', 'true'] : [])
  ].map(shellQuote).join(' ');
  // Crush interprets crushrc as Bash on every platform, including Windows.
  const block = [
    CRUSH_BEGIN,
    `provider add modelsell --name ModelSell --type openai-compat --base-url ${shellQuote(ensureV1Url(options.baseUrl))} --api-key "$(${authCommandLine(options)})"`,
    ...models.map(m => `model add ${shellQuote(`modelsell/${m.id}`)} ${flags(m)}`),
    `model large ${shellQuote(`modelsell/${model}`)}`,
    ...(models.some(m => m.id === small) ? [`model small ${shellQuote(`modelsell/${small}`)}`] : []),
    CRUSH_END
  ].join('\n');

  const current = await options.changes.read(filePath) ?? '';
  await options.changes.stage(filePath, replaceBlock(current, block));
  await stageCredentials(options);
  return { target: 'crush', files: [filePath, path.join(options.configDir, 'credentials.json')] };
}

async function configureDroid(options) {
  const { filePath } = options;

  const settings = await readSettings(options, filePath);
  const model = pickModel(options, 'droid');
  const helper = authCommandLine(options, process.platform === 'win32' ? cmdQuote : shellQuote);
  const entry = m => {
    const route = routeOf(m);
    return {
      model: m.id,
      displayName: `${m.name || m.id} (ModelSell)`,
      baseUrl: route === 'anthropic' ? options.baseUrl : ensureV1Url(options.baseUrl),
      apiKeyHelper: helper,
      provider: { anthropic: 'anthropic', responses: 'openai', chat: 'generic-chat-completion-api' }[route],
      ...(route === 'anthropic' ? { authMode: 'bearer' } : {}),
      ...(m.maxTokens ? { maxOutputTokens: m.maxTokens } : {}),
      ...(m.contextWindow ? { maxContextLimit: m.contextWindow - (m.maxTokens || 0) } : {}),
      ...(route === 'chat' && m.input?.includes('image') ? { noImageSupport: false } : {})
    };
  };
  const others = (Array.isArray(settings.customModels) ? settings.customModels : []).filter(m => !isModelSellUrl(m?.baseUrl, options));
  // The selected default goes first so it heads the Custom Models list in /model.
  const models = agentModels(options, model).sort((a, b) => (b.id === model) - (a.id === model));
  settings.customModels = [...others, ...models.map(entry)];

  await writeJson(options, filePath, settings);
  await stageCredentials(options);
  return { target: 'droid', files: [filePath, path.join(options.configDir, 'credentials.json')] };
}

async function configureKimi(options) {
  const { filePath } = options;

  const config = await readSettings(options, filePath);
  const model = pickModel(options, 'kimi');
  const providers = {
    chat: ['modelsell', 'openai_legacy', ensureV1Url(options.baseUrl)],
    responses: ['modelsell-responses', 'openai_responses', ensureV1Url(options.baseUrl)],
    anthropic: ['modelsell-anthropic', 'anthropic', options.baseUrl]
  };
  const models = isPlainObject(config.models) ? config.models : {};
  for (const [key, value] of Object.entries(models)) if (/^modelsell(-|$)/.test(value?.provider || '')) delete models[key];
  for (const m of agentModels(options, model)) {
    models[`modelsell/${m.id}`] = {
      provider: providers[routeOf(m)][0],
      model: m.id,
      ...(m.contextWindow ? { max_context_size: m.contextWindow } : {}),
      ...(m.input?.includes('image') ? { capabilities: ['image_in'] } : {})
    };
  }
  config.providers = isPlainObject(config.providers) ? config.providers : {};
  for (const [name, type, baseUrl] of Object.values(providers)) config.providers[name] = { type, base_url: baseUrl, api_key: options.apiKey };
  config.models = models;
  config.default_model = `modelsell/${model}`;

  await options.changes.stage(filePath, TOML.stringify(config), true);
  return { target: 'kimi', files: [filePath] };
}

// WorkBuddy and CodeBuddy read custom models from models.json in their data directory
// (WORKBUDDY_CONFIG_DIR / CODEBUDDY_CONFIG_DIR override it) and reload it on change. WorkBuddy's
// UI saves a bare array; CodeBuddy's CLI only reads the { models, availableModels } form.
async function configureBuddy(options, target) {
  const { filePath } = options;

  const current = parseConfig(filePath, await options.changes.read(filePath));
  if (current !== undefined && !Array.isArray(current) && (!isPlainObject(current) ||
      ('models' in current && !Array.isArray(current.models)))) throw new Error('Invalid models configuration in ' + filePath);
  const asArray = Array.isArray(current) || (current == null && target === 'workbuddy');
  const existing = Array.isArray(current) ? current : Array.isArray(current?.models) ? current.models : [];

  const model = pickModel(options, target);
  const url = `${ensureV1Url(options.baseUrl)}/chat/completions`;
  const models = agentModels(options, model).sort((a, b) => (b.id === model) - (a.id === model));
  const ids = new Set(models.map(m => m.id));
  // Keep the user's own entries, including ModelSell models this run does not manage.
  const others = existing.filter(m => !(ids.has(m?.id) && isModelSellUrl(String(m?.url || '').replace(/\/chat\/completions\/?$/, ''), options)));
  const entries = models.map(m => ({
    id: m.id,
    name: `${m.name || m.id} (ModelSell)`,
    vendor: 'Custom',
    url,
    apiKey: options.apiKey,
    supportsToolCall: m.capabilities ? m.capabilities.some(c => ['tools', 'function_calling'].includes(c)) : !m.protocolScope,
    supportsImages: Boolean(m.input?.includes('image')),
    useCustomProtocol: false,
    ...(m.contextWindow ? { maxInputTokens: m.contextWindow } : {}),
    ...(m.maxTokens ? { maxOutputTokens: m.maxTokens } : {})
  }));
  const list = [...entries, ...others];
  const next = asArray ? list : {
    ...(isPlainObject(current) ? current : {}),
    models: list,
    ...(Array.isArray(current?.availableModels) ? { availableModels: [...new Set([...entries.map(m => m.id), ...current.availableModels])] } : {})
  };

  await writeJson(options, filePath, next);
  return { target, files: [filePath] };
}

function pickModel(options, target) {
  return options.models[target] || options.model || getDefaultModel(target, options.recommendations);
}

async function readSettings(options, file) {
  const value = parseConfig(file, await options.changes.read(file));
  if (value !== undefined && !isPlainObject(value)) throw new Error('Expected an object in ' + file);
  return value ?? {};
}

async function writeJson(options, file, value) {
  const content = JSON.stringify(value, null, 2) + '\n';
  await options.changes.stage(file, content, content.includes(JSON.stringify(options.apiKey)));
}

async function stageCredentials(options) {
  const file = path.join(options.configDir, 'credentials.json');
  const saved = await readSettings(options, file);
  if (saved.apiKey && saved.baseUrl !== options.baseUrl) {
    throw new Error('This profile is already bound to another API origin. Choose a separate profile.');
  }
  if (saved.baseUrl === options.baseUrl && saved.apiKey === options.apiKey) return;
  await writeJson(options, file, { ...saved, baseUrl: options.baseUrl, apiKey: options.apiKey });
}

async function writeEnvironmentFile(options, file, values) {
  const original = await options.changes.read(file) ?? '';
  const replacements = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, key + '=' + shellEscapeEnv(value)]));
  await options.changes.stage(file, setEnvironment(original, replacements), true);
}

function stripTrailingSlash(value) {
  return value.replace(/\/+$/, '');
}

function ensureV1Url(value) {
  const stripped = stripTrailingSlash(value);
  return stripped.endsWith('/v1') ? stripped : `${stripped}/v1`;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function mergePlain(left, right) {
  return { ...(isPlainObject(left) ? left : {}), ...right };
}

function resolveHomeDir(env) {
  if (env.HOME) return env.HOME;
  if (env.USERPROFILE) return env.USERPROFILE;
  if (env.HOMEDRIVE && env.HOMEPATH !== undefined) return `${env.HOMEDRIVE}${env.HOMEPATH}`;
  return undefined;
}

function shellEscapeEnv(value) {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return JSON.stringify(value);
}
