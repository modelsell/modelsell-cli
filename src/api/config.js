import { readFile, mkdir, writeFile, rename, chmod, unlink, lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import nodes from './nodes.cjs';
import { withCredentialLock, withFileLock } from './file-transaction.js';
import { deviceProfileStatus } from './device-auth.js';

export const OFFICIAL_NODES = Object.freeze(nodes.map(node => Object.freeze({ ...node })));
export const DEFAULT_BASE_URL = OFFICIAL_NODES.find(node => node.is_default).url;
export const isOfficialNode = url => OFFICIAL_NODES.some(node => node.url === url);

export function configDir(env) {
  const xdg = env.XDG_CONFIG_HOME || path.join(env.HOME || env.USERPROFILE || os.homedir(), '.config');
  return path.resolve(env.MODELSELL_CONFIG_DIR || path.join(xdg, 'modelsell'));
}

export async function readJSON(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw new Error(`Cannot read ${file}. Check the file format and permissions.`); }
}

export async function saveJSON(file, value, { expected } = {}) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await chmod(tmp, 0o600);
    await withCredentialLock(file, async () => {
      // The login may have changed while the server was validating the key.
      if (expected !== undefined) {
        await checkProfilePath(file, false);
        if (!isDeepStrictEqual(await readJSON(file, {}), expected)) {
          throw new Error('登录信息已变更，请刷新后重试。');
        }
      }
      await rename(tmp, file);
    });
  } finally { await unlink(tmp).catch(() => {}); }
}

export function normalizeBase(value) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash) throw new Error('Base URL must not contain credentials, query parameters, or fragments.');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('Use HTTPS for the API URL (HTTP is allowed on localhost).');
  }
  return url.toString().replace(/\/+$/, '').replace(/\/v1$/, '');
}

export function profileName(value) {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,47}$/i.test(value) ||
      /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(value)) {
    throw new Error('Invalid profile name. Use 1–48 letters, digits, "_" or "-", starting with a letter or digit.');
  }
  return value.toLowerCase();
}

async function checkProfilePath(file, directory) {
  const info = await lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (info && !(directory ? info.isDirectory() : info.isFile())) throw new Error('Expected a regular profile path: ' + file);
}

export async function profileContext(env, name) {
  const rootDir = configDir(env);
  const selected = name ?? env.MODELSELL_PROFILE;
  const active = selected ?? (await readJSON(path.join(rootDir, 'active-profile.json'), {})).profile ?? 'default';
  const profile = profileName(active);
  const pinned = selected != null || profile !== 'default';
  const dir = profile === 'default' ? rootDir : path.join(rootDir, 'profiles', profile);
  if (profile !== 'default') {
    await checkProfilePath(path.dirname(dir), true);
    await checkProfilePath(dir, true);
  }
  await checkProfilePath(path.join(dir, 'credentials.json'), false);
  return { profile, pinned, dir, rootDir };
}

export async function manageProfiles(action = 'list', name, env, now = Date.now) {
  const rootDir = configDir(env);
  const current = path.join(rootDir, 'active-profile.json');
  const active = profileName((await readJSON(current, {})).profile ?? 'default');
  const effective = profileName(env.MODELSELL_PROFILE ?? active);
  async function describe(name) {
    const { dir, profile } = await profileContext(env, name);
    const { apiKey, baseUrl } = await readJSON(path.join(dir, 'credentials.json'), {});
    return { profile, configured: Boolean(apiKey), base_url: baseUrl ? normalizeBase(baseUrl) : null,
      device_status: await deviceProfileStatus(dir, now) };
  }
  if (action === 'current' && !name) return { active, effective, ...await describe(effective) };
  if (action === 'list' && !name) {
    const parent = path.join(rootDir, 'profiles');
    await checkProfilePath(parent, true);
    const entries = await readdir(parent, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const profiles = [await describe('default')];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name === 'default') continue;
      try { if (profileName(entry.name) !== entry.name) continue; } catch { continue; }
      const item = await describe(entry.name);
      if (item.configured || item.device_status !== 'none' || [active, effective].includes(entry.name)) profiles.push(item);
    }
    return { active, effective, profiles };
  }
  if (!name || !['use', 'remove'].includes(action)) throw new Error('Use profile list | current | add NAME | use NAME | remove NAME.');
  const { profile, dir } = await profileContext(env, name);
  const file = path.join(dir, 'credentials.json');
  const update = async () => {
    const info = await describe(profile);
    if (action === 'remove' && info.device_status !== 'none') {
      throw new Error('Clear the device authorization first with modelsell auth revoke --profile ' + profile + '.');
    }
    if (profile === 'default' && action === 'remove') throw new Error('Use modelsell logout --profile default to clear the default login.');
    if (!info.configured && profile !== 'default' && !['saved', 'pending_claim'].includes(info.device_status)) {
      throw new Error('No saved login for this profile. Use modelsell login --profile NAME.');
    }
    if (action === 'use') {
      await saveJSON(current, { profile });
      return { ...info, active: profile, effective: env.MODELSELL_PROFILE ? effective : profile };
    }
    const latest = profileName((await readJSON(current, {})).profile ?? 'default');
    if (profile === latest || profile === effective) throw new Error('Switch to another profile and unset any profile override before removing this login.');
    await unlink(file);
    return { removed: profile, history_preserved: true };
  };
  // A profile cannot be selected and deleted concurrently. The default
  // profile is always selectable and its directory may not exist yet.
  if (profile === 'default') return update();
  const info = await describe(profile);
  if (!info.configured && info.device_status === 'none') throw new Error('No saved login for this profile. Use modelsell login --profile NAME.');
  return withCredentialLock(file, () => withFileLock(path.join(dir, 'device.json.lock'), update));
}

export async function loadSettings(env, flags, cwd, { project: useProject = true } = {}) {
  const context = await profileContext(env, flags.profile);
  const stored = await readJSON(path.join(context.dir, 'credentials.json'), {});
  const project = useProject ? await readJSON(path.join(cwd, 'modelsell.json'), {}) : {};
  // Project files may define aliases, never a credential destination.
  const envKey = !context.pinned && env.MODELSELL_API_KEY;
  const baseUrl = normalizeBase(flags['base-url'] || (!context.pinned && env.MODELSELL_BASE_URL) || stored.baseUrl || DEFAULT_BASE_URL);
  const apiKey = envKey || (stored.baseUrl === baseUrl ? stored.apiKey : '') || '';
  const identity = createHash('sha256').update(baseUrl + '\n' + apiKey).digest('hex');
  const taskDir = path.join(context.dir, 'tasks', identity);
  return { ...context, baseUrl, apiKey, project, stored, taskDir,
    credentialSource: envKey ? 'environment' : apiKey ? 'stored' : 'none' };
}
