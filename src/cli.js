import { VERSION } from './version.js';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { applyConfiguration, DEFAULT_BASE_URL, DEFAULT_TARGETS, getDefaultModel } from './config-writer.js';
import { profileContext, normalizeBase, readJSON } from './api/config.js';
import { API_COMMANDS, API_HELP, hiddenKey, runAPI } from './api-cli.js';
import { checkAgentModel, loadAgentCatalog, recommendModels } from './agent-models.js';

const TRANSLATIONS = {
  en: {
    usage: 'Usage:',
    options: 'Options:',
    targetOption: '--target <list>       codex,claude,gemini,openclaw,opencode,qwen,crush,droid,kimi,workbuddy,codebuddy or all (default: all)',
    baseUrlOption: `--base-url <url>      API base URL (default: ${DEFAULT_BASE_URL})`,
    apiKeyOption: '--api-key <key>       Prefer the private prompt, or --use-login for the saved origin.',
    modelOption: '--model <model>       Use one model for all selected CLIs',
    codexModelOption: '--codex-model <name>  Model for Codex',
    claudeModelOption: '--claude-model <name> Model for Claude Code',
    geminiModelOption: '--gemini-model <name> Model for Gemini CLI',
    opencodeModelOption: '--<target>-model <name> Model for one target, e.g. --qwen-model',
    profileOption: '--profile NAME       Use and pin a saved account for credential helpers.',
    previewOption: '--dry-run            Inspect redacted file changes without writing or backing up.',
    previewIDOption: '--preview-id ID      Apply only if files and changes still match the JSON preview.',
    jsonOption: '--json               Print one non-interactive plan or result including the undo ID.',
    yesOption: '--yes                Accept defaults for omitted base URL and models',
    helpOption: '-h, --help           Show this help',
    subtitle: 'Configure Codex, Claude Code, Gemini CLI, OpenClaw, OpenCode, Qwen Code, Crush, Droid, Kimi CLI, WorkBuddy, and CodeBuddy',
    selectTargets: 'Select what you want to configure:',
    allLabel: 'All',
    allDetail: 'Configure every supported tool',
    codexDetail: 'OpenAI Codex CLI',
    claudeDetail: 'Anthropic Claude Code',
    geminiDetail: 'Google Gemini CLI',
    openclawDetail: 'OpenClaw',
    opencodeDetail: 'OpenCode',
    qwenDetail: 'Qwen Code',
    crushDetail: 'Charm Crush',
    droidDetail: 'Factory Droid',
    kimiDetail: 'Kimi Code CLI',
    workbuddyDetail: 'Tencent WorkBuddy',
    codebuddyDetail: 'Tencent CodeBuddy',
    choosePrompt: 'Choose',
    baseUrlPrompt: 'Base URL',
    apiKeyPrompt: 'API key',
    modelSuffix: 'model',
    updated: 'ModelSell configuration updated:',
    preview: 'Preview only. No files changed.',
    unknownSupport: 'protocol or tool support not verified',
    containsCredential: 'contains a credential',
    undo: 'Undo',
    chooseInvalid: 'Please choose 1-12, or type target names separated by commas, or all.',
    missingValue: 'Missing value for',
    unexpectedArgument: 'Unexpected argument',
    unknownCommand: 'Unknown command',
    unsupportedTarget: 'Unsupported target',
    requiredSuffix: 'is required. Pass --api-key or set MODELSELL_API_KEY.',
    cannotBeEmptySuffix: 'cannot be empty.'
  },
  zh: {
    usage: '用法:',
    options: '选项:',
    targetOption: '--target <list>       codex、claude、gemini、openclaw、opencode、qwen、crush、droid、kimi、workbuddy、codebuddy 或 all（默认: all）',
    baseUrlOption: `--base-url <url>      API 基础 URL（默认: ${DEFAULT_BASE_URL}）`,
    apiKeyOption: '--api-key <key>       建议在隐藏输入框填写，或用 --use-login 复用同一地址的登录。',
    modelOption: '--model <model>       为所有选中的 CLI 使用同一个模型',
    codexModelOption: '--codex-model <name>  Codex 使用的模型',
    claudeModelOption: '--claude-model <name> Claude Code 使用的模型',
    geminiModelOption: '--gemini-model <name> Gemini CLI 使用的模型',
    opencodeModelOption: '--<target>-model <name> 指定某个工具的模型，例如 --qwen-model',
    profileOption: '--profile NAME       使用指定账号，凭据助手固定使用这个账号。',
    previewOption: '--dry-run            预览脱敏的文件变更，不写文件或备份。',
    previewIDOption: '--preview-id ID      仅在文件和变更与 JSON 预览一致时写入。',
    jsonOption: '--json               非交互输出 JSON 计划或结果，实际变更附撤销编号。',
    yesOption: '--yes                对未提供的基础 URL 和模型使用默认值',
    helpOption: '-h, --help           显示帮助',
    subtitle: '配置 Codex、Claude Code、Gemini CLI、OpenClaw、OpenCode、Qwen Code、Crush、Droid、Kimi CLI、WorkBuddy 和 CodeBuddy',
    selectTargets: '请选择要配置的工具:',
    allLabel: '全部',
    allDetail: '配置全部支持的工具',
    codexDetail: 'OpenAI Codex CLI',
    claudeDetail: 'Anthropic Claude Code',
    geminiDetail: 'Google Gemini CLI',
    openclawDetail: 'OpenClaw',
    opencodeDetail: 'OpenCode',
    qwenDetail: 'Qwen Code',
    crushDetail: 'Charm Crush',
    droidDetail: 'Factory Droid',
    kimiDetail: 'Kimi Code CLI',
    workbuddyDetail: '腾讯 WorkBuddy 办公工作台',
    codebuddyDetail: '腾讯 CodeBuddy',
    choosePrompt: '请选择',
    baseUrlPrompt: '基础 URL',
    apiKeyPrompt: 'API 密钥',
    modelSuffix: '模型',
    updated: 'ModelSell 配置已更新:',
    preview: '预览完成，未写入文件。',
    unknownSupport: '协议或工具能力未完全验证',
    containsCredential: '包含密钥',
    undo: '撤销',
    chooseInvalid: '请选择 1-12，或输入以逗号分隔的工具名，或 all。',
    missingValue: '缺少参数值',
    unexpectedArgument: '不支持的参数',
    unknownCommand: '未知命令',
    unsupportedTarget: '不支持的目标',
    requiredSuffix: '为必填项。请传入 --api-key 或设置 MODELSELL_API_KEY。',
    cannotBeEmptySuffix: '不能为空。'
  }
};

function helpText(t) {
  return `
ModelSell CLI
${t.subtitle}

${t.usage}
  modelsell configure [options]
  modelsell config [options]

${t.options}
  ${t.targetOption}
  ${t.baseUrlOption}
  ${t.apiKeyOption}
  ${t.modelOption}
  ${t.codexModelOption}
  ${t.claudeModelOption}
  ${t.geminiModelOption}
  ${t.opencodeModelOption}
  ${t.profileOption}
  ${t.previewOption}
  ${t.previewIDOption}
  ${t.jsonOption}
  ${t.yesOption}
  ${t.helpOption}
${API_HELP}`.trim();
}

export async function run(argv = process.argv.slice(2), env = process.env, io = {}) {
  if (API_COMMANDS.has(argv[0])) return runAPI(argv, env, io);
  if (argv[0] === '--version') { writeLine(io, VERSION); return 0; }
  const t = getTranslations(env);
  const command = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'configure';
  const args = argv[0] && !argv[0].startsWith('-') ? argv.slice(1) : argv;
  let flags;
  try { flags = parseArgs(args, t); }
  catch (error) {
    if (!args.includes('--json')) throw error;
    // Malformed arguments can contain credentials. Do not echo their values.
    const message = error.message.startsWith(t.missingValue) ? error.message : t.unexpectedArgument;
    writeLine(io, JSON.stringify({ error: { message } }));
    return 1;
  }
  const help = helpText(t);

  if (flags.help || command === 'help') {
    writeLine(io, help);
    return 0;
  }

  if (command !== 'configure' && command !== 'config') {
    throw new Error(`${t.unknownCommand}: ${command}\n\n${help}`);
  }

  const interactive = !flags.yes && !flags.json && !flags.dryRun;
  let rl, apiKey;
  // No readline terminal may be attached while the secret is entered.
  const question = interactive ? io.question ?? (async prompt => {
    rl ||= createInterface({ input, output });
    return rl.question(prompt);
  }) : undefined;

  const redact = value => apiKey ? value.split(apiKey).join('[REDACTED]') : value;
  const printJSON = data => writeLine(io, JSON.stringify(data, (_, value) => typeof value === 'string' ? redact(value) : value, 2));
  try {
    if (flags.json && !flags.target && !flags.yes && !flags.dryRun) throw new Error('Specify --target or use --yes for all targets.');
    if (question) {
      writeLine(io, renderBanner({ color: supportsColor(env), t }));
    }

    const targets = flags.target
      ? parseTargets(flags.target, t)
      : await chooseTargets(question, io, t);
    const homeDir = resolveHomeDir(env);
    if (!homeDir) throw new Error('A user home directory is required.');
    const context = await profileContext({ ...env, HOME: homeDir }, flags.profile);
    const envKey = context.pinned ? undefined : env.MODELSELL_API_KEY;
    const useLogin = flags.useLogin || (!flags.apiKey && !envKey && (context.pinned || flags.dryRun));
    if (useLogin && (flags.apiKey || envKey)) throw new Error('Choose one credential source. Unset MODELSELL_API_KEY to use --use-login.');
    const writesLogin = targets.some(target => ['codex', 'crush', 'droid'].includes(target));
    const expectedLogin = useLogin || context.pinned || writesLogin
      ? await readJSON(path.join(context.dir, 'credentials.json'), {}) : undefined;
    const saved = useLogin || context.pinned ? expectedLogin : {};
    const defaultBase = (!context.pinned && env.MODELSELL_BASE_URL) || saved.baseUrl || DEFAULT_BASE_URL;
    const baseUrl = normalizeBase(flags.baseUrl || (question
      ? await askWithDefault(question, t.baseUrlPrompt, defaultBase)
      : defaultBase));
    if (useLogin && (!saved.apiKey || saved.baseUrl !== baseUrl)) throw new Error('No saved login for this origin. Use modelsell login privately.');
    if (context.pinned && saved.apiKey && saved.baseUrl !== baseUrl) throw new Error('This profile is already bound to another API origin. Choose a separate profile.');
    apiKey = flags.apiKey || envKey || saved.apiKey;
    if (!apiKey && !io.question && interactive) {
      rl?.close(); rl = undefined;
      apiKey = await hiddenKey(input, process.stderr);
    } else if (!apiKey) apiKey = await askRequired(question, io, t.apiKeyPrompt, t);
    if (!apiKey || /\s/.test(apiKey)) throw new Error('A single API key is required.');
    const models = {};
    const checks = {};
    const catalog = await loadAgentCatalog({ baseUrl, apiKey, fetch: io.fetch });
    const recommendations = recommendModels(catalog);

    for (const target of targets) {
      const flagName = `${target}Model`;
      const defaultModel = flags.model || flags[flagName] || getDefaultModel(target, recommendations);
      if (!defaultModel) throw new Error('No compatible authorized model for ' + displayName(target) + '. Check the key scope and protocol.');
      models[target] = flags[flagName] || flags.model || (question && !flags.yes && target !== 'openclaw'
        ? await askWithDefault(question, `${displayName(target)} ${t.modelSuffix}`, defaultModel)
        : defaultModel);
      const check = checkAgentModel(target, models[target], catalog);
      if (!check.compatible) {
        const alternative = getDefaultModel(target, recommendations);
        throw new Error('No compatible authorized model for ' + displayName(target) + '. ' + check.reason +
          (alternative ? ' Try ' + alternative + '.' : ''));
      }
      checks[target] = check;
      // Include an explicit non-featured selection with its actual routing metadata.
      if (!['codex', 'claude', 'gemini'].includes(target) && !recommendations.textModels.some(m => m.id === models[target])) {
        const item = catalog.find(m => m.id === models[target]);
        recommendations.textModels.push({ ...item, name: item.id });
      }
    }

    if (expectedLogin) await profileContext({ ...env, HOME: homeDir }, context.profile);
    const result = await applyConfiguration({
      homeDir, targets, apiKey, baseUrl, models, recommendations, env, expectedLogin,
      dryRun: flags.dryRun, previewID: flags.previewId, configDir: context.dir, profile: context.profile, rootDir: context.rootDir
    });
    const report = { ...result, profile: context.profile, base_url: baseUrl, scope: 'user', models, checks };
    const log = value => writeLine(io, redact(value));
    if (flags.json) printJSON(report);
    else {
      log(flags.dryRun ? t.preview : t.updated);
      for (const target of targets) log('- ' + displayName(target) + ': ' + models[target] + ' (' + checks[target].endpoint +
        (checks[target].verified ? ')' : ', ' + t.unknownSupport + ')'));
      for (const file of result.files) log('  ' + file.action + ' ' + file.path + ' [' + file.fields.join(', ') + ']' +
        (file.writes_credentials ? ' (' + t.containsCredential + ')' : ''));
      if (result.change_id) log(t.undo + ': modelsell undo ' + result.change_id);
    }
    return 0;
  } catch (error) {
    if (!flags.json) throw error;
    printJSON({ error: { message: error.message } });
    return 1;
  } finally {
    rl?.close();
  }
}

export function renderBanner({ color = true, t = TRANSLATIONS.en } = {}) {
  const paint = makePainter(color);
  const logo = [
    ' __  __           _      _ ____       _ _ ',
    '|  \\/  | ___   __| | ___| / ___|  ___| | |',
    '| |\\/| |/ _ \\ / _` |/ _ \\ \\___ \\ / _ \\ | |',
    '| |  | | (_) | (_| |  __/ |___) |  __/ | |',
    '|_|  |_|\\___/ \\__,_|\\___|_|____/ \\___|_|_|'
  ];

  return [
    '',
    ...logo.map((line, index) => paint(line, 36 + (index % 3))),
    paint('ModelSell CLI', 1),
    paint(t.subtitle, 2),
    ''
  ].join('\n');
}

export function renderTargetMenu(t = TRANSLATIONS.en) {
  const choices = targetChoices(t);
  return [
    t.selectTargets,
    ...choices.map((choice, index) => `${index + 1}. ${choice.label}  ${choice.detail}`),
    ''
  ].join('\n');
}

function parseArgs(args, t) {
  const flags = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
    } else if (arg === '--dry-run') {
      flags.dryRun = true;
    } else if (arg === '--json') {
      flags.json = true;
    } else if (arg === '--use-login') {
      flags.useLogin = true;
    } else if (arg === '--yes' || arg === '-y') {
      flags.yes = true;
    } else if (arg.startsWith('--')) {
      const separator = arg.indexOf('=');
      const rawKey = arg.slice(2, separator < 0 ? undefined : separator);
      const inlineValue = separator < 0 ? undefined : arg.slice(separator + 1);
      if (!['target', 'api-key', 'base-url', 'profile', 'model', 'preview-id', ...DEFAULT_TARGETS.map(target => target + '-model')].includes(rawKey)) {
        throw new Error(`${t.unexpectedArgument}: --${rawKey}`);
      }
      const key = toCamelCase(rawKey);
      const value = inlineValue ?? args[index + 1];
      if (inlineValue === undefined) index += 1;
      if (!value || value.startsWith('--')) {
        throw new Error(`${t.missingValue}: --${rawKey}`);
      }
      flags[key] = value;
    } else {
      throw new Error(`${t.unexpectedArgument}: ${arg}`);
    }
  }
  return flags;
}

function parseTargets(value = 'all', t = TRANSLATIONS.en) {
  if (value === 'all') return DEFAULT_TARGETS;
  const targets = value.split(',').map((target) => target.trim()).filter(Boolean);
  if (!targets.length) throw new Error(t.chooseInvalid);
  const unsupported = targets.filter((target) => !DEFAULT_TARGETS.includes(target));
  if (unsupported.length) {
    throw new Error(`${t.unsupportedTarget}: ${unsupported.join(', ')}`);
  }
  return [...new Set(targets)];
}

async function chooseTargets(question, io, t) {
  if (!question) return DEFAULT_TARGETS;
  writeLine(io, renderTargetMenu(t));
  const choices = targetChoices(t);

  while (true) {
    const answer = (await question(`${t.choosePrompt} [1]: `)).trim() || '1';
    const choice = choices[Number(answer) - 1];
    if (choice) return parseTargets(choice.key, t);

    const directTargets = tryParseTargets(answer, t);
    if (directTargets) return directTargets;

    writeLine(io, t.chooseInvalid);
  }
}

function tryParseTargets(value, t) {
  try {
    return parseTargets(value, t);
  } catch {
    return null;
  }
}

async function askWithDefault(question, label, defaultValue) {
  const answer = await question(`${label} [${defaultValue}]: `);
  return answer.trim() || defaultValue;
}

async function askRequired(question, io, label, t) {
  if (!question) throw new Error(`${label} ${t.requiredSuffix}`);
  while (true) {
    const answer = await question(`${label}: `);
    if (answer.trim()) return answer.trim();
    writeLine(io, `${label} ${t.cannotBeEmptySuffix}`);
  }
}

function targetChoices(t) {
  return [
    { key: 'all', label: t.allLabel, detail: t.allDetail },
    { key: 'codex', label: 'Codex', detail: t.codexDetail },
    { key: 'claude', label: 'Claude Code', detail: t.claudeDetail },
    { key: 'gemini', label: 'Gemini CLI', detail: t.geminiDetail },
    { key: 'openclaw', label: 'OpenClaw', detail: t.openclawDetail },
    { key: 'opencode', label: 'OpenCode', detail: t.opencodeDetail },
    { key: 'qwen', label: 'Qwen Code', detail: t.qwenDetail },
    { key: 'crush', label: 'Crush', detail: t.crushDetail },
    { key: 'droid', label: 'Droid', detail: t.droidDetail },
    { key: 'kimi', label: 'Kimi CLI', detail: t.kimiDetail },
    { key: 'workbuddy', label: 'WorkBuddy', detail: t.workbuddyDetail },
    { key: 'codebuddy', label: 'CodeBuddy', detail: t.codebuddyDetail }
  ];
}

function getTranslations(env) {
  return isChineseLocale(env) ? TRANSLATIONS.zh : TRANSLATIONS.en;
}

function isChineseLocale(env) {
  const locale = [
    env.LC_ALL,
    env.LC_MESSAGES,
    env.LANG,
    env.LANGUAGE
  ].filter(Boolean).join(' ').toLowerCase();
  return /\bzh\b|zh[_-]/.test(locale);
}

function toCamelCase(value) {
  return value.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

function displayName(target) {
  return {
    codex: 'Codex',
    claude: 'Claude Code',
    gemini: 'Gemini CLI',
    openclaw: 'OpenClaw',
    opencode: 'OpenCode',
    qwen: 'Qwen Code',
    crush: 'Crush',
    droid: 'Droid',
    kimi: 'Kimi CLI',
    workbuddy: 'WorkBuddy',
    codebuddy: 'CodeBuddy'
  }[target];
}

function supportsColor(env) {
  return env.NO_COLOR !== '1' && env.TERM !== 'dumb';
}

function resolveHomeDir(env) {
  if (env.HOME) return env.HOME;
  if (env.USERPROFILE) return env.USERPROFILE;
  if (env.HOMEDRIVE && env.HOMEPATH !== undefined) return `${env.HOMEDRIVE}${env.HOMEPATH}`;
  return undefined;
}

function makePainter(enabled) {
  return (text, code) => enabled ? `\u001b[${code}m${text}\u001b[0m` : text;
}

function writeLine(io, value) {
  if (io.log) {
    io.log(value);
  } else {
    console.log(value);
  }
}
