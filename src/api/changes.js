import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import TOML from '@iarna/toml';
import { configDir } from './config.js';
import { conflict, digest, readConfig, replace, withCredentialLock, protectSwitch, recoverPendingSwitch } from './file-transaction.js';

export { readConfig };

const object = value => value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
const own = (obj, key) => obj && Object.hasOwn(obj, key) ? obj[key] : undefined;

export const CRUSH_BEGIN = '# >>> modelsell (managed by modelsell configure; edits inside are replaced) >>>';
export const CRUSH_END = '# <<< modelsell <<<';

function block(text) {
  const start = text.indexOf(CRUSH_BEGIN), end = text.indexOf(CRUSH_END);
  if (start === -1 && end === -1) return undefined;
  if (start < 0 || start >= end || start !== text.lastIndexOf(CRUSH_BEGIN) || end !== text.lastIndexOf(CRUSH_END)) {
    throw new Error('Invalid ModelSell block in crushrc. Review the markers first.');
  }
  return text.slice(start, end + CRUSH_END.length);
}

export function replaceBlock(text, value) {
  const current = block(text);
  if (current !== undefined) return text.replace(current, () => value ?? '');
  return text + (text && !text.endsWith('\n') ? '\n' : '') + value + '\n';
}

const envKey = line => line.match(/^\s*(?:export\s+)?([a-zA-Z_][a-zA-Z_0-9]*)\s*=/)?.[1];
function environment(text) {
  const fields = Object.create(null);
  for (const line of text.split(/\r?\n/)) {
    const key = envKey(line);
    if (key) {
      if (Object.hasOwn(fields, key)) throw new Error('Duplicate assignments in .env. Resolve duplicates first.');
      fields[key] = line;
    }
  }
  return fields;
}

// Keep comments, spacing, and shell expressions in all unrelated lines verbatim.
export function setEnvironment(text, replacements) {
  const lines = text ? text.split(/\r?\n/) : [];
  const ending = text.includes('\r\n') ? '\r\n' : '\n';
  if (lines.at(-1) === '') lines.pop();
  for (const [key, line] of Object.entries(replacements)) {
    const idx = lines.findIndex(existing => envKey(existing) === key);
    if (idx < 0) { if (line !== undefined) lines.push(line); }
    else if (line === undefined) lines.splice(idx, 1);
    else lines[idx] = line;
  }
  return lines.join(ending) + ending;
}

export function parseConfig(file, raw) {
  const text = (raw || '').replace(/^\uFEFF/, '');
  try {
    if (path.basename(file) === 'crushrc') return { modelsell: block(text) };
    if (path.basename(file) === '.env') return environment(text);
    if (!text.trim()) return undefined;
    if (file.endsWith('.toml')) return TOML.parse(text);
    return JSON.parse(file.endsWith('.jsonc') ? stripJsonComments(text) : text);
  } catch {
    throw new Error('Cannot parse configuration: ' + file + '. Check the file before continuing.');
  }
}

// Only splice the named table. A full TOML stringify would discard comments
// outside the registration. Reject unusual layouts instead of guessing at them.
export function editCodexMCP(file, text = '', server) {
  const before = parseConfig(file, text) ?? {};
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  let result;
  if (server) {
    if (before.mcp_servers?.modelsell !== undefined) conflict();
    const block = TOML.stringify({ mcp_servers: { modelsell: server } }).replaceAll('\n', eol);
    result = text + (text && !text.endsWith('\n') ? eol : '') + block;
    before.mcp_servers ??= {};
    before.mcp_servers.modelsell = server;
  } else {
    const lines = text.replace(/^\uFEFF/, '').split(/(?<=\n)/);
    let inside = false, found = false;
    const preserved = [];
    for (const fragment of lines) {
      const line = fragment.replace(/\r?\n$/, '');
      if (/^\s*\[/.test(line)) {
        inside = /^\s*\[\s*(?:mcp_servers|"mcp_servers"|'mcp_servers')\s*\.\s*(?:modelsell|"modelsell"|'modelsell')\s*\]\s*(?:#.*)?$/.test(line);
        if (inside && found) conflict();
        if (inside) found = true;
      }
      if (!inside || /^\s*(?:#|$)/.test(line)) preserved.push(fragment);
      else {
        // Keep inline comments too, ignoring '#' inside paths and arguments.
        const comment = line.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, '').match(/#.*/);
        if (comment) preserved.push(comment[0] + fragment.slice(line.length));
      }
    }
    if (!found || !before.mcp_servers?.modelsell) conflict();
    delete before.mcp_servers.modelsell;
    result = (text.startsWith('\uFEFF') ? '\uFEFF' : '') + preserved.join('');
  }
  const actual = parseConfig(file, result) ?? {};
  if (!actual.mcp_servers && !Object.keys(before.mcp_servers).length) delete before.mcp_servers;
  if (!isDeepStrictEqual(before, actual)) conflict();
  return result;
}

function serialize(file, value, text, patch) {
  if (path.basename(file) === 'crushrc') return replaceBlock(text, value.modelsell);
  if (path.basename(file) === '.env') {
    return setEnvironment(text, Object.fromEntries(patch.fields.map(([key]) => [key, own(value, key)])));
  }
  if (file.endsWith('.toml')) return TOML.stringify(value);
  return JSON.stringify(value, null, 2) + '\n';
}

// Store the names of changed fields and post-write hashes only. Values, especially
// credentials, stay out of receipts and previews. Recover old bytes from private backups.
function diff(before, after) {
  if (digest(before) === digest(after)) return null;
  if (object(after) && (before === undefined || object(before))) {
    const fields = [];
    for (const key of new Set([...Object.keys(before || {}), ...Object.keys(after)])) {
      const change = diff(own(before, key), own(after, key));
      if (change) fields.push([key, change]);
    }
    return { fields };
  }
  if (Array.isArray(after) && (before === undefined || Array.isArray(before))) return { items: after.map(digest) };
  return { expected: digest(after) };
}

function reverse(patch, before, current) {
  if (patch.fields) {
    if (!object(current)) conflict();
    const next = { ...current };
    for (const [key, entry] of patch.fields) {
      const value = reverse(entry, own(before, key), own(current, key));
      if (value === undefined) delete next[key];
      else Object.defineProperty(next, key, { value, writable: true, configurable: true, enumerable: true });
    }
    return before === undefined && !Object.keys(next).length ? undefined : next;
  }
  if (patch.items) {
    if (!Array.isArray(current)) conflict();
    if (digest(current.map(digest)) === digest(patch.items)) return before;
    // Only remove newly written entries. Preserve later additions and edits to
    // pre-existing rows, and reject edits to rows that we would have to remove.
    const next = [...current], added = [...patch.items], removed = [];
    for (const [i, row] of (before || []).entries()) {
      const found = added.indexOf(digest(row));
      if (found < 0) removed.push([i, row]);
      else added.splice(found, 1);
    }
    const hashes = next.map(digest);
    for (const h of added) {
      const index = hashes.indexOf(h);
      if (index < 0 || index !== hashes.lastIndexOf(h)) conflict();
      next.splice(index, 1);
      hashes.splice(index, 1);
    }
    for (const [index, row] of removed) {
      if (hashes.includes(digest(row))) conflict();
      next.splice(index, 0, row);
    }
    return before === undefined && !next.length ? undefined : next;
  }
  if (digest(current) !== patch.expected) conflict();
  return before;
}

// One account per change set. Serialize the whole write and any rollback
// against login, logout, undo and other node switches on this account.
async function apply(files, prepare, expectedLogin, switchReceipt) {
  const login = files.find(entry => path.basename(entry.file) === 'credentials.json') ?? expectedLogin;
  if (!login) {
    if (prepare) await prepare();
    return applyFiles(files);
  }
  await mkdir(path.dirname(login.file), { recursive: true, mode: 0o700 });
  return withCredentialLock(login.file, async () => {
    if (await readConfig(login.file) !== login.before) throw new Error('登录信息已变更，请刷新后重试。');
    if (prepare) await prepare();
    const commit = () => applyFiles([...files.filter(entry => entry !== login), login]);
    return switchReceipt ? protectSwitch(login.file, switchReceipt, commit) : commit();
  });
}

class PartialRollback extends Error {}

async function applyFiles(files) {
  const done = [];
  try {
    for (const entry of files) {
      if (entry.before === entry.after) continue;
      await mkdir(path.dirname(entry.file), { recursive: true, mode: 0o700 });
      await replace(entry.file, entry.before, entry.after);
      done.push(entry);
    }
  } catch (error) {
    let failed = false;
    for (const { file, before, after } of done.reverse()) {
      try { await replace(file, after, before); } catch { failed = true; }
    }
    if (failed) throw new PartialRollback('Configuration changed concurrently. Partial rollback. Inspect the private backups before retrying.');
    throw error;
  }
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
function receiptPath(dir, id) {
  if (typeof id !== 'string' || !uuid.test(id)) throw new Error('Supply a valid change ID from configure, network use or agent --install/--remove.');
  return path.join(dir, 'changes', id + '.json');
}

// One snapshot per path, including a credential file shared by several targets.
// All target readers and validators finish before we create a directory or backup.
export class ChangeSet {
  constructor(rootDir) {
    this.rootDir = rootDir;
    this.files = new Map();
  }
  async read(file) {
    if (!this.files.has(file)) this.files.set(file, { file, before: await readConfig(file) });
    return this.files.get(file).before;
  }
  // Even a configuration that only writes Agent files depends on the login
  // used to load the model catalog. Check it again under the lock on commit.
  async expectLogin(file, saved) {
    const before = await this.read(file);
    if (!isDeepStrictEqual(before === undefined ? {} : parseConfig(file, before), saved)) throw new Error('登录信息已变更，请刷新后重试。');
    this.expectedLogin = { file, before, after: before };
  }
  async stage(file, after, credential = false) {
    const before = await this.read(file);
    const entry = this.files.get(file);
    if (entry.after !== undefined && entry.after !== after) throw new Error('Conflicting configuration paths: ' + file);
    if (Buffer.byteLength(after) > 8 * 1024 * 1024) throw new Error('Configuration too large: ' + file);
    const patch = diff(parseConfig(file, before), parseConfig(file, after));
    Object.assign(entry, { after, patch, credential });
  }
  async stageRegistration(file, after, keys) {
    await this.stage(file, after);
    // A later edit to any part of this registration invalidates undo.
    // Unrelated changes to the same config are still safe to keep.
    this.files.get(file).patch = registrationPatch(keys, parseConfig(file, after));
  }
  async finish(dryRun = false, { nodeSwitch = false, previewID } = {}) {
    const id = randomUUID();
    const entries = [...this.files.values()].filter(entry => entry.after !== undefined);
    const changes = entries.filter(entry => entry.before !== entry.after);
    const files = entries.map(({ file, before, after, patch, credential }) => ({
      path: file, action: before === after ? 'unchanged' : before === undefined ? 'create' : 'update',
      fields: patch?.fields?.map(([key]) => key) ?? (patch?.items ? ['models'] : []),
      writes_credentials: credential && before !== after
    }));
    if (dryRun || previewID !== undefined) {
      // Bind confirmation to the paths, inputs and generated bytes, without
      // persisting a preview or disclosing configuration values in its output.
      const preview_id = digest([...this.files.values()].map(({ file, before, after }) => [file, digest(before), digest(after)]));
      if (previewID !== undefined && previewID !== preview_id) throw new Error('配置或账户已变化，请重新预览后再确认。');
      if (dryRun) return { dry_run: true, preview_id, changed: false, would_change: Boolean(changes.length), files };
    }
    if (!changes.length) return { dry_run: false, changed: false, files };
    // A previously missing file can change which Agent configuration wins
    // (e.g. opencode.json vs .jsonc). Recheck the scan under the login lock.
    const checkInputs = async () => {
      for (const { file, before, after } of this.files.values()) {
        if ((after === undefined || before === after) && await readConfig(file) !== before) conflict();
      }
    };
    // A plain address switch without bound Agents needs no extra copy of the key.
    if (nodeSwitch && changes.length === 1 && path.basename(changes[0].file) === 'credentials.json') {
      await apply(changes, checkInputs);
      return { dry_run: false, changed: true, files };
    }
    const receipt = receiptPath(this.rootDir, id);
    let recorded = false;
    try {
      await apply(changes, async () => {
        await checkInputs();
        const records = [];
        for (const [i, { file, before, after, patch }] of entries.entries()) {
          if (before === after) continue;
          if (before !== undefined) {
            const backup = file + '.bak.' + id;
            await writeFile(backup, before, { flag: 'wx', mode: 0o600 });
            files[i].backup = backup;
          }
          // Don't restore an old endpoint after a key or profile has changed.
          // Undo a node switch only against the exact post-switch snapshots.
          const login = path.basename(file) === 'credentials.json';
          records.push({ file, patch: nodeSwitch || login ? undefined : patch, before: digest(before), after: digest(after),
            switch_id: nodeSwitch && login ? id : undefined });
        }
        await mkdir(path.dirname(receipt), { recursive: true, mode: 0o700 });
        await writeFile(receipt, JSON.stringify(records), { flag: 'wx', mode: 0o600 });
        recorded = true;
      }, this.expectedLogin, nodeSwitch ? receipt : undefined);
    } catch (error) {
      if (recorded) await unlink(receipt).catch(() => {});
      if (!(error instanceof PartialRollback)) {
        for (const file of files) if (file.backup) await unlink(file.backup).catch(() => {});
      }
      throw error;
    }
    return { dry_run: false, changed: true, change_id: id, files };
  }
}

function registrationPatch(keys, actual) {
  const entry = keys.reduce(own, actual);
  const patch = keys.reduceRight((node, key) => ({ fields: [[key, node]] }), { expected: digest(entry) });
  return { ...patch, mcp: true };
}

// Native clients can update unrelated state during registration. Only track
// the one newly added MCP entry, never those incidental changes.
export async function recordRegistration(rootDir, file, before, after, keys) {
  const initial = parseConfig(file, before);
  const actual = parseConfig(file, after);
  const at = (value, key) => own(value, key);
  if (keys.reduce(at, initial) !== undefined) conflict();
  const added = keys.reduce(at, actual);
  if (!added) conflict();
  const patch = registrationPatch(keys, actual);
  const undo = reverse(patch, initial, actual);
  const id = randomUUID();
  const receipt = receiptPath(rootDir, id);
  const backup = before === undefined ? undefined : file + '.bak.' + id;
  if (backup) await writeFile(backup, before, { flag: 'wx', mode: 0o600 });
  const record = { file, patch, before: digest(before), after: digest(undo) === digest(initial) ? digest(after) : null };
  await mkdir(path.dirname(receipt), { recursive: true, mode: 0o700 });
  await writeFile(receipt, JSON.stringify([record]), { flag: 'wx', mode: 0o600 });
  return { change_id: id, backup };
}

async function checkSwitchUndo(env, login, entries) {
  const { stageAgentSwitch } = await import('../agent-network.js');
  const current = parseConfig(login.file, login.before), original = parseConfig(login.file, login.after);
  const root = configDir(env);
  const profile = login.file === path.join(root, 'credentials.json') ? 'default' : path.basename(path.dirname(login.file));
  const scan = new ChangeSet(root);
  await stageAgentSwitch(scan, env, { profile, apiKey: current.apiKey, baseUrl: current.baseUrl, next: original.baseUrl });
  const expected = new Set(entries.filter(entry => entry !== login).map(entry => entry.file));
  for (const { file, after } of scan.files.values()) {
    if (after !== undefined && !expected.delete(file)) throw new Error('切换后新增了 Agent，请在节点页切回原地址以同步所有 Agent。');
  }
  if (expected.size) conflict();
}

export async function undoChange(id, { env, dryRun = false }) {
  const receipt = receiptPath(configDir(env), id);
  const raw = await readConfig(receipt);
  if (!raw) throw new Error('Unknown change ID or change already undone.');
  let records;
  try { records = JSON.parse(raw); }
  catch { throw new Error('Invalid change record. Check your private backups.'); }
  const index = records.findIndex(row => row.switch_id === id && path.basename(row.file) === 'credentials.json');
  if (!dryRun && index >= 0) await recoverPendingSwitch(records[index].file);
  const entries = [];
  for (const item of records) {
    const { file, before, after, patch } = item;
    const original = before === null ? undefined : await readConfig(file + '.bak.' + id);
    if (digest(original) !== before) throw new Error('A backup changed or is missing. Nothing was restored.');
    const current = await readConfig(file);
    let restored = original;
    if (current === undefined) conflict();
    if (digest(current) !== after) {
      if (!patch || path.basename(file) === 'credentials.json') conflict();
      const initial = parseConfig(file, original), actual = parseConfig(file, current);
      if (patch.mcp && file.endsWith('.toml')) {
        // Removing the last server also removes its implicit parent table.
        // Comments may have been added even when the parsed document is empty.
        const currentConfig = actual ?? {};
        currentConfig.mcp_servers ??= {};
        const next = reverse(patch, initial, currentConfig);
        restored = editCodexMCP(file, current, next?.mcp_servers?.modelsell);
      } else {
        const next = reverse(patch, initial, actual);
        restored = next === undefined ? original : serialize(file, next, current, patch);
      }
    }
    entries.push({ file, before: current, after: restored });
  }
  const verify = index < 0 ? undefined : () => checkSwitchUndo(env, entries[index], entries);
  if (dryRun) {
    if (verify) await verify();
  } else {
    await apply(entries, verify, undefined, verify ? receipt : undefined);
    await unlink(receipt);
  }
  return { change_id: id, dry_run: dryRun, changed: !dryRun, files: entries.map(entry => entry.file) };
}
// Drops // and /* */ comments and trailing commas outside strings (JSONC).
function stripJsonComments(text) {
  let out = '', inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inString = false;
    } else if (c === '"') { inString = true; out += c; }
    else if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; }
    else if (c === '/' && text[i + 1] === '*') { i = text.indexOf('*/', i + 2); if (i < 0) break; i++; }
    else if (c === ',' && /^\s*[}\]]/.test(text.slice(i + 1).replace(/^(\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/, m => m.replace(/\S/g, ' ')))) continue;
    else out += c;
  }
  return out;
}
