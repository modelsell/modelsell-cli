import { access, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { VERSION } from '../version.js';
import { agentSetup, inspectRegistration } from './agents.js';
import { checkAgentModel, agentModelsFromCatalog } from '../agent-models.js';
import { parseConfig, readConfig } from './changes.js';
import { catalog } from './catalog.js';
import { normalizeBase } from './config.js';
import { quotaSummary } from './advice.js';
import { serveMCP, tools as mcpTools } from './mcp.js';

const local = {
  codex: ['codex-cli', '.codex/config.toml'], claude: ['claude-code', '.claude/settings.json'],
  workbuddy: ['workbuddy', '.workbuddy/models.json'], gemini: ['gemini-cli', '.gemini/settings.json'],
  openclaw: ['openclaw', '.openclaw/openclaw.json'], opencode: ['opencode', '.config/opencode/opencode.json', '.config/opencode/opencode.jsonc'],
  qwen: ['qwen-code', '.qwen/settings.json'], kimi: ['kimi-cli', '.kimi/config.toml'],
  crush: ['crush', '.config/crush/crushrc'], droid: ['factory-droid-cli', '.factory/settings.json'],
  codebuddy: ['codebuddy', '.codebuddy/models.json'], cursor: ['cursor', '.cursor/mcp.json'],
  code: ['vscode-copilot', '.vscode/argv.json'], zed: ['zed', '.config/zed/settings.json']
};

function filesFor(target, env) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const override = { codex: env.CODEX_HOME, claude: env.CLAUDE_CONFIG_DIR,
    workbuddy: env.WORKBUDDY_CONFIG_DIR, codebuddy: env.CODEBUDDY_CONFIG_DIR }[target];
  if (target === 'crush' && env.XDG_CONFIG_HOME) return [path.join(env.XDG_CONFIG_HOME, 'crush', 'crushrc')];
  return local[target].slice(1).map(f => override ? path.join(override, path.basename(f)) : path.join(home, f));
}

async function fileExists(file) {
  try { return (await stat(file)).isFile(); } catch { return false; }
}

// Inspect the absolute PATH entries, but never launch a program found in
// someone else's configuration or use that configuration as a Key destination.
async function binaries(name, env) {
  const dirs = [...new Set((env.PATH || env.Path || '').split(path.delimiter).filter(d => path.isAbsolute(d)))];
  const extensions = process.platform === 'win32' ? ['.exe','.cmd','.bat'] : [''];
  const found = new Map();
  for (const dir of dirs) for (const ext of extensions) {
    const file = path.join(dir, name + ext);
    try {
      await access(file, constants.X_OK);
      if (!await fileExists(file)) continue;
      const target = await realpath(file);
      if (!found.has(target)) found.set(target, file);
    } catch { /* absent or not executable */ }
  }
  return [...found].map(([real_path, file]) => ({ path: file, real_path }));
}

export async function detectAgents(env, cwd, target) {
  const targets = Object.keys(local).filter(id => !target || target === 'all' || target === id || target === local[id][0]);
  if (!targets.length) throw new Error('Unknown local target. Use ' + Object.keys(local).join(', ') + '.');
  const clients = await Promise.all(targets.map(async id => {
    const [slug] = local[id];
    const plan = await agentSetup(slug, {}, env, cwd);
    const files = filesFor(id, env);
    const configs = (await Promise.all(files.map(fileExists))).flatMap((present, i) => present ? [files[i]] : []);
    const [exe] = await binaries(id, env);
    let registration;
    try { registration = await inspectRegistration(slug, env, cwd); }
    catch { registration = { status: 'invalid' }; }
    const registered = registration.status === 'registered';
    const detected = Boolean(exe || configs.length || registered || ['invalid', 'conflict'].includes(registration.status));
    return { target: id, slug, name: plan.name, detected, executable: exe?.path, config_files: configs,
      evidence: exe ? 'executable' : detected ? 'configuration' : 'none',
      install_supported: plan.install_supported, registration, guide: plan.guide };
  }));
  return { clients, detected: clients.filter(c => c.detected).length };
}

export function detectionText(result) {
  return result.clients.map(c => [c.target, c.evidence, c.registration.status, c.executable || c.config_files[0] || c.registration.file || '-'].join('\t')).join('\n');
}

export async function detectedSetup(detected, flags, env, cwd, execute) {
  const results = [];
  for (const client of detected.clients) {
    if (!client.detected) continue;
    const row = { target: client.target };
    const status = client.registration.status;
    if (!client.install_supported || !client.executable && client.target !== 'workbuddy') {
      results.push({ ...row, status: 'manual', guide: client.guide });
    } else if (status !== 'missing') {
      results.push({ ...row, status: 'skipped', reason: status });
    } else {
      try {
        const plan = await agentSetup(client.slug, { install: true, 'read-only': true, profile: flags.profile,
          'dry-run': Boolean(flags['dry-run']) }, env, cwd, execute);
        results.push({ ...row, status: plan.conflict ? 'conflict' : plan.dry_run ? 'preview' : 'installed',
          file: plan.file, read_only: true, scope: plan.scope, profile: plan.profile, writes_credentials: false,
          would_change: plan.would_change, changed: plan.changed, change_id: plan.change_id,
          verified: plan.verified, manual_undo: plan.manual_undo });
      } catch (error) { results.push({ ...row, status: 'failed', message: error.message }); }
    }
  }
  return { dry_run: Boolean(flags['dry-run']), changed: results.some(r => r.changed), results };
}

async function inspectProvider(target, file) {
  if (!['codex','claude','workbuddy','codebuddy'].includes(target)) return;
  const value = parseConfig(file, await readConfig(file));
  if (!value) return;
  let model, origin, helper;
  if (target === 'codex' && value.model_provider === 'modelsell') {
    const provider = value.model_providers?.modelsell;
    model = value.model;
    origin = provider?.base_url;
    helper = provider?.auth;
  } else if (target === 'claude') {
    origin = value.env?.ANTHROPIC_BASE_URL;
    model = value.env?.ANTHROPIC_MODEL || value.model;
  } else if (target === 'workbuddy' || target === 'codebuddy') {
    const entry = (Array.isArray(value) ? value : value.models)?.find(m => m?.name?.endsWith('(ModelSell)'));
    model = entry?.id;
    origin = entry?.url?.replace(/\/chat\/completions\/?$/, '');
  } else return;
  if (!origin) return;
  const info = { base_url: normalizeBase(origin), model: typeof model === 'string' && !/[\x00-\x1f\x7f]/.test(model) ? model : undefined };
  if (typeof helper?.command === 'string' && path.isAbsolute(helper.command)) {
    info.helper = helper.command;
    info.helper_found = await fileExists(helper.command);
  }
  if (Array.isArray(helper?.args)) {
    if (typeof helper.args[0] === 'string' && path.isAbsolute(helper.args[0]) && helper.args[1] === 'auth') {
      info.helper_script = helper.args[0];
      info.helper_found = info.helper_found !== false && await fileExists(info.helper_script);
    }
    const i = helper.args.indexOf('--profile');
    if (i >= 0 && /^[a-z0-9_-]{1,48}$/.test(helper.args[i + 1])) info.profile = helper.args[i + 1];
  }
  return info;
}

// Exercise the actual stdio JSON-RPC handlers without trusting a project command.
// This tests the current server, not a running IDE's connection to it.
async function handshake(cliEntry) {
  const replies = [];
  const messages = [{ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18',
    clientInfo: { name: 'modelsell-doctor', version: VERSION }, capabilities: {} } },
    { method: 'notifications/initialized' }, { id: 2, method: 'tools/list' }];
  const lines = messages.map(m => JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const checks = { transport: cliEntry ? 'stdio' : 'in-process', external_client: 'not-tested', full_tool_count: mcpTools.length };
  if (cliEntry) {
    // Only re-enter this exact CLI. Ignore commands, node options and keys from
    // the environment or project, and keep child errors out of the report.
    const args = [...(process.pkg ? [] : [process.argv[1]]), 'mcp', '--read-only'];
    const env = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {};
    // pkg otherwise treats the first CLI argument as a Node script path.
    if (process.pkg) env.PKG_EXECPATH = '';
    try {
      const output = await new Promise((resolve, reject) => {
        const child = execFile(process.execPath, args, { windowsHide: true, timeout: 5000, env },
          (error, data) => error ? reject(error) : resolve(data));
        child.stdin?.on('error', reject);
        child.stdin?.end(lines.join(''));
      });
      for (const line of output.trim().split('\n')) replies.push(JSON.parse(line));
    } catch { return { ...checks, local_handshake: false }; }
  } else {
    const stdout = new Writable({ write(chunk, enc, done) { replies.push(JSON.parse(chunk.toString())); done(); } });
    await serveMCP({ flags: { 'read-only': true }, stdin: Readable.from(lines), stdout });
  }
  const info = replies.find(r => r.id === 1)?.result?.serverInfo;
  const tools = replies.find(r => r.id === 2)?.result?.tools;
  return { ...checks, local_handshake: info?.name === 'modelsell' && info.version === VERSION && !!tools?.some(t => t.name === 'modelsell_status'),
    version: info?.version, tool_count: tools?.length };
}

const issue = error => ({
  status: error.details?.status, request_id: error.details?.request_id,
  code: /^[\w.-]{1,80}$/.test(error.details?.code ?? '') ? error.details.code : 'unavailable'
});

async function installations(env) {
  const executable = process.pkg ? process.execPath : process.argv[1];
  const current = executable && await realpath(executable).catch(() => executable);
  const installation = process.pkg ? 'standalone' : current?.split(path.sep).includes('node_modules') ? 'npm' : 'source';
  const paths = await binaries('modelsell', env);
  for (const item of paths) {
    item.current = item.real_path === current;
    item.installation = item.current ? installation : 'unknown';
    if (item.current) item.version = VERSION;
    else if (path.basename(item.real_path) === 'modelsell.js') {
      const file = path.resolve(item.real_path, '../../package.json');
      const pkg = await readConfig(file).then(text => text && JSON.parse(text)).catch(() => null);
      if (pkg?.name === 'modelsell-cli' && /^\d+\.\d+\.\d+$/.test(pkg.version)) {
        item.version = pkg.version;
        item.installation = item.real_path.split(path.sep).includes('node_modules') ? 'npm' : 'source';
      }
    }
  }
  return { executable, installation, path_entries: paths };
}

export async function upgradeCheck(env, fetchImpl = globalThis.fetch, timeout) {
  // This public request is independent of the selected ModelSell origin and key.
  const response = await fetchImpl(new URL('https://registry.npmjs.org/modelsell-cli/latest'),
    { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error('Could not check the npm release (HTTP ' + response.status + ').');
  const { name, version: latest } = await response.json();
  if (name !== 'modelsell-cli' || typeof latest !== 'string' || !/^\d+\.\d+\.\d+$/.test(latest)) throw new Error('Invalid npm release metadata.');
  const current = VERSION.split('.').map(Number);
  const diff = latest.split('.').map((v, i) => Number(v) - current[i]).find(n => n !== 0);
  const local = await installations(env);
  const instructions = {
    npm: 'Update the same npm installation with npm install -g modelsell-cli@' + latest + ' for a global install, or npm install modelsell-cli@' + latest + ' for a project.',
    standalone: 'Download the matching binary and verify SHA256SUMS at https://github.com/modelsell/modelsell-cli/releases/tag/v' + latest,
    source: 'Review the release and update your checkout at https://github.com/modelsell/modelsell-cli/releases/tag/v' + latest
  };
  return { current: VERSION, latest, update_available: diff > 0, ...local, instructions: instructions[local.installation], changed: false };
}

export async function doctor({ settings, client, env, cwd, flags, cliEntry }) {
  const local = await installations(env);
  const paths = local.path_entries;
  const report = { ok: true, version: VERSION, profile: settings.profile, base_url: settings.baseUrl,
    ...local,
    credential_source: settings.credentialSource, configured: !!settings.apiKey, verified: false,
    network: flags.offline ? 'skipped' : 'checking', mcp: await handshake(cliEntry), warnings: [], errors: [] };
  const { warnings, errors } = report;
  if (!report.mcp.local_handshake) errors.push('Local MCP handshake failed.');
  if (!paths.length) warnings.push('modelsell is missing from PATH. Desktop clients may not find it.');
  if (paths.length > 1) warnings.push('Multiple CLI installations found. The first PATH entry takes priority.');
  if (paths.length && !paths[0].current) warnings.push('The first modelsell on PATH differs from this executable.');
  if (settings.stored.baseUrl && settings.stored.baseUrl !== settings.baseUrl) warnings.push('Saved credentials belong to a different API address.');
  const detected = await detectAgents(env, cwd, flags.target);
  report.clients = flags.target ? detected.clients : detected.clients.filter(c => c.detected);
  for (const c of report.clients) {
    if (!c.detected) warnings.push(c.target + ': no local installation evidence.');
    if (['conflict', 'invalid'].includes(c.registration.status)) errors.push(c.target + ': conflicting or invalid MCP configuration.');
    if (c.registration.profile && c.registration.profile !== settings.profile) warnings.push(c.target + ': MCP uses another profile.');
    if (c.config_files.length) {
      try {
        c.provider = await inspectProvider(c.target, c.config_files[0]);
        if (c.provider?.base_url && c.provider.base_url !== settings.baseUrl) warnings.push(c.target + ': configured API address differs. No credentials sent to that address.');
        if (c.provider?.profile && c.provider.profile !== settings.profile) warnings.push(c.target + ': provider uses another profile.');
        if (c.provider?.helper_found === false) errors.push(c.target + ': missing credential helper executable or script.');
      } catch { errors.push(c.target + ': provider settings could not be parsed safely.'); }
    }
  }
  if (!flags.offline) {
    let data;
    try {
      data = await catalog(client);
      report.network = data.warning ? 'partial' : 'reachable';
      report.catalog = { scope: data.scope, count: data.models.length };
      if (data.warning) warnings.push(data.warning);
      report.verified = data.scope === 'api-key';
      if (report.verified && !data.models.length) errors.push('This key has no available models.');
    } catch (error) {
      report.network = error.details?.status ? 'rejected' : 'unavailable';
      report.discovery_error = issue(error);
      errors.push('Could not verify model access. Check the API address, network, key and workspace policy.');
    }
    if (!settings.apiKey) errors.push('No key for this profile and address. Use modelsell login.');
    else {
      try {
        report.quota = quotaSummary(await client.request('/api/usage/token/'));
        if (report.quota.remaining === 0) errors.push('Key quota exhausted.');
        if (report.quota.expires_at > 0 && report.quota.expires_at <= Date.now() / 1000) errors.push('Key expired.');
      } catch (error) { report.quota_error = issue(error); warnings.push('Key quota unavailable.'); }
    }
    if (report.verified) {
      const models = agentModelsFromCatalog(data.models, data.featured);
      const selected = flags.model;
      if (selected && !models.some(m => m.id === selected)) {
        errors.push('Requested model is outside the authorized list.');
        if (/^[A-Za-z0-9][\w.:-]*$/.test(selected)) {
          try { await client.request('/v1/models/' + encodeURIComponent(selected)); }
          catch (error) { report.model_error = issue(error); }
        }
      }
      for (const c of report.clients) {
        const id = flags.target && selected || (c.provider?.base_url === settings.baseUrl && c.provider.model);
        if (!id) continue;
        c.compatibility = { model: id, ...checkAgentModel(c.target, id, models) };
        if (!c.compatibility.compatible) errors.push(c.target + ': ' + c.compatibility.reason);
        else if (!c.compatibility.verified) warnings.push(c.target + ': only partial protocol or tool metadata available.');
      }
    }
  }
  report.ok = !errors.length;
  return report;
}

export function doctorText(r) {
  const lines = [`ModelSell ${r.version} · ${r.profile} · ${r.base_url}`, r.installation + ' · ' + r.executable,
    'PATH: ' + (r.path_entries.map(p => p.path + (p.version ? ' (' + p.version + ')' : '')).join(', ') || '-'),
    `Key: ${r.credential_source} · ${r.verified ? 'verified' : 'unverified'} · Network: ${r.network}`,
    'Local MCP handshake: ' + (r.mcp.local_handshake ? 'OK' : 'failed') + ' (external clients not tested)'];
  if (r.catalog) lines.push(`Models: ${r.catalog.count} (${r.catalog.scope})`);
  if (r.quota) lines.push('Key quota: ' + (r.quota.unlimited ? 'unlimited' : r.quota.remaining));
  for (const c of r.clients) lines.push([c.target, c.evidence, 'MCP ' + c.registration.status,
    c.provider?.base_url, c.compatibility?.model || c.provider?.model, c.registration.file].filter(Boolean).join(' · '));
  for (const problem of [r.discovery_error, r.model_error, r.quota_error].filter(Boolean)) lines.push([problem.status, problem.code, problem.request_id].filter(Boolean).join(' '));
  return [...lines, ...r.warnings.map(s => '! ' + s), ...r.errors.map(s => '× ' + s)].join('\n');
}
