import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { configDir, profileName } from './config.js';
import { ChangeSet, editCodexMCP, parseConfig, readConfig, recordRegistration } from './changes.js';
import { withFileLock } from './file-transaction.js';

const clients = {
  "claude-code": {
    "name": "Claude Code",
    "target": "claude",
    "mode": "mcp",
    "registration": "claude mcp add modelsell -- modelsell mcp"
  },
  "codex-cli": {
    "name": "Codex CLI",
    "target": "codex",
    "mode": "mcp",
    "registration": "codex mcp add modelsell -- modelsell mcp"
  },
  "workbuddy": {
    "name": "WorkBuddy",
    "target": "workbuddy",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "gemini-cli": {
    "name": "Gemini CLI",
    "target": "gemini",
    "mode": "mcp",
    "registration": "gemini mcp add modelsell modelsell mcp"
  },
  "openclaw": {
    "name": "OpenClaw",
    "target": "openclaw",
    "mode": "mcp",
    "registration": "openclaw mcp add modelsell --command modelsell --arg mcp"
  },
  "opencode": {
    "name": "OpenCode",
    "target": "opencode",
    "mode": "mcp",
    "registration": "opencode mcp add modelsell -- modelsell mcp"
  },
  "codebuddy": {
    "name": "CodeBuddy",
    "target": "codebuddy",
    "mode": "mcp",
    "registration": "codebuddy mcp add --scope user modelsell -- modelsell mcp"
  },
  "qwen-code": {
    "name": "Qwen Code",
    "target": "qwen",
    "mode": "mcp",
    "registration": "qwen mcp add modelsell modelsell mcp"
  },
  "kimi-cli": {
    "name": "Kimi CLI",
    "target": "kimi",
    "mode": "mcp",
    "registration": "kimi mcp add --transport stdio modelsell -- modelsell mcp"
  },
  "crush": {
    "name": "Crush",
    "target": "crush",
    "mode": "mcp",
    "registration": "mcp add modelsell --type stdio --command modelsell --args mcp"
  },
  "factory-droid-cli": {
    "name": "Factory Droid",
    "target": "droid",
    "mode": "mcp",
    "registration": "droid mcp add modelsell \"modelsell mcp\""
  },
  "cursor": {
    "name": "Cursor / Grok Build",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "vscode-copilot": {
    "name": "VS Code Copilot",
    "mode": "mcp",
    "registration": {
      "servers": {
        "modelsell": {
          "type": "stdio",
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "cline": {
    "name": "Cline",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "copilot-cli": {
    "name": "GitHub Copilot CLI",
    "mode": "mcp",
    "registration": "copilot mcp add modelsell -- modelsell mcp"
  },
  "claude-desktop": {
    "name": "Claude Desktop",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "zed": {
    "name": "Zed",
    "mode": "mcp",
    "registration": {
      "context_servers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "trae": {
    "name": "TRAE IDE",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "continue": {
    "name": "Continue",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "antigravity": {
    "name": "Google Antigravity CLI",
    "mode": "mcp",
    "registration": "agy mcp add modelsell -- modelsell mcp"
  },
  "windsurf": {
    "name": "Windsurf / Devin Local",
    "mode": "mcp",
    "registration": "modelsell mcp"
  },
  "goose": {
    "name": "goose",
    "mode": "mcp",
    "registration": "modelsell mcp"
  },
  "aider": {
    "name": "Aider",
    "mode": "api"
  },
  "aionui": {
    "name": "AionUi",
    "mode": "api"
  },
  "cherry-studio": {
    "name": "Cherry Studio",
    "mode": "mcp",
    "registration": "modelsell mcp"
  },
  "hermes-agent": {
    "name": "Hermes Agent",
    "mode": "api"
  },
  "astrbot": {
    "name": "AstrBot",
    "mode": "api"
  },
  "nanobot": {
    "name": "nanobot",
    "mode": "api"
  },
  "langbot": {
    "name": "LangBot",
    "mode": "api"
  },
  "memoh": {
    "name": "Memoh",
    "mode": "api"
  },
  "pi-mono": {
    "name": "Pi",
    "mode": "api"
  },
  "oh-my-pi": {
    "name": "Oh My Pi",
    "mode": "api"
  },
  "cc-switch": {
    "name": "CC Switch",
    "mode": "api"
  },
  "fluent-read": {
    "name": "FluentRead",
    "mode": "api"
  },
  "luna-translator": {
    "name": "LunaTranslator",
    "mode": "api"
  },
  "kiro": {
    "name": "Kiro",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "kilo-code": {
    "name": "Kilo Code",
    "mode": "mcp",
    "registration": {
      "mcp": {
        "modelsell": {
          "type": "local",
          "command": [
            "modelsell",
            "mcp"
          ]
        }
      }
    }
  },
  "junie": {
    "name": "JetBrains Junie",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "codex-desktop": {
    "name": "Codex Desktop & IDE",
    "mode": "mcp",
    "registration": "codex mcp add modelsell -- modelsell mcp"
  },
  "amp": {
    "name": "Amp",
    "mode": "mcp",
    "registration": "amp mcp add modelsell -- modelsell mcp"
  },
  "warp": {
    "name": "Warp",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "jetbrains-ai-assistant": {
    "name": "JetBrains AI Assistant",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "gitlab-duo": {
    "name": "GitLab Duo",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "type": "stdio",
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "grok-build-cli": {
    "name": "Grok Build CLI",
    "mode": "mcp",
    "registration": "grok mcp add modelsell -- modelsell mcp"
  },
  "auggie": {
    "name": "Auggie CLI",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "raycast": {
    "name": "Raycast AI",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "docker-agent": {
    "name": "Docker Agent",
    "mode": "mcp",
    "registration": "toolsets:\n  - type: mcp\n    command: modelsell\n    args: [\"mcp\"]"
  },
  "copilot-cloud-agent": {
    "name": "GitHub Copilot cloud agent",
    "mode": "hosted",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "type": "stdio",
          "command": "modelsell",
          "args": [
            "mcp",
            "--read-only"
          ],
          "tools": [
            "modelsell_status",
            "modelsell_list_models",
            "modelsell_describe_model"
          ],
          "env": {
            "MODELSELL_API_KEY": "$COPILOT_MCP_MODELSELL_KEY"
          }
        }
      }
    }
  },
  "chatgpt": {
    "name": "ChatGPT",
    "mode": "remote",
    "registration": "https://modelsell.com/mcp"
  },
  "claude-web": {
    "name": "Claude Web",
    "mode": "remote",
    "registration": "https://modelsell.com/mcp"
  },
  "claude-cowork": {
    "name": "Claude Cowork",
    "mode": "remote",
    "registration": "https://modelsell.com/mcp"
  },
  "dify": {
    "name": "Dify",
    "mode": "api"
  },
  "n8n": {
    "name": "n8n AI Agent",
    "mode": "api"
  },
  "open-webui": {
    "name": "Open WebUI",
    "mode": "api"
  },
  "coze": {
    "name": "Coze / 扣子",
    "mode": "api"
  },
  "qoder": {
    "name": "Qoder IDE",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "qoder-cn": {
    "name": "Qoder CN",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "qoder-cli": {
    "name": "Qoder CLI",
    "mode": "mcp",
    "registration": "qoder mcp add modelsell -- modelsell mcp"
  },
  "qoderwork": {
    "name": "QoderWork",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "qclaw": {
    "name": "QClaw",
    "mode": "api"
  },
  "zcode": {
    "name": "ZCode",
    "mode": "mcp",
    "registration": "modelsell mcp"
  },
  "cline-cli": {
    "name": "Cline CLI",
    "mode": "mcp",
    "registration": "cline mcp install modelsell -- modelsell mcp"
  },
  "openhands-cli": {
    "name": "OpenHands CLI",
    "mode": "mcp",
    "registration": "openhands mcp add modelsell --transport stdio modelsell -- mcp"
  },
  "mistral-vibe": {
    "name": "Mistral Vibe CLI",
    "mode": "mcp",
    "registration": "vibe mcp add modelsell --transport stdio --command modelsell --arg mcp"
  },
  "lm-studio": {
    "name": "LM Studio",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "anythingllm": {
    "name": "AnythingLLM Desktop",
    "mode": "mcp",
    "registration": {
      "mcpServers": {
        "modelsell": {
          "command": "modelsell",
          "args": [
            "mcp"
          ]
        }
      }
    }
  },
  "jan": {
    "name": "Jan Desktop & Jan Agent",
    "mode": "mcp",
    "registration": "modelsell mcp"
  },
  "openai-agents-sdk": {
    "name": "OpenAI Agents SDK",
    "mode": "mcp",
    "registration": "modelsell mcp"
  },
  "claude-agent-sdk": {
    "name": "Claude Agent SDK",
    "mode": "mcp",
    "registration": "modelsell mcp"
  },
  "google-adk": {
    "name": "Google ADK",
    "mode": "mcp",
    "registration": "modelsell mcp"
  },
  "langchain": {
    "name": "LangChain",
    "mode": "mcp",
    "registration": "modelsell mcp"
  },
  "crewai": {
    "name": "CrewAI",
    "mode": "mcp",
    "registration": "modelsell mcp"
  }
};
const execute = promisify(execFile);
const automatic = new Set(['claude-code', 'codex-cli', 'workbuddy']);
const conflict = () => new Error('A different ModelSell registration exists. Review it in the client. Nothing was overwritten.');

export const AGENT_HELP = `modelsell agent [client] [--json] [--install] [--read-only]
  List clients or print a client-specific plan. No credentials are read for a static plan.
  detect      Inspect known local clients and MCP registrations.
  --installed With --install, add read-only MCP to detected, supported clients only.
  --dry-run   With --install or --remove, preview the registration change without writing.
  --profile   Bind an automatic registration to a specific CLI account.
  --install   Explicitly register local MCP in Codex CLI, Claude Code or WorkBuddy.
              Does not switch the main model. Uses modelsell on PATH unless --bundled.
  --bundled   With --install, register this packaged CLI by absolute path at user scope.
  --remove    Remove the selected client's local ModelSell MCP entry. Leaves other servers intact.
  --registration-id ID  With --remove, require the exact entry seen in detect or --dry-run.
  --read-only Register a server that exposes discovery and preview only.
  Examples:
    modelsell agent codex --json
    modelsell agent workbuddy --install
    modelsell agent openai-agents-sdk --read-only --json
    modelsell agent claude --install --read-only
    modelsell agent codex --remove --dry-run
  Sign in privately with modelsell login. Do not paste credentials into chat.`;

// Aliases point to an existing guide. They never add automatic installers.
const aliases = new Map([
  ['cursor-cli', 'grok-build-cli'], ['cursor cli', 'grok-build-cli'],
  ['lingma', 'qoder-cn'], ['通义灵码', 'qoder-cn'], ['腾讯qclaw', 'qclaw'],
  ['langgraph', 'langchain'], ['openhands', 'openhands-cli'],
  ['jan agent', 'jan'], ['jan desktop', 'jan'], ['vibe', 'mistral-vibe'],
  ['antigravity-cli', 'antigravity'], ['vscode', 'vscode-copilot'],
]);

function slugFor(id) {
  const input = id.trim().toLowerCase();
  const query = aliases.get(input) || input;
  return Object.keys(clients).find(k => k === query || clients[k].target === query || clients[k].name.toLowerCase() === query);
}

function clientPlan(slug, readOnly) {
  const client = clients[slug];
  const plan = { slug, name: client.name, mode: client.mode, install_supported: automatic.has(slug),
    guide: 'https://modelsell.com/agent-tools/' + slug, documentation: 'https://modelsell.com/docs/apps/' + slug };
  if (client.mode === 'mcp') {
    plan.registration = structuredClone(client.registration);
    if (readOnly) {
      if (slug === 'kilo-code') plan.registration.mcp.modelsell.command.push('--read-only');
      else if (slug === 'mistral-vibe') plan.registration += ' --arg=--read-only';
      else if (slug === 'docker-agent') plan.registration = plan.registration.replace('["mcp"]', '["mcp", "--read-only"]');
      else if (typeof plan.registration === 'object') Object.values(plan.registration)[0].modelsell.args.push('--read-only');
      else if (slug === 'factory-droid-cli') plan.registration = plan.registration.replace('mcp"', 'mcp --read-only"');
      else if (slug === 'crush') plan.registration += ' --args --read-only';
      else plan.registration += ' --read-only';
    }
    plan.check = ['modelsell status --json', 'modelsell models --compact --json'];
    plan.verify = 'Confirm scope=api-key. Refresh tools and call modelsell_list_models without generating content.';
  }
  if (client.mode === 'hosted') {
    plan.registration = structuredClone(client.registration);
    plan.verify = 'Preinstall CLI 0.6.0+ on the trusted runner. Store COPILOT_MCP_MODELSELL_KEY in Agents secrets. Verify the three allowed read-only tools and scope=api-key.';
  }
  if (client.mode === 'remote') {
    plan.resource_metadata = 'https://modelsell.com/.well-known/oauth-protected-resource/mcp';
    plan.expected_resource = client.registration;
    plan.authorization = 'OAuth with PKCE S256 and dynamic registration. Use the browser to grant models.read. No local API key.';
    plan.verify = 'Only proceed after metadata confirms this resource and your callback is allowed. Check modelsell_status, modelsell_list_models and remote_endpoints. Stop after the preview.';
  }
  if (client.mode === 'api') {
    plan.verify = 'Enter a limited key privately in the client credential store. Verify the console API origin, permitted model ID and protocol using the linked guide.';
  }
  if (client.target) plan.optional_provider_change = 'modelsell configure --target ' + client.target + ' --use-login';
  return plan;
}

const isMap = value => value && typeof value === 'object' && !Array.isArray(value);
function validRegistration(server, env) {
  const bundled = Boolean(process.pkg && server?.command === process.execPath && path.isAbsolute(process.execPath));
  if ((!bundled && server?.command !== 'modelsell') || !Array.isArray(server.args) || server.args[0] !== 'mcp' ||
      (server.type !== undefined && server.type !== 'stdio') || server.url !== undefined ||
      (server.disabled !== undefined && server.disabled !== false) || (server.enabled !== undefined && server.enabled !== true) ||
      (server.env !== undefined && (!isMap(server.env) || Object.keys(server.env).length))) return null;
  const args = server.args.slice(1);
  const read_only = args[0] === '--read-only';
  if (read_only) args.shift();
  if (!args.length) return { read_only, bundled };
  if (bundled && args.length === 4 && args[2] === '--config-dir' && args[3] === path.resolve(configDir(env))) args.splice(2);
  if (args.length === 2 && args[0] === '--profile') {
    try { return { read_only, bundled, profile: profileName(args[1]) }; } catch { /* foreign profile */ }
  }
  return null;
}

function allowRemoval(source, server) {
  const { info, keys, raw } = source;
  if (info.scope === 'project' || Object.keys(server).some(k => !['command','args','env','type','enabled','disabled'].includes(k))) return;
  if (info.file.endsWith('.toml')) {
    try { source.afterRemoval = editCodexMCP(info.file, raw); }
    catch { return; } // e.g. inline table. Don't guess where to cut.
  }
  info.removable = true;
  info.registration_id = createHash('sha256').update(JSON.stringify([info.file, info.scope, keys, server])).digest('hex');
}

async function registration(slug, env, cwd, preferUser = false, skipScope) {
  const home = env.HOME || env.USERPROFILE;
  if (!home || !path.isAbsolute(home)) throw new Error('An absolute user home is required.');
  const sources = [];
  if (slug === 'codex-cli') {
    sources.push([path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'), 'user', ['mcp_servers']]);
  } else if (slug === 'workbuddy') {
    const dir = env.WORKBUDDY_CONFIG_DIR || path.join(home, '.workbuddy');
    const info = await lstat(dir).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (info && !info.isDirectory()) throw new Error('Use a regular WorkBuddy configuration directory.');
    sources.push([path.join(dir, 'mcp.json'), 'user', ['mcpServers']]);
  } else if (slug === 'claude-code') {
    const config = path.join(env.CLAUDE_CONFIG_DIR || home, '.claude.json');
    sources.push([config, 'local', ['projects', cwd, 'mcpServers']],
      [path.join(cwd, '.mcp.json'), 'project', ['mcpServers']], [config, 'user', ['mcpServers']]);
  } else return { info: { status: 'unsupported', removable: false } };

  const snapshots = new Map();
  let first;
  for (const [file, scope, keys] of sources) {
    if (scope === skipScope) continue;
    if (!snapshots.has(file)) snapshots.set(file, await readConfig(file));
    const raw = snapshots.get(file);
    const empty = raw === undefined || (file.endsWith('.toml') && !raw.trim());
    const data = empty ? {} : parseConfig(file, raw);
    if (!isMap(data)) throw new Error('Expected a configuration object in ' + file);
    let servers = data;
    for (const key of keys) {
      if (!Object.hasOwn(servers, key)) { servers = {}; break; }
      servers = servers[key];
      if (!isMap(servers)) throw new Error('Invalid MCP settings. Check ' + file);
    }
    const info = { file, scope, status: 'missing', removable: false };
    const source = { info, raw, data, keys: [...keys, 'modelsell'] };
    if (!first || (preferUser && scope === 'user')) first = source;
    if (Object.hasOwn(servers, 'modelsell')) {
      const matched = validRegistration(servers.modelsell, env);
      Object.assign(info, matched ? { status: 'registered', ...matched } : { status: 'conflict' });
      if (matched) allowRemoval(source, servers.modelsell);
      return source;
    }
  }
  return first;
}

export async function inspectRegistration(slug, env, cwd) {
  return (await registration(slugFor(slug), env, cwd)).info;
}

// The desktop app can register its packaged helper without running a client
// from PATH. Never copy a command or credential from another configuration.
async function writeRegistration(source, server, env) {
  const { info: { file, scope }, raw, data, keys, afterRemoval } = source;
  const changes = new ChangeSet(configDir(env));
  if (await changes.read(file) !== raw) throw conflict();
  let after;
  if (file.endsWith('.toml')) {
    after = server ? editCodexMCP(file, raw, server) : afterRemoval;
  } else {
    const servers = keys.slice(0, -1).reduce((obj, key) => obj[key] ??= {}, data);
    if (server) servers.modelsell = server;
    else delete servers.modelsell;
    after = JSON.stringify(data, null, 2) + '\n';
  }
  await changes.stageRegistration(file, after, keys);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  return withFileLock(file + '.modelsell.lock', async () => {
    const result = await changes.finish();
    return { file, scope, changed: result.changed, change_id: result.change_id, backup: result.files[0].backup };
  });
}

async function removeRegistration(slug, flags, env, cwd) {
  const source = await registration(slug, env, cwd);
  const { info } = source;
  const id = flags['registration-id'];
  const blocked = (info.status !== 'missing' && !info.removable) ||
    (id !== undefined && id !== info.registration_id);
  const preview = { ...info, conflict: blocked, writes_credentials: false, would_change: !blocked && info.removable };
  // Claude's project or user registration can become active after deleting
  // the local one, even when both live in the same file. Never delete both.
  async function remaining(skipScope) {
    if (slug !== 'claude-code') return;
    try {
      const next = (await registration(slug, env, cwd, false, skipScope)).info;
      if (next.status !== 'missing') return next;
    } catch { return { status: 'invalid' }; }
  }
  if (flags['dry-run'] && preview.would_change) preview.remaining = await remaining(info.scope);
  if (flags['dry-run']) return { ...preview, dry_run: true, changed: false };
  if (blocked) throw new Error('MCP registration changed or is not a removable local ModelSell entry. Refresh and check the client.');
  if (!info.removable) return { ...info, changed: false };
  const result = await writeRegistration(source, undefined, env);
  return { ...result, removed: true, remaining: await remaining() };
}

async function install(slug, args, env, cwd, run, dryRun, readOnly, profile, bundled) {
  const source = await registration(slug, env, cwd, bundled);
  const { info, raw } = source;
  const { file } = info;
  const blocked = info.status === 'conflict' ||
    (info.status === 'registered' && (info.read_only !== readOnly || info.profile !== profile || info.bundled !== bundled));
  const preview = { ...info, writes_credentials: false, conflict: blocked, would_change: info.status === 'missing' };
  if (dryRun && bundled && preview.would_change && slug === 'codex-cli') {
    editCodexMCP(file, raw, { command: process.execPath, args });
  }
  if (dryRun) return { ...preview, dry_run: true, changed: false };
  if (blocked) throw conflict();
  if (info.status === 'registered') return { ...info, changed: false };

  if (bundled || slug === 'workbuddy') {
    return writeRegistration(source, { command: bundled ? process.execPath : 'modelsell', args }, env);
  }

  const binary = slug === 'codex-cli' ? 'codex' : 'claude';
  const environment = { ...env };
  delete environment.MODELSELL_API_KEY;
  try {
    await run(binary, ['mcp', 'add', 'modelsell', '--', 'modelsell', ...args],
      { cwd, env: environment, shell: false, timeout: 20000, windowsHide: true });
  } catch {
    throw new Error('Client registration failed. Check the installed client, existing servers and the manual instructions in modelsell agent ' + slug + '.');
  }
  // A native client may use a different file or change other settings. Never
  // attempt to undo an entry whose location or ownership we cannot verify.
  const manual = { changed: true, verified: false, manual_undo: binary + ' mcp remove modelsell' };
  try {
    const result = await registration(slug, env, cwd);
    if (result.info.file !== file || result.info.status !== 'registered' || result.info.profile !== profile ||
        result.info.read_only !== readOnly) return manual;
    const receipt = await recordRegistration(configDir(env), file, raw, result.raw, result.keys);
    return { changed: true, verified: true, file, scope: result.info.scope, ...receipt };
  } catch { return manual; }
}

export async function agentSetup(arg, flags, env, cwd, run = execute) {
  if (Object.keys(flags).some(k => !['target','install','read-only','json','dry-run','profile','bundled','remove','registration-id'].includes(k))) throw new Error('Unexpected option. See modelsell agent --help.');
  if (arg && flags.target) throw new Error('Choose one target.');
  const target = arg || flags.target;
  if (flags.remove && (flags.install || flags['read-only'] || flags.profile !== undefined)) throw new Error('Use --remove without --install, --profile or --read-only.');
  if (!flags.remove && flags['registration-id'] !== undefined) throw new Error('Use --registration-id with --remove.');
  if (flags.bundled && (!flags.install || !process.pkg || !path.isAbsolute(process.execPath))) throw new Error('Use --bundled with --install in a packaged ModelSell CLI.');
  if (!target && !flags.install && !flags.remove) return { clients: Object.keys(clients).map(slug => {
    const { name, mode, install_supported, guide } = clientPlan(slug, false);
    return { slug, name, mode, install_supported, guide };
  }) };
  const slug = target && slugFor(target);
  if (!slug) throw new Error('Choose a supported client from modelsell agent --json.');
  if ((flags.remove || flags.bundled) && !automatic.has(slug)) throw new Error('Choose Codex CLI, Claude Code or WorkBuddy.');
  if (flags.remove) return removeRegistration(slug, flags, env, cwd);
  const readOnly = Boolean(flags['read-only']);
  const plan = clientPlan(slug, readOnly);
  const args = readOnly ? ['mcp', '--read-only'] : ['mcp'];
  if (flags.profile !== undefined) {
    if (!automatic.has(slug)) throw new Error('Profile binding is available for automatic local registrations only.');
    plan.profile = profileName(flags.profile);
    args.push('--profile', plan.profile);
    if (flags.bundled) args.push('--config-dir', path.resolve(configDir(env)));
    if (slug === 'workbuddy') plan.registration.mcpServers.modelsell.args = args;
    else plan.registration += ' --profile ' + plan.profile;
    plan.check = plan.check.map(command => command + ' --profile ' + plan.profile);
    plan.optional_provider_change += ' --profile ' + plan.profile;
  }
  if (!flags.install || (!automatic.has(slug) && flags['dry-run'])) return { ...plan, changed: false };
  if (!automatic.has(slug)) throw new Error('Use the manual steps in ' + plan.guide);
  if (flags.bundled) plan.registration = { command: process.execPath, args };
  const result = await install(slug, args, env, cwd, run, flags['dry-run'], readOnly, plan.profile, Boolean(flags.bundled));
  return { ...plan, ...result, ...(flags['dry-run'] ? {} : {
    next: 'Restart the client, check the connection and verify access. Installation alone does not authorize model requests.'
  }) };
}
