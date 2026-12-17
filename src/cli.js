import { VERSION } from './version.js';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { applyConfiguration, DEFAULT_BASE_URL, DEFAULT_TARGETS, getDefaultModel } from './config-writer.js';
import { configDir, normalizeBase, readJSON } from './api/config.js';
import { API_COMMANDS, API_HELP, hiddenKey, runAPI } from './api-cli.js';
import { AgentAccessError, loadAgentCatalog, recommendModels } from './agent-models.js';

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
    catalogFallback: 'Model catalog unavailable; using built-in default models.',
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
    catalogFallback: '无法获取模型目录，使用内置默认模型。',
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
  const flags = parseArgs(args, t);
  const help = helpText(t);

  if (flags.help || command === 'help') {
    writeLine(io, help);
    return 0;
  }

  if (command !== 'configure' && command !== 'config') {
    throw new Error(`${t.unknownCommand}: ${command}\n\n${help}`);
  }

  const interactive = !flags.yes;
  let rl;
  // No readline terminal may be attached while the secret is entered.
  const question = io.question ?? (interactive ? async prompt => {
    rl ||= createInterface({ input, output });
    return rl.question(prompt);
  } : undefined);

  try {
    if (question) {
      writeLine(io, renderBanner({ color: supportsColor(env), t }));
    }

    const targets = flags.target
      ? parseTargets(flags.target, t)
      : await chooseTargets(question, io, t);
    if (flags.useLogin && (flags.apiKey || env.MODELSELL_API_KEY)) throw new Error('Choose one credential source. Unset MODELSELL_API_KEY to use --use-login.');
    const saved = flags.useLogin ? await readJSON(path.join(configDir(env), 'credentials.json'), {}) : {};
    const defaultBase = env.MODELSELL_BASE_URL || saved.baseUrl || DEFAULT_BASE_URL;
    const baseUrl = normalizeBase(flags.baseUrl || (question && !flags.yes
      ? await askWithDefault(question, t.baseUrlPrompt, defaultBase)
      : defaultBase));
    if (flags.useLogin && (!saved.apiKey || saved.baseUrl !== baseUrl)) throw new Error('No saved login for this origin. Use modelsell login privately.');
    let apiKey = flags.apiKey || env.MODELSELL_API_KEY || saved.apiKey;
    if (!apiKey && !io.question && interactive) {
      rl?.close(); rl = undefined;
      apiKey = await hiddenKey(input, process.stderr);
    } else if (!apiKey) apiKey = await askRequired(question, io, t.apiKeyPrompt, t);
    if (!apiKey || /\s/.test(apiKey)) throw new Error('A single API key is required.');
    const models = {};
    // Defaults follow the live catalog (and the key's model list) so new releases need no CLI update.
    let recommendations;
    try { recommendations = recommendModels(await loadAgentCatalog({ baseUrl, apiKey, fetch: io.fetch })); }
    catch (error) {
      if (error instanceof AgentAccessError || flags.useLogin) throw error;
      recommendations = recommendModels(); writeLine(io, t.catalogFallback);
    }

    for (const target of targets) {
      const flagName = `${target}Model`;
      const defaultModel = flags.model || flags[flagName] || getDefaultModel(target, recommendations);
      if (!defaultModel) throw new Error('No compatible authorized model for ' + displayName(target) + '. Check the key scope and protocol.');
      models[target] = flags[flagName] || flags.model || (question && !flags.yes && target !== 'openclaw'
        ? await askWithDefault(question, `${displayName(target)} ${t.modelSuffix}`, defaultModel)
        : defaultModel);
    }

    const results = await applyConfiguration({
      homeDir: resolveHomeDir(env),
      targets,
      apiKey,
      baseUrl,
      models,
      recommendations,
      env
    });

    writeLine(io, t.updated);
    for (const result of results) {
      writeLine(io, `- ${displayName(result.target)}: ${result.files.join(', ')}`);
    }
    return 0;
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
    } else if (arg === '--use-login') {
      flags.useLogin = true;
    } else if (arg === '--yes' || arg === '-y') {
      flags.yes = true;
    } else if (arg.startsWith('--')) {
      const separator = arg.indexOf('=');
      const rawKey = arg.slice(2, separator < 0 ? undefined : separator);
      const inlineValue = separator < 0 ? undefined : arg.slice(separator + 1);
      if (!['target', 'api-key', 'base-url', 'model', ...DEFAULT_TARGETS.map(target => target + '-model')].includes(rawKey)) {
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
