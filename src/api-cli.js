import { readFile, readdir, lstat, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { Client, APIError, apiURL, headersFrom, positiveNumber, businessError } from './api/client.js';
import { loadSettings, saveJSON, readJSON, manageProfiles, profileContext, profileName, OFFICIAL_NODES } from './api/config.js';
import { testNodes, switchNode } from './api/network.js';
import { parseArgs, buildInput, encodeBody, readStdin, safeObject } from './api/input.js';
import { catalog, summarizeModel } from './api/catalog.js';
import { deviceCommand, DEVICE_HELP } from './api/device.js';
import { filterModels, validateFilters } from './api/model-filter.js';
import { discover, discoveryText, DISCOVERY_HELP, validateDiscovery } from './api/discovery.js';
import { serveMCP, MCP_HELP } from './api/mcp.js';
import { protocols, resolveProtocol, prepareRequest } from './api/protocols.js';
import { completedSunoResults } from './api/suno.js';
import { bindPath } from './api/native.js';
import { taskURL, taskState, fetchTask, attachSubtasks, rememberTask, recalledTask, waitTask, extractOutputs, extractText, saveBytes, saveResponse, downloadOutputs } from './api/tasks.js';
import { consumeSSE, realtime } from './api/stream.js';
import { recommend, estimateFor, quotaSummary, taskTypes } from './api/advice.js';
import { AGENT_HELP, agentSetup } from './api/agents.js';
import { prepareDecision, normalizeDecision } from './api/decisions.js';
import { prepareMedia, mediaEndpoint } from './api/media.js';
import { recentActivity, activityText } from './api/activity.js';
import { compactResult } from './api/results.js';
import { upgradeCheck, doctor, detectAgents, detectedSetup, detectionText, doctorText } from './api/doctor.js';
import { undoChange } from './api/changes.js';
import { agentSkill } from './api/skill.js';

export const API_COMMANDS = new Set(['device', 'budget', 'receipt', 'sandbox', 'discover', 'upgrade', 'network', 'doctor', 'undo', 'profile', 'decide', 'logs', 'recommend', 'estimate', 'quota', 'agent', 'login', 'logout', 'status', 'models', 'schema', 'endpoints', 'run', 'request', 'show', 'wait', 'history', 'usage', 'price', 'download', 'upload', 'init', 'aliases', 'skill', 'realtime', 'mcp', 'auth']);
export const API_HELP = `
Model invocation / 模型调用:
  modelsell auth register --agent         Request a scoped device grant. See auth --help
  modelsell auth login --device           Claim an approved grant, separate from API keys
  modelsell auth permissions | revoke     Check or revoke a device grant
  modelsell device models                 Scoped discovery, previews and tasks. See device --help
  modelsell budget | receipt REQUEST_ID   Device allowance or request status and charges
  modelsell sandbox [MODEL_ID]            Simulate a request locally, without credentials
  modelsell discover [section] [value]     Public guides, schemas and actions. See discover --help
  modelsell upgrade --check                Check npm for updates without changing this installation
  modelsell network list | test [--json]   List official nodes or measure anonymous GET latency
  modelsell network use --profile NAME --base-url URL --yes [--from-url URL]
                                            Validate and switch a saved login and its configured agents
  modelsell doctor [--target codex] [--model ID] [--offline]  Check local setup, MCP, key and protocols
  modelsell agent detect [--target ID]      Find local clients and registration conflicts
  modelsell agent --installed --install --dry-run  Preview read-only MCP for detected clients
  modelsell undo CHANGE_ID [--dry-run]      Restore managed configuration changes
  modelsell profile list | current          Inspect logins without exposing keys
  modelsell profile add NAME [--key-stdin]  Validate a new login without switching
  modelsell profile use NAME | remove NAME  Select a profile or remove its saved login
  modelsell logs [--request-id ID] [--model ID] [--type consume|refund|error] [--limit N]
  modelsell usage --recent [--by-model]     Summarize recent key records in quota units
  modelsell decide MODEL --input TEXT --question TEXT [--question JSON] [--dry-run]
  modelsell agent [client] [--install]     Print setup instructions or register local tools
  modelsell agent <client> --remove        Remove one local ModelSell MCP registration
  modelsell login [--key-stdin]             Validate and save an API key
  modelsell models [query] [--type video]   Live catalog; --all public, --compact brief
  modelsell recommend <task>               Rank authorized models by task, without submission
  modelsell estimate MODEL_ID              Eligible rates or public base, never a final price
  modelsell quota                          API key quota only, in server units
  modelsell run [model|alias] -p "..."      Run text, image, video, audio or 3D models
  modelsell run <model> --help              Model endpoint and parameter help
  modelsell schema <model> [--json]         Live metadata + protocol defaults
  modelsell endpoints                      List protocol adapters
  modelsell show <task-id>                 Retrieve a saved task
  modelsell wait <task-id>                  Resume polling without resubmission
  modelsell request /path [options]        Native HTTP API; default method GET
  modelsell realtime <model>               WebSocket JSONL input/output
  modelsell upload --input-file asset.json POST /api/assets/upload (provider-specific)
  modelsell download <url> --output file   Save an output
  modelsell usage                          API-key quota, in server quota units
  modelsell price <model>                  Public pricing metadata (not a quote)
  modelsell history                       Locally recorded tasks
  modelsell init                          Create modelsell.json for aliases/defaults
  modelsell aliases                       List project aliases
  modelsell skill install                 Install project skill for Codex/Claude
  modelsell mcp                           MCP server (stdio) for agents; mcp --help
  modelsell status | logout                Inspect/clear model API login
  modelsell auth token                    Print the saved key (agent credential helper)

Selection options:
  Filter models with --type TYPE --modality INPUT --capability NAME --endpoint TYPE --limit 1..100 --offset N
  Tasks: ${taskTypes.join(', ')}
  --priority fit|cost|featured --modality text|image|audio|video --endpoint TYPE
  --input-tokens N --output-tokens N --quantity N --limit N --budget-usd N
  Budget filters apply to suggestions only. No billing cap is enforced.

Run options:
  -p, --prompt TEXT             Prompt shortcut for the selected protocol
  -i, --input KEY=VALUE         Repeatable native parameters; JSON values allowed
  --input-file FILE|-          Full JSON object from a file or stdin
  --endpoint TYPE              Explicit protocol (see endpoints)
  --path /PATH                 Explicit native submit path
  --file FIELD=PATH            Multipart local file (repeatable)
  --ref-image FILE|URL         Repeatable image reference for supported models
  --ref-video URL              Repeatable video reference; provider rules apply
  --ref-audio FILE|URL         Repeatable audio reference for supported models
  --compact                    Summarize saved results without inline media
  --profile NAME               Use this saved login independently of the active profile
  --legacy                     Read pre-0.7 history (default profile, local CLI only)
  --multipart                  Multipart fields without files
  --stream                     Stream text; with --json emits JSONL events
  --no-wait                    Submit and return the task ID
  --fetch-path /tasks/{task_id} Override task polling path (GET)
  --dry-run                    Preview method/path/body without submitting
  --output FILE                Save raw response (required for speech audio)
  --download DIR               Download output URLs/base64 media to a directory
  --json                       One JSON result; progress goes to stderr
  --timeout SECONDS            Request / task wait limit (default 600)
  --poll-interval SECONDS      Task polling interval (default 2)
  --base-url URL               API origin; credentials never read from projects
  -H, --header NAME:VALUE      Additional protocol header
  --force                      Allow overwriting output files

Auth: MODELSELL_PROFILE, MODELSELL_API_KEY, MODELSELL_BASE_URL; Node.js 18+ or packaged binary.
Existing modelsell configure / config commands still configure Agent tools.
`;

export async function hiddenKey(stdin, stderr) {
  if (!stdin.isTTY || !stdin.setRawMode) throw new Error('Use MODELSELL_API_KEY or login --key-stdin in non-interactive environments.');
  stderr.write('ModelSell API key (hidden): ');
  const wasRaw = stdin.isRaw;
  stdin.setRawMode(true); stdin.resume();
  return new Promise((resolve, reject) => {
    let key = '';
    const finish = (error) => {
      stdin.off('data', onData); stdin.setRawMode(wasRaw); stdin.pause(); stderr.write('\n');
      error ? reject(error) : resolve(key.trim());
    };
    const onData = chunk => {
      for (const char of chunk.toString()) {
        if (char === '\u0003') return finish(new Error('Login cancelled.'));
        if (char === '\r' || char === '\n') return finish();
        if (char === '\u007f' || char === '\b') key = key.slice(0, -1);
        else if (char >= ' ') key += char;
      }
    };
    stdin.on('data', onData);
  });
}

export async function runAPI(argv, env = process.env, io = {}) {
  const startedAt = Date.now();
  const stdout = io.stdout || process.stdout, stderr = io.stderr || process.stderr, stdin = io.stdin || process.stdin;
  const write = text => stdout.write(text);
  const emit = value => write(JSON.stringify(value, null, 2) + '\n');
  const progress = text => { if (!io.quiet) stderr.write(text + '\n'); };
  const cwd = io.cwd || process.cwd();
  let settings, submissionId, record, flags = { json: argv.includes('--json') };
  const cancellation = new AbortController();
  const cancel = () => cancellation.abort(new Error('Cancelled. Submitted tasks can still be queried.'));
  process.once('SIGINT', cancel);
  try {
    let command = argv[0];
    const device = ['device', 'budget', 'receipt', 'sandbox', 'auth'].includes(command);
    const parsed = parseArgs(argv.slice(1), {
      network: command === 'network', agent: command === 'agent', login: command === 'login',
      device, helper: command === 'mcp' || command === 'auth',
      modelFilter: command === 'models' || command === 'discover'
    });
    flags = parsed.flags;
    let [arg, ...rest] = parsed.positional;
    const output = (value, human) => flags.json ? emit(value) : write((human ?? JSON.stringify(value, null, 2)) + '\n');
    const only = (...names) => {
      const unsupported = Object.keys(flags).find(k => k !== 'json' && !names.includes(k)) ?? Object.keys(parsed.dynamic)[0];
      if (unsupported) throw new Error('Unsupported option for ' + command + ': --' + unsupported);
    };
    if (flags.help && command !== 'agent' && command !== 'mcp' && (!['run', 'schema'].includes(command) || !arg)) {
      const help = command === 'discover' ? DISCOVERY_HELP : device ? DEVICE_HELP : API_HELP;
      flags.json ? emit({ help }) : write(help);
      return 0;
    }
    if (flags.profile != null) flags.profile = profileName(flags.profile);
    if (flags['config-dir'] !== undefined) {
      if (!flags.profile || !path.isAbsolute(flags['config-dir'])) throw new Error('Use an absolute --config-dir with --profile.');
      env = { ...env, MODELSELL_CONFIG_DIR: flags['config-dir'] };
    }
    if (device && !(command === 'auth' && arg === 'token')) {
      output(await deviceCommand(command, parsed.positional, flags, only, env, { ...io, signal: cancellation.signal, progress }));
      return 0;
    }
    if (command === 'discover') {
      const section = arg ?? 'overview';
      const filters = section === 'models' ? ['type', 'modality', 'capability', 'endpoint', 'limit', 'offset'] : section === 'schema' ? ['endpoint'] : [];
      only('base-url', 'profile', 'timeout', ...filters);
      validateDiscovery(section, rest, flags);
      settings = await loadSettings(env, flags, cwd, { project: false });
      const result = await discover(settings.baseUrl, section, rest[0], flags, { fetch: io.fetch, signal: cancellation.signal });
      if (flags.json) emit(result);
      else write(discoveryText(result) + '\n');
      return 0;
    }
    if (command === 'network') {
      if (rest.length || !['list', 'test', 'use'].includes(arg)) throw new Error('Use modelsell network list | test | use.');
      const options = { fetch: io.fetch, signal: cancellation.signal };
      if (arg === 'use') {
        only('profile', 'base-url', 'from-url', 'yes', 'timeout');
        options.timeout = positiveNumber(flags.timeout, 8, '--timeout') * 1000;
        const info = await switchNode(env, flags, options);
        const synced = info.updated_agents.length
          ? '，已同步 ' + info.updated_agents.join('、') + '。\n撤销本次切换  modelsell undo ' + info.change_id
          : '。';
        output(info, info.profile + ' · ' + info.base_url + (info.changed ? '  已切换' + synced : '  已验证。'));
      } else {
        if (arg === 'test') only('timeout'); else only();
        options.timeout = positiveNumber(flags.timeout, 4, '--timeout') * 1000;
        const nodes = arg === 'test' ? await testNodes(options) : OFFICIAL_NODES;
        output({ nodes }, nodes.map(node => [
          node.is_default ? node.route + ' (默认)' : node.route, node.url,
          arg === 'list' ? node.description : (node.reachable ? node.latency_ms + ' ms' : node.error) + ' (' + node.succeeded + '/' + node.attempts + ')'
        ].join('\t')).join('\n'));
      }
      return 0;
    }
    if (command === 'upgrade') {
      only('check', 'timeout');
      if (arg || !flags.check) throw new Error('Use modelsell upgrade --check.');
      const info = await upgradeCheck(env, io.fetch, positiveNumber(flags.timeout, 8, '--timeout') * 1000);
      output(info, [info.executable, 'Current ' + info.current + ' · latest ' + info.latest + ' · ' + info.installation,
        info.path_entries.length > 1 ? 'Multiple installations on PATH. First match: ' + info.path_entries[0].path : '',
        info.update_available ? info.instructions : 'No newer stable release found.'].filter(Boolean).join('\n'));
      return 0;
    }
    if (flags.check) throw new Error('Use --check with upgrade.');
    let adding = false;
    if (command === 'profile') {
      if (rest.length > 1) throw new Error('Supply just one profile name.');
      if (arg !== 'add') {
        only();
        const info = await manageProfiles(arg, rest[0], env, io.now);
        output(info, info.profiles?.map(p => (p.profile === info.effective ? '* ' : '  ') + p.profile + '\t' +
          (p.base_url || '(no saved API key)') + '\tdevice ' + p.device_status).join('\n'));
        return 0;
      }
      only('key-stdin', 'base-url', 'timeout');
      flags.profile = profileName(rest[0]);
      command = 'login'; adding = true; arg = undefined; rest = [];
    }
    if (rest.length) throw new Error('Too many positional arguments.');
    if (command === 'undo') {
      only('dry-run');
      output(await undoChange(arg, { env, cwd, dryRun: Boolean(flags['dry-run']), execute: io.execute }));
      return 0;
    }
    if (flags.legacy && (io.mcp || !['show', 'wait', 'history'].includes(command))) throw new Error('--legacy is only for local task retrieval.');
    if (flags.question && command !== 'decide') throw new Error('Use --question with decide.');
    if ((command !== 'run' || flags.path) && ['ref-image','ref-audio','ref-video'].some(k => flags[k])) throw new Error('Use media references with run.');
    if ((flags['by-model'] || flags.recent || flags['request-id'] !== undefined) && !['logs','usage'].includes(command)) throw new Error('Use filters with logs or usage --recent.');
    if (flags.model !== undefined && !['logs','usage','doctor'].includes(command)) throw new Error('Pass the model ID as a positional argument.');
    if (flags.offline && command !== 'doctor' || flags.installed && command !== 'agent') throw new Error('Use --offline with doctor or --installed with agent.');
    if (flags['dry-run'] && !['agent','run','decide','request','upload','realtime'].includes(command)) throw new Error('This command does not support --dry-run.');
    if (command === 'models') validateFilters(flags);
    if (!['recommend', 'estimate'].includes(command) && ['priority', 'modality', 'budget-usd', 'input-tokens', 'output-tokens', 'quantity']
      .some(key => flags[key] !== undefined && !(command === 'models' && key === 'modality'))) {
      throw new Error('Selection and budget flags do not limit submissions. Use recommend or estimate first.');
    }
    if (command === 'agent') {
      if (flags.help) { flags.json ? emit({ help: AGENT_HELP }) : write(AGENT_HELP + '\n'); return 0; }
      if (Object.keys(parsed.dynamic).length) throw new Error('Unknown option. See modelsell agent --help.');
      if (arg === 'detect' || flags.installed) {
        if (arg && arg !== 'detect') throw new Error('Use --target with --installed.');
        if (arg === 'detect' && !flags.install) only('target', 'installed');
        else only('target', 'installed', 'install', 'dry-run', 'read-only', 'profile');
        const detected = await detectAgents(env, cwd, flags.target);
        if (flags.install) {
          const summary = await detectedSetup(detected, flags, env, cwd, io.execute);
          output(summary);
          return summary.results.some(item => item.status === 'failed') ? 1 : 0;
        }
        output(detected, detectionText(detected));
        return 0;
      }
      const result = await agentSetup(arg, flags, env, cwd, io.execute);
      if (result.clients && !flags.json) write(result.clients.map(({ slug, name, mode }) => [slug, name, mode].join('\t')).join('\n') + '\n');
      else emit(result);
      return 0;
    }
    if (flags.install || (flags['read-only'] && command !== 'mcp')) throw new Error('Use --install with agent and --read-only with agent or mcp.');
    if (command === 'mcp') {
      if (flags.help) { flags.json ? emit({ help: MCP_HELP }) : write(MCP_HELP); return 0; }
      only('base-url', 'read-only', 'profile', 'config-dir');
      if (arg) throw new Error('Use modelsell mcp [--base-url URL] [--read-only] [--profile NAME [--config-dir DIR]].');
      return await serveMCP({ runAPI, env, flags, stdin, stdout, stderr, cwd, fetch: io.fetch });
    }
    if (['doctor','login','logout','logs','usage','status'].includes(command) && arg) throw new Error('Unexpected positional argument.');
    if (command === 'login') only('key-stdin', 'base-url', 'from-url', 'timeout', 'profile');
    if (command === 'logout') only('profile');
    if (command === 'doctor') only('target', 'model', 'profile', 'base-url', 'offline', 'timeout');
    if (!['run', 'request', 'upload', 'realtime'].includes(command) && Object.keys(parsed.dynamic).length) throw new Error(`Unknown option: ${Object.keys(parsed.dynamic)[0]}`);
    settings = await loadSettings(env, flags, cwd, { project: ['run', 'schema', 'price', 'aliases', 'decide'].includes(command) });
    if (flags.legacy) {
      if (settings.profile !== 'default') throw new Error('Legacy tasks are only available to the default profile.');
      settings.taskDir = path.join(settings.rootDir, 'tasks');
    }
    const timeout = positiveNumber(flags.timeout, command === 'doctor' ? 8 : 600, '--timeout') * 1000;
    const interval = positiveNumber(flags['poll-interval'], 2, '--poll-interval') * 1000;
    const client = new Client(settings, { timeout, fetch: io.fetch, signal: cancellation.signal });
    const headers = headersFrom(flags);
    if (command === 'doctor') {
      const report = await doctor({ settings, client, env, cwd, flags, cliEntry: io.cliEntry });
      output(report, doctorText(report));
      return report.ok ? 0 : 1;
    }

    if (command === 'auth') {
      // Credential helper for agents (Codex model_providers.<id>.auth); prints only the key.
      only('base-url', 'profile', 'config-dir');
      if (arg !== 'token' || rest.length) throw new Error('Use modelsell auth token [--base-url URL].');
      if (!settings.apiKey) throw new Error('No API key for this API origin. Run modelsell login or modelsell configure.');
      write(settings.apiKey + '\n'); return 0;
    }
    if (command === 'status') {
      output({ profile: settings.profile, base_url: settings.baseUrl, authenticated: Boolean(settings.apiKey), credential_source: settings.credentialSource, config_dir: settings.dir }); return 0;
    }
    if (command === 'login') {
      if (adding && settings.stored.apiKey) throw new Error('Profile already exists. Use login --profile NAME to refresh it.');
      if (flags['from-url'] !== undefined && (!settings.stored.apiKey || settings.stored.baseUrl !== flags['from-url'] ||
          settings.baseUrl !== settings.stored.baseUrl)) throw new Error('登录或节点已变更，请刷新后重试。');
      const apiKey = (flags['key-stdin'] ? await readStdin(stdin) : (!settings.pinned && env.MODELSELL_API_KEY) || await hiddenKey(stdin, stderr)).trim();
      if (!apiKey || /\s/.test(apiKey)) throw new Error('Enter a single non-empty API key.');
      client.apiKey = apiKey; settings.apiKey = apiKey;
      const validation = await client.request('/v1/models');
      if (!Array.isArray(validation.data)) throw new Error('API key validation returned an invalid model list.');
      await profileContext(env, settings.profile);
      await saveJSON(path.join(settings.dir, 'credentials.json'), { baseUrl: settings.baseUrl, apiKey }, { expected: settings.stored });
      output({ authenticated: true, profile: settings.profile, base_url: settings.baseUrl }, 'API key validated and saved for ' + settings.profile + '.'); return 0;
    }
    if (command === 'logout') {
      await saveJSON(path.join(settings.dir, 'credentials.json'), {}, { expected: settings.stored });
      output({ stored_credentials_removed: true, profile: settings.profile, environment_key_active: settings.credentialSource === 'environment' }); return 0;
    }
    if (command === 'init') {
      const file = path.join(cwd, 'modelsell.json');
      await saveBytes(file, JSON.stringify({ defaultModel: flags['default-model'] || '', aliases: {} }, null, 2) + '\n', flags.force);
      output({ file }); return 0;
    }
    if (command === 'aliases') { output(settings.project.aliases || {}); return 0; }
    if (command === 'skill') {
      if (arg !== 'install') throw new Error('Use modelsell skill install [--target codex|claude|all].');
      const targets = flags.target || 'all';
      if (!['all', 'codex', 'claude'].includes(targets)) throw new Error('Skill target must be codex, claude, or all.');
      const files = (targets === 'all' ? ['.agents', '.claude'] : [targets === 'codex' ? '.agents' : '.claude']).map(d => path.join(cwd, d, 'skills/modelsell/SKILL.md'));
      for (const file of files) {
        let current; try { current = await readFile(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        if (current !== undefined && current !== agentSkill && !flags.force) throw new Error(`Skill already exists: ${file}. Use --force to replace it.`);
      }
      for (const file of files) await saveBytes(file, agentSkill, true);
      output({ files }); return 0;
    }
    if (command === 'quota') { output(quotaSummary(await client.request('/api/usage/token/'))); return 0; }
    if (command === 'recommend' || command === 'estimate') {
      if (!settings.apiKey) throw new Error('Sign in privately with modelsell login to check permitted models.');
      if (flags.all) throw new Error('This command requires the authorized model list.');
      const data = await catalog(client);
      output(command === 'recommend' ? recommend(data, arg, flags) : estimateFor(data, arg, flags));
      return 0;
    }
    if (command === 'logs' || command === 'usage' && (flags.recent || flags['by-model'] || flags.model != null || flags['request-id'] != null || flags.type || flags.limit)) {
      only('profile','base-url','timeout','recent','by-model','type','limit','model','request-id');
      const activity = await recentActivity(client, flags, { usage: command === 'usage' });
      output(activity, activityText(activity));
      return 0;
    }
    if (command === 'usage') { output(await client.request('/api/usage/token/')); return 0; }
    if (command === 'history') {
      const dir = settings.taskDir;
      let names = []; try { names = await readdir(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      const records = await Promise.all(names.filter(n => n.endsWith('.json')).map(n => readJSON(path.join(dir, n), null)));
      output({ scope: 'local', profile: settings.profile, legacy: Boolean(flags.legacy), tasks: records.filter(r => r?.base_url === settings.baseUrl).sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))).slice(0, positiveNumber(flags.limit, 20, '--limit')).map(({ raw, ...r }) => r) }); return 0;
    }
    if (command === 'download') {
      if (!arg || !flags.output) throw new Error('Use modelsell download URL --output FILE.');
      const url = new URL(arg), base = new URL(settings.baseUrl);
      let response, cleanup = () => {};
      if (url.origin === base.origin) {
        const basePath = base.pathname.replace(/\/$/, '');
        if (!url.pathname.startsWith(basePath + '/')) throw new Error('Download path is outside API base.');
        ({ response, cleanup } = await client.request(url.pathname.slice(basePath.length) + url.search, { raw: true }));
      } else {
        if (url.protocol !== 'https:' || url.username || url.password) throw new Error('External download requires an HTTPS URL without credentials.');
        response = await client.fetch(url, { redirect: 'error', signal: AbortSignal.timeout(timeout) });
      }
      try {
        if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
        output({ file: await saveResponse(path.resolve(cwd, flags.output), response, flags.force) });
      } finally { cleanup(); }
      return 0;
    }
    if (command === 'realtime') {
      if (!arg) throw new Error('Use modelsell realtime MODEL.');
      const { models, endpoints } = await catalog(client, { all: true });
      const entry = models.find(m => m.id === arg);
      // Unlisted OpenAI-compatible realtime models still accept the original bridge.
      const endpoint = resolveProtocol(arg, entry, endpoints, flags.endpoint || (!entry ? 'realtime' : undefined));
      if (!endpoint.websocket) throw new Error('Choose an advertised WebSocket endpoint with --endpoint.');
      if (entry && flags.endpoint && flags.endpoint !== 'realtime' && !entry.supported_endpoint_types?.includes(flags.endpoint)) throw new Error('This model does not advertise the selected WebSocket endpoint.');
      if (Object.keys(parsed.dynamic).some(key => key !== 'voice_id') || flags['input-file'] || flags.input || flags.file || flags.prompt !== undefined) throw new Error('Use --voice-id for the URL and send native JSONL events on stdin.');
      const socketPath = bindPath(endpoint.path, arg, parsed.dynamic);
      apiURL(settings.baseUrl, socketPath);
      if (flags['dry-run']) { output({ model: arg, endpoint: endpoint.type, method: 'GET', path: socketPath, transport: 'websocket', submit: false }); return 0; }
      await realtime(client, arg, { stdin, write, signal: cancellation.signal, headers, route: socketPath, beta: endpoint.type === 'realtime' }); return 0;
    }

    let model, protocol, body, route, method = 'POST', decision;
    if (['show', 'wait'].includes(command)) {
      if (!arg) throw new Error('A task ID is required.');
      record = await recalledTask(settings, arg);
      if (record && record.base_url !== settings.baseUrl) throw new Error('Task belongs to a different API origin.');
      if (flags['fetch-path']) record = { created_at: new Date().toISOString(), ...record, id: arg, fetch_path: taskURL(flags['fetch-path'], arg), ...(record?.fetch_template ? { fetch_template: flags['fetch-path'] } : {}), fetch_method: 'GET' };
      if (!record?.fetch_path) throw new Error('Task is not in local history. Supply --fetch-path /path/{task_id}.');
      record.raw = await fetchTask(client, record);
      const raw = command === 'wait' ? await poll(record) : record.raw;
      await finish(raw, record.model, record);
      return 0;
    }
    if (['request', 'upload'].includes(command)) {
      route = flags.path || (command === 'upload' ? '/api/assets/upload' : arg);
      if (!route) throw new Error('Use modelsell request /path.');
      method = (flags.method || (command === 'upload' ? 'POST' : 'GET')).toUpperCase();
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)) throw new Error('Unsupported HTTP method.');
      body = await buildInput(flags, parsed.dynamic, {}, stdin, cwd);
      if (['GET', 'HEAD'].includes(method) && (Object.keys(body).length || flags.file?.length || flags.multipart)) throw new Error('GET/HEAD cannot send a body; use query parameters in the path.');
    } else {
      const data = await catalog(client, { all: flags.all || ['price', 'endpoints'].includes(command) || flags.help });
      if (data.warning) progress(data.warning);
      if (command === 'models') {
        const { models, total } = filterModels(data.models, arg, flags);
        output({ scope: data.scope, ...(flags.limit || flags.offset ? { total } : {}), ...(flags.offset ? { offset: Number(flags.offset) } : {}), models: flags.compact ? models.map(summarizeModel) : models }, models.map(m => `${m.id}\t${m.category || ''}\t${(m.supported_endpoint_types || []).join(',')}`).join('\n')); return 0;
      }
      if (command === 'endpoints') { output({ protocol_adapters: protocols, live_endpoints: data.endpoints }); return 0; }
      const token = arg || settings.project.defaultModel;
      const alias = settings.project.aliases?.[token];
      model = alias?.model || token;
      if (!model || typeof model !== 'string') throw new Error('Specify a model ID or set defaultModel in modelsell.json.');
      if (command === 'decide') {
        decision = await prepareDecision({ data, model, flags: alias?.endpoint && !flags.endpoint ? { ...flags, endpoint: alias.endpoint } : flags, stdin, cwd });
        ({ route, method, body } = decision);
      } else {
        const entry = data.models.find(m => m.id === model);
        if (!flags.path && entry?.protocol_scope === 'key-groups' && ['schema', 'run'].includes(command)) {
          const endpoints = entry.supported_endpoint_types;
          const chosen = flags.endpoint || alias?.endpoint;
          if (!endpoints.length) throw new Error('No compatible endpoint for the key’s eligible groups.');
          if (chosen && !endpoints.includes(chosen) && chosen !== resolveProtocol(model, entry, data.endpoints).type) throw new Error('The selected endpoint is not listed for this key’s eligible groups.');
        }
        if (io.mcp && command === 'run' && (!entry || (data.scope !== 'api-key' && !flags['dry-run']))) {
          throw new Error('Select a listed model. Sign in privately and call modelsell_list_models before submitting.');
        }
        if (!entry && !['schema', 'price'].includes(command) && !flags.help && !flags.endpoint && !flags.path) throw new Error(`Model ${model} is not in the available catalog. Check models or explicitly select --endpoint.`);
        if (command === 'price') {
          if (!entry) throw new Error('No public pricing metadata for this model.');
          output({ model, kind: 'public-pricing-metadata', quote: false, note: 'Group/account-specific prices and usage determine the actual charge. Ratios and quotas are server units.', pricing: entry }); return 0;
        }
        protocol = flags.path ? { type: 'native', path: flags.path, method: flags.method || 'POST', parameters: {} } : resolveProtocol(model, entry, data.endpoints, flags.endpoint || alias?.endpoint || mediaEndpoint(model, entry, flags));
        if (command === 'schema' || flags.help) {
          const info = { model, scope: data.scope, endpoint: protocol, model_metadata: entry || null, note: 'Endpoint schemas may be partial. -i and --input-file pass native fields unchanged.' };
          output(info, `${model}\n${protocol.method} ${protocol.path}\nSchema: ${protocol.schema_source || 'native'} (may be partial)\n` + Object.entries(protocol.parameters || {}).map(([k, s]) => `  --${k.replaceAll('_', '-')}\t${s.type || 'any'}${s.required ? ' (required)' : ''}\t${s.description || ''}${s.enum ? ' [' + s.enum.join(', ') + ']' : ''}`).join('\n') + '\nUse -i key=value or --input-file FILE for all native fields.'); return 0;
        }
        if (protocol.websocket) throw new Error(`Use modelsell realtime ${model} --endpoint ${protocol.type} for JSONL WebSocket events.`);
        body = await buildInput(flags, parsed.dynamic, safeObject(alias?.input || {}), stdin, cwd, protocol.parameters);
        body = await prepareMedia(protocol, model, body, flags, {
          cwd, entry, mcp: io.mcp, endpoints: data.endpoints, selected: flags.endpoint || alias?.endpoint
        });
        ({ route, body } = prepareRequest(protocol, model, body, flags.stream));
        method = protocol.method || 'POST';
        if (protocol.multipart) flags.multipart = true;
        if (protocol.binary && !flags.output && !flags['dry-run']) throw new Error('This endpoint returns binary data. Specify --output FILE before submitting.');
        if (protocol.fileField && !(flags.file || []).some(f => f.startsWith(protocol.fileField + '='))) throw new Error(`This endpoint requires --file ${protocol.fileField}=PATH.`);
      }
    }
    if (/[{}]/.test(route)) throw new Error('Unresolved URL parameter. Supply a complete path.');
    apiURL(settings.baseUrl, route);
    const pollingPath = flags['fetch-path'] || protocol?.fetch_path;
    if (pollingPath) apiURL(settings.baseUrl, taskURL(pollingPath, 'preview'));
    if (flags.stream && (flags.output || flags.download)) throw new Error('Use shell redirection for streams; --output/--download are for non-stream responses.');
    if (flags['dry-run']) { output({ model, ...(decision ? { endpoint: decision.endpoint } : {}), method, path: route, body, files: flags.file || [], multipart: Boolean(flags.multipart), submit: false }); return 0; }
    if (flags.output) {
      const file = path.resolve(cwd, flags.output);
      try {
        const stat = await lstat(file);
        if (!flags.force || !stat.isFile()) throw new Error(`Output already exists: ${file}. Choose a new file or use --force for regular files.`);
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      // Check the nearest existing parent before a potentially billable submission.
      let parent = path.dirname(file);
      while (true) {
        try { await access(parent, constants.W_OK); break; }
        catch (error) { if (error.code !== 'ENOENT' || parent === path.dirname(parent)) throw error; parent = path.dirname(parent); }
      }
    }
    const encoded = decision ? JSON.stringify(body) : ['GET', 'HEAD'].includes(method) ? undefined : await encodeBody(body, flags, cwd, { expandFiles: !io.mcp });
    const { response, cleanup } = await client.request(route, { method, body: encoded, headers: { ...protocol?.headers, ...headers }, raw: true });
    submissionId = client.lastRequestId;
    const trace = submissionId ? { request_id: submissionId } : {};
    if (submissionId && !flags.json) progress('Request ID: ' + submissionId);
    try {
      const contentType = response.headers.get('content-type') || '';
      if (decision && !/[/+]json(?:\s*;|$)/i.test(contentType)) throw new Error('Expected a JSON decision response.');
      if (contentType.includes('text/event-stream')) {
        if (submissionId && flags.json) write(JSON.stringify({ type: 'modelsell.request', ...trace }) + '\n');
        await consumeSSE(response, { json: flags.json, write }); return 0;
      }
      if (!contentType.includes('json')) {
        if (flags.output) {
          const saved = { model, ...trace, file: await saveResponse(path.resolve(cwd, flags.output), response, flags.force),
            content_type: contentType || 'application/octet-stream' };
          output(flags.compact || io.compactMedia ? await compactResult(saved, settings, true) : saved);
        }
        else if (/^(text\/|$)/.test(contentType)) { const text = await response.text(); output({ ...trace, response: text }, text); }
        else throw new Error('Binary response requires --output FILE.');
        return 0;
      }
      let raw = await response.json();
      cleanup();
      const error = businessError(raw);
      if (error) throw new APIError(error, { code: raw.error?.code, response: raw });
      const state = taskState(raw, protocol?.type);
      const fetchPath = pollingPath;
      if (fetchPath?.includes('{request_id}') && raw.request_id) state.id = raw.request_id;
      // An image request ID is not always a task ID; only poll pending/task-shaped responses.
      const pending = state.id && fetchPath && (flags['fetch-path'] || (fetchPath.includes('{request_id}') && raw.request_id) || state.status || raw.task_id || raw.taskId || typeof raw.data === 'string' || typeof raw.result === 'string' || raw.output?.task_id || raw.data?.task_id || ['seedance2-native-video', 'videos', 'openai-video', 'dashscope.tripo.3d', 'suno-proxy', 'tencent.tokenhub.3d', 'volcengine.ark.3d'].includes(protocol?.type));
      if (pending) {
        record = { ...trace, id: String(state.id), model, endpoint: protocol?.type, fetch_path: taskURL(fetchPath, state.id), fetch_method: protocol?.fetch_method || 'GET', created_at: new Date().toISOString(), raw };
        attachSubtasks(record, state, fetchPath);
        try { await rememberTask(settings, record); }
        catch (error) { throw new APIError(`Task submitted, but local history could not be saved: ${error.message}`, { task_id: record.id, fetch_path: record.fetch_path }); }
        progress(`Task submitted: ${record.id}. Resume: modelsell wait ${record.id}`);
        if (!flags['no-wait']) raw = await poll(record);
      }
      await finish(raw, model, record);
    } finally { cleanup(); }
    return 0;

    async function poll(task) {
      try { return await waitTask(client, task, { timeout, interval, signal: cancellation.signal, progress }); }
      catch (error) {
        if (error.details?.response) await rememberTask(settings, { ...task, status: taskState(error.details.response, task.endpoint).status, raw: error.details.response });
        throw error;
      }
    }

    async function finish(raw, modelName, task) {
      const state = taskState(raw, task?.endpoint);
      if (task) await rememberTask(settings, { ...task, status: state.status, raw });
      if (state.failed) throw new APIError(state.reason || 'Task failed.', { task_id: task?.id || state.id, response: raw });
      const media = task?.endpoint === 'suno-proxy' ? completedSunoResults(raw) : raw;
      const result = { ...(modelName ? { model: modelName } : {}), ...(task ? { task_id: task.id, status: state.status || 'submitted', fetch_path: task.fetch_path } : {}), elapsed_ms: Date.now() - startedAt, outputs: extractOutputs(media), response: raw };
      if (task?.task_ids) result.task_ids = task.task_ids;
      if (submissionId || task?.request_id) result.request_id = submissionId || task.request_id;
      if (task?.query_request_id) result.query_request_id = task.query_request_id;
      if (decision) Object.assign(result, normalizeDecision(raw, decision));
      if (flags.output) result.file = await saveBytes(path.resolve(cwd, flags.output), JSON.stringify(raw, null, 2) + '\n', flags.force);
      if (flags.download) result.files = await downloadOutputs(client, media, flags.download, cwd, flags.force);
      if (!decision && (flags.compact || io.compactMedia)) {
        const compact = await compactResult(result, settings, flags.compact);
        if (compact) { output(compact); return; }
      }
      output(result, extractText(raw) || result.outputs.join('\n') || JSON.stringify(result, null, 2));
    }
  } catch (error) {
    let message = error.message || String(error);
    const redact = value => {
      const secrets = [settings?.apiKey, env.MODELSELL_API_KEY].filter(Boolean);
      return JSON.parse(JSON.stringify(value, (_, item) => {
        if (typeof item !== 'string') return item;
        for (const secret of secrets) item = item.split(secret).join('[REDACTED]');
        return item;
      }));
    };
    const details = { ...error.details };
    if (record && details.request_id) details.query_request_id = details.request_id;
    if (record) {
      details.task_id ??= record.id;
      details.query_request_id ??= record.query_request_id;
      details.request_id = record.request_id;
    }
    if (submissionId) details.request_id ??= submissionId;
    if (io.mcp || flags.compact) delete details.response;
    const failure = redact({ error: { message, ...details } });
    if (flags.json) {
      if (flags.stream || argv[0] === 'realtime') write(JSON.stringify(failure) + '\n');
      else emit(failure);
    } else {
      const e = failure.error;
      stderr.write('Error: ' + e.message + (e.task_id ? ' (task: ' + e.task_id + ')' : '') +
        (e.request_id ? ' (request: ' + e.request_id + ')' : '') + (e.query_request_id ? ' (query: ' + e.query_request_id + ')' : '') + '\n');
    }
    return cancellation.signal.aborted ? 130 : 1;
  } finally { process.removeListener('SIGINT', cancel); }
}
