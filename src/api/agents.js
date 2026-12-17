import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import TOML from '@iarna/toml';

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
const matches = (server, args) => server?.command === 'modelsell' && JSON.stringify(server.args) === JSON.stringify(args);

export const AGENT_HELP = `modelsell agent [client] [--json] [--install] [--read-only]
  List clients or print a client-specific plan. No credentials are read for a plan.
  --install   Explicitly register local MCP in Codex CLI, Claude Code or WorkBuddy.
              Does not switch the main model. Requires modelsell on PATH.
  --read-only Register a server that exposes discovery and preview only.
  Examples:
    modelsell agent codex --json
    modelsell agent workbuddy --install
    modelsell agent openai-agents-sdk --read-only --json
    modelsell agent claude --install --read-only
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

async function existing(file, parse = JSON.parse) {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('Not a normal configuration file.');
    const raw = await readFile(file, 'utf8');
    return { raw, data: parse(raw.replace(/^\uFEFF/, '')) };
  } catch (error) {
    if (error.code === 'ENOENT') return { data: {} };
    throw new Error('Cannot safely read the existing configuration. Review it in your client.');
  }
}

async function privateFile(file, content) {
  const handle = await open(file, 'wx', 0o600);
  try { await handle.writeFile(content); }
  finally { await handle.close(); }
}

// Only WorkBuddy needs a direct file edit. Keep both the previous bytes and
// unrelated servers, never write credentials and never replace a conflicting name.
async function workBuddy(dir, args) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory()) throw new Error('Use a regular WorkBuddy configuration directory.');
  const file = path.join(dir, 'mcp.json');
  const lock = file + '.modelsell.lock';
  const guard = await open(lock, 'wx', 0o600);
  try {
    const { data, raw } = await existing(file);
    const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
    if (!object(data) || ('mcpServers' in data && !object(data.mcpServers))) throw new Error('Expected a JSON object with an mcpServers map.');
    const servers = data.mcpServers ||= {};
    if (Object.hasOwn(servers, 'modelsell')) {
      if (!matches(servers.modelsell, args)) throw conflict();
      return { changed: false, file };
    }
    servers.modelsell = { command: 'modelsell', args };
    const suffix = randomUUID();
    const backup = raw === undefined ? undefined : file + '.bak.' + suffix;
    const tmp = file + '.' + suffix + '.tmp';
    if (backup) await privateFile(backup, raw);
    try {
      await privateFile(tmp, JSON.stringify(data, null, 2) + '\n');
      if ((await existing(file)).raw !== raw) throw new Error('Configuration changed while editing. Review it and retry.');
      await rename(tmp, file);
    } finally { await unlink(tmp).catch(() => {}); }
    return { changed: true, file, backup };
  } finally {
    await guard.close();
    await unlink(lock);
  }
}

async function install(slug, args, env, cwd, run) {
  const home = env.HOME || env.USERPROFILE;
  if (!home || !path.isAbsolute(home)) throw new Error('An absolute user home is required.');
  if (slug === 'workbuddy') {
    const dir = env.WORKBUDDY_CONFIG_DIR || path.join(home, '.workbuddy');
    if (!path.isAbsolute(dir)) throw new Error('WORKBUDDY_CONFIG_DIR must be absolute.');
    return workBuddy(dir, args);
  }
  const codex = slug === 'codex-cli';
  let server;
  if (codex) {
    const config = path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml');
    if (!path.isAbsolute(config)) throw new Error('CODEX_HOME must be absolute.');
    server = (await existing(config, TOML.parse)).data?.mcp_servers?.modelsell;
  } else {
    const config = env.CLAUDE_CONFIG_DIR ? path.join(env.CLAUDE_CONFIG_DIR, '.claude.json') : path.join(home, '.claude.json');
    const { data } = await existing(config);
    const project = (await existing(path.join(cwd, '.mcp.json'))).data;
    server = data?.projects?.[cwd]?.mcpServers?.modelsell ?? project?.mcpServers?.modelsell ?? data?.mcpServers?.modelsell;
  }
  if (server !== undefined) {
    if (!matches(server, args)) throw conflict();
    return { changed: false };
  }
  const binary = codex ? 'codex' : 'claude';
  const environment = { ...env };
  delete environment.MODELSELL_API_KEY;
  try {
    // Use each client's own writer. Never invoke a shell or echo its output.
    await run(binary, ['mcp', 'add', 'modelsell', '--', 'modelsell', ...args],
      { cwd, env: environment, shell: false, timeout: 20000, windowsHide: true });
  } catch {
    throw new Error('Client registration failed. Check the installed client, existing servers and the manual instructions in modelsell agent ' + slug + '.');
  }
  return { changed: true };
}

export async function agentSetup(arg, flags, env, cwd, run = execute) {
  if (Object.keys(flags).some(k => !['target','install','read-only','json','dry-run'].includes(k))) throw new Error('Unexpected option. See modelsell agent --help.');
  if (arg && flags.target) throw new Error('Choose one target.');
  const target = arg || flags.target;
  if (!target && !flags.install) return { clients: Object.keys(clients).map(slug => {
    const { name, mode, install_supported, guide } = clientPlan(slug, false);
    return { slug, name, mode, install_supported, guide };
  }) };
  const slug = target && slugFor(target);
  if (!slug) throw new Error('Choose a supported client from modelsell agent --json.');
  const plan = clientPlan(slug, flags['read-only']);
  if (!flags.install || flags['dry-run']) return { ...plan, changed: false };
  if (!automatic.has(slug)) throw new Error('Use the manual steps in ' + plan.guide);
  const args = flags['read-only'] ? ['mcp', '--read-only'] : ['mcp'];
  const result = await install(slug, args, env, cwd, run);
  return { ...plan, ...result, next: 'Restart the client, check the connection and verify access. Installation alone does not authorize model requests.' };
}
