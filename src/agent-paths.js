import path from 'node:path';

// Shared by initial configuration and node switches. Only return files the
// provider writer manages, never paths supplied by an Agent's configuration.
export function agentPaths(home, env = {}) {
  const xdg = env.XDG_CONFIG_HOME || path.join(home, '.config');
  return {
    codex: path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'),
    claude: path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'settings.json'),
    gemini: path.join(home, '.gemini', '.env'),
    openclaw: path.join(home, '.openclaw', '.env'),
    opencode: path.join(home, '.config', 'opencode', 'opencode.json'),
    qwen: path.join(home, '.qwen', 'settings.json'),
    crush: path.join(xdg, 'crush', 'crushrc'),
    droid: path.join(home, '.factory', 'settings.json'),
    kimi: path.join(home, '.kimi', 'config.toml'),
    workbuddy: path.join(env.WORKBUDDY_CONFIG_DIR?.trim() || path.join(home, '.workbuddy'), 'models.json'),
    codebuddy: path.join(env.CODEBUDDY_CONFIG_DIR?.trim() || path.join(home, '.codebuddy'), 'models.json')
  };
}

export async function providerFile(target, paths, changes) {
  const file = paths[target];
  if (target === 'opencode' && await changes.read(file) === undefined && await changes.read(file + 'c') !== undefined) {
    return file + 'c';
  }
  return file;
}

export function shellQuote(value) {
  const text = String(value);
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}

// Droid's Windows shell command needs cmd.exe-compatible quoting. Quoting
// doesn't disable %VAR% and delayed !VAR! expansion. Reject those and script
// delimiters instead of creating a command that could use a different login.
export function cmdQuote(value) {
  const text = String(value);
  if (/[\x00-\x1f\x7f"%!\x60$]/.test(text)) return null;
  if (/^[A-Za-z0-9_./:@+=,-]+$/.test(text)) return text;
  // A trailing backslash before a closing quote must survive argv decoding.
  return '"' + text.replace(/\\+$/, tail => tail + tail) + '"';
}
