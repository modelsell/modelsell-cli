import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import TOML from '@iarna/toml';
import { configDir } from './config.js';

const hash = data => createHash('sha256').update(data).digest('hex');
const digest = value => value === undefined ? null : hash(JSON.stringify(value));
const object = value => value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
const own = (obj, key) => obj && Object.hasOwn(obj, key) ? obj[key] : undefined;
const conflict = () => { throw new Error('The managed configuration changed. Resolve the conflict before undoing this change.'); };

export const CRUSH_BEGIN = '# >>> modelsell (managed by modelsell configure; edits inside are replaced) >>>';
export const CRUSH_END = '# <<< modelsell <<<';

export async function readConfig(file) {
  if (!path.isAbsolute(file)) throw new Error('Use an absolute configuration path.');
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('Not a normal configuration file.');
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw new Error('Cannot safely read configuration: ' + file);
  }
}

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

async function replace(file, before, after) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  if (after !== undefined) await writeFile(tmp, after, { flag: 'wx', mode: 0o600 });
  try {
    if (await readConfig(file) !== before) conflict();
    if (after === undefined) await unlink(file);
    else await rename(tmp, file);
  } finally { if (after !== undefined) await unlink(tmp).catch(() => {}); }
}

async function apply(files) {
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
    if (failed) throw new Error('Configuration changed concurrently. Partial rollback. Inspect the private backups before retrying.');
    throw error;
  }
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
function receiptPath(dir, id) {
  if (typeof id !== 'string' || !uuid.test(id)) throw new Error('Supply a valid change ID from configure or agent --install.');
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
  async stage(file, after, credential = false) {
    const before = await this.read(file);
    const entry = this.files.get(file);
    if (entry.after !== undefined && entry.after !== after) throw new Error('Conflicting configuration paths: ' + file);
    if (Buffer.byteLength(after) > 8 * 1024 * 1024) throw new Error('Configuration too large: ' + file);
    const patch = diff(parseConfig(file, before), parseConfig(file, after));
    Object.assign(entry, { after, patch, credential });
  }
  async finish(dryRun = false) {
    const id = randomUUID();
    const entries = [...this.files.values()].filter(entry => entry.after !== undefined);
    const changes = entries.filter(entry => entry.before !== entry.after);
    const files = entries.map(({ file, before, after, patch, credential }) => ({
      path: file, action: before === after ? 'unchanged' : before === undefined ? 'create' : 'update',
      fields: patch?.fields?.map(([key]) => key) ?? (patch?.items ? ['models'] : []),
      writes_credentials: credential && before !== after
    }));
    if (dryRun) return { dry_run: true, changed: false, would_change: Boolean(changes.length), files };
    const receipt = receiptPath(this.rootDir, id);
    const records = [];
    for (const [i, entry] of entries.entries()) {
      const { file, before, after, patch } = entry;
      if (before === after) continue;
      if (before !== undefined) {
        const backup = file + '.bak.' + id;
        await writeFile(backup, before, { flag: 'wx', mode: 0o600 });
        files[i].backup = backup;
      }
      records.push({ file, patch, before: digest(before), after: digest(after) });
    }
    if (!records.length) return { dry_run: false, changed: false, files };
    await mkdir(path.dirname(receipt), { recursive: true, mode: 0o700 });
    await writeFile(receipt, JSON.stringify(records), { flag: 'wx', mode: 0o600 });
    try { await apply(changes); }
    catch (error) {
      await unlink(receipt).catch(() => {});
      throw error;
    }
    return { dry_run: false, changed: true, change_id: id, files };
  }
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
  const patch = keys.reduceRight((node, key) => ({ fields: [[key, node]] }), { expected: digest(added) });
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

export async function undoChange(id, { env, dryRun = false }) {
  const receipt = receiptPath(configDir(env), id);
  const raw = await readConfig(receipt);
  if (!raw) throw new Error('Unknown change ID or change already undone.');
  let records;
  try { records = JSON.parse(raw); }
  catch { throw new Error('Invalid change record. Check your private backups.'); }
  const entries = [];
  for (const item of records) {
    const { file, before, after, patch } = item;
    const original = before === null ? undefined : await readConfig(file + '.bak.' + id);
    if (digest(original) !== before) throw new Error('A backup changed or is missing. Nothing was restored.');
    const current = await readConfig(file);
    let restored = original;
    if (current === undefined) conflict();
    if (digest(current) !== after) {
      if (!patch) conflict();
      const next = reverse(patch, parseConfig(file, original), parseConfig(file, current));
      restored = next === undefined ? original : serialize(file, next, current, patch);
    }
    entries.push({ file, before: current, after: restored });
  }
  if (!dryRun) {
    await apply(entries);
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
