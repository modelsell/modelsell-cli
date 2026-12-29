---
name: modelsell-setup
description: Connect a client to ModelSell when the CLI, MCP server or private login is missing. Use for new setup or access verification.
---

# ModelSell CLI setup

1. Look for an existing ModelSell plugin or MCP server. Verify its origin, authenticated state and authorized model scope before installing a second copy. Use modelsell status --json and modelsell models --compact --json when using the CLI.
2. With permission, install the official modelsell-cli package with npm install -g modelsell-cli (Node.js 18+), or use the release for the user's operating system from https://github.com/modelsell/modelsell-cli/releases. Verify modelsell --version and modelsell mcp --help. Use the installed path if the desktop application cannot find the command.
3. On 0.7.0+, use modelsell agent detect and modelsell doctor --offline --json. Verify the effective profile and API origin. Preview the requested client with modelsell agent <client> --install --read-only --dry-run. Use --profile NAME to pin a saved login if requested. Keep the returned change_id after installation. Use modelsell undo CHANGE_ID --dry-run before recovery or follow manual_undo if verification failed. A local handshake does not establish that a desktop client has reconnected. On 0.6.x, modelsell agent <client> --json shows the plan. Use --install only for the requested client and --read-only for discovery and preview only. Do not replace an existing registration. For older clients, see https://modelsell.com/agent-tools. The Codex plugin includes the MCP server already.
4. When a key is needed, have the user run modelsell login in a private terminal. Never ask for a key in chat. Never print it, inspect saved credentials or write a key to a project file. Only use MODELSELL_API_KEY when securely supplied by the user.
5. Confirm authenticated=true, then check scope=api-key on model discovery. Run a synthetic dry-run with an authorized model. Report submit=false and any client restart required. Leave model generation and main provider changes to separate user requests.
