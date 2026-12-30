import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { agentPaths, providerFile, shellQuote, cmdQuote } from './agent-paths.js';
import { parseConfig } from './api/changes.js';

// The .env parser retains the whole assignment so edits can preserve comments.
// Decode literal values written by configure. Never expand variables or run shell.
function envValue(line) {
  if (!line) return;
  const value = line.slice(line.indexOf('=') + 1).trim().replace(/\s+#.*$/, '').trim();
  if (value.startsWith('"')) {
    try { return JSON.parse(value); } catch { return; }
  }
  return value.startsWith("'") && value.endsWith("'") ? value.slice(1, -1) : value;
}

function rows(value) {
  return Array.isArray(value) ? value : [];
}

// A JSON string may encode any character with \uXXXX, and "/" as "\/".
// Match the source spelling so comments, other strings and suffixes stay intact.
function jsonPattern(value) {
  return Array.from(value, char => {
    const code = char.charCodeAt(0).toString(16).padStart(4, '0');
    const literal = char === '/' ? '\\\\?/' : '\\u' + code;
    const hex = code.replace(/[a-f]/g, c => '[' + c + c.toUpperCase() + ']');
    return '(?:' + literal + '|\\\\u' + hex + ')';
  }).join('');
}

function originReplacer(file, text, baseUrl) {
  if (!/\.jsonc?$/.test(file) || !text.includes('\\')) return visit => text.replaceAll(baseUrl, visit);
  const scheme = 'https://';
  // Consume escaped backslashes in pairs so literal "\\u0068" cannot start a URL.
  const pattern = new RegExp('\\\\\\\\|(' + jsonPattern(scheme) + ')' + jsonPattern(baseUrl.slice(scheme.length)), 'g');
  return visit => text.replace(pattern, (raw, prefix, offset) => {
    if (!prefix) return raw;
    const value = visit(raw, offset);
    return value === raw ? raw : prefix + value.slice(scheme.length);
  });
}

// Give each occurrence of the old origin a unique temporary URL in memory.
// The existing JSON(C), TOML, .env and crushrc parsers then tell us exactly
// which offsets belong to managed fields. Only splice those original bytes,
// leaving formatting, comments and identical URLs in other providers alone.
function rewrite(target, file, text, { baseUrl, apiKey, profile, next }, rootDir, legacyProfile) {
  if (!text) return;
  const replaceOrigins = originReplacer(file, text, baseUrl);
  const nonce = randomUUID();
  const positions = new Map();
  const tagged = replaceOrigins((_, offset) => {
    const tag = 'https://' + nonce + '-' + offset + '.invalid';
    positions.set(tag, offset);
    return tag;
  });
  if (!positions.size) return;
  const config = parseConfig(file, tagged);
  const edits = new Set();
  function address(value, suffix = '') {
    if (typeof value !== 'string') return;
    const url = value.replace(/\/$/, '');
    if (!url.endsWith(suffix)) return;
    return positions.get(url.slice(0, url.length - suffix.length));
  }
  function update(...offsets) {
    // A provider endpoint and its token helper must move together.
    if (offsets.every(Number.isInteger)) for (const offset of offsets) edits.add(offset);
  }
  function helper(args, shell = false) {
    const pinned = args.at(-2) === '--profile';
    if (pinned ? args.at(-1) !== profile : profile !== legacyProfile) return;
    const token = pinned ? args.slice(0, -2) : args;
    if (token.at(-2) !== '--base-url') return;
    const suffix = token.slice(0, -2);
    const matches = parts => parts.length <= suffix.length && parts.every((v, i) => v === suffix.at(i - parts.length));
    if (matches(['auth', 'token'])) return address(token.at(-1));
    // Older versions wrote POSIX syntax for Droid on Windows. Match both
    // spellings of this exact root, without interpreting shell commands.
    const roots = shell ? [shellQuote(rootDir).split(' ')] : [[rootDir]];
    if (target === 'droid' && process.platform === 'win32') {
      const quoted = cmdQuote(rootDir);
      if (quoted) roots.push(quoted.split(' '));
    }
    if (roots.some(root => matches(['auth', 'token', '--config-dir', ...root]))) return address(token.at(-1));
  }
  const command = value => typeof value === 'string' ? helper(value.split(' '), true) : undefined;
  const isModelSell = name => typeof name === 'string' && name.endsWith(' (ModelSell)');

  switch (target) {
    case 'codex': {
      const p = config?.model_providers?.modelsell;
      update(address(p?.base_url, '/v1'), helper(rows(p?.auth?.args)));
      break;
    }
    case 'claude':
      if (config?.env?.ANTHROPIC_AUTH_TOKEN === apiKey) update(address(config.env.ANTHROPIC_BASE_URL));
      break;
    case 'gemini':
      if (envValue(config.GEMINI_API_KEY) === apiKey) update(address(envValue(config.GOOGLE_GEMINI_BASE_URL)));
      break;
    case 'openclaw':
      if (envValue(config.MODELSELL_API_KEY) === apiKey) {
        update(address(envValue(config.MODELSELL_OPENAI_BASE_URL), '/v1'));
        update(address(envValue(config.MODELSELL_ANTHROPIC_BASE_URL)));
      }
      break;
    case 'opencode': {
      const options = config?.provider?.modelsell?.options;
      if (options?.apiKey === apiKey) update(address(options.baseURL, '/v1'));
      break;
    }
    case 'qwen':
      if (config?.env?.MODELSELL_API_KEY !== apiKey) break;
      for (const type of ['openai', 'anthropic']) {
        for (const model of rows(config?.modelProviders?.[type])) {
          if (model?.envKey === 'MODELSELL_API_KEY' && isModelSell(model.name)) {
            update(address(model.baseUrl, type === 'openai' ? '/v1' : ''));
          }
        }
      }
      break;
    case 'crush': {
      const provider = config.modelsell?.match(/^provider add modelsell .* --base-url (\S+) --api-key "\$\((.+)\)"\r?$/m);
      if (provider) update(address(provider[1], '/v1'), command(provider[2]));
      break;
    }
    case 'droid':
      for (const model of rows(config?.customModels)) {
        if (isModelSell(model?.displayName)) {
          update(address(model.baseUrl, model.provider === 'anthropic' ? '' : '/v1'), command(model.apiKeyHelper));
        }
      }
      break;
    case 'kimi':
      for (const id of ['modelsell', 'modelsell-responses', 'modelsell-anthropic']) {
        const p = config?.providers?.[id];
        if (p?.api_key === apiKey) update(address(p.base_url, id === 'modelsell-anthropic' ? '' : '/v1'));
      }
      break;
    case 'workbuddy':
    case 'codebuddy':
      for (const model of rows(Array.isArray(config) ? config : config?.models)) {
        if (model?.apiKey === apiKey && isModelSell(model.name)) update(address(model.url, '/v1/chat/completions'));
      }
      break;
  }
  if (edits.size) return replaceOrigins((old, offset) => edits.has(offset) ? next : old);
}

export async function stageAgentSwitch(changes, env, binding) {
  const home = env.HOME || env.USERPROFILE;
  if (!home) return [];
  const paths = agentPaths(home, env);
  const updated = [];
  // Older helpers follow the CLI's active account. A shell override may not
  // exist in the Agent process, so skip ambiguous legacy bindings.
  const activePath = path.join(changes.rootDir, 'active-profile.json');
  const active = parseConfig(activePath, await changes.read(activePath))?.profile ?? 'default';
  const legacyProfile = (env.MODELSELL_PROFILE && env.MODELSELL_PROFILE !== active) ||
    (active === 'default' && env.MODELSELL_API_KEY && env.MODELSELL_API_KEY !== binding.apiKey) ? undefined : active;
  for (const target of Object.keys(paths)) {
    const file = await providerFile(target, paths, changes);
    const text = await changes.read(file);
    const next = rewrite(target, file, text, binding, path.resolve(changes.rootDir), legacyProfile);
    if (next === undefined) continue;
    await changes.stage(file, next, true);
    updated.push(target);
  }
  return updated;
}
