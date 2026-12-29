import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const hash = data => createHash('sha256').update(data).digest('hex');
export const digest = value => value === undefined ? null : hash(JSON.stringify(value));
export const conflict = () => { throw new Error('The managed configuration changed. Resolve the conflict before retrying.'); };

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

export async function replace(file, before, after) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    if (after !== undefined) await writeFile(tmp, after, { flag: 'wx', mode: 0o600 });
    if (await readConfig(file) !== before) conflict();
    if (after === undefined) await unlink(file);
    else await rename(tmp, file);
  } finally { if (after !== undefined) await unlink(tmp).catch(() => {}); }
}

// Never break a live or unidentifiable lock. Serialize stale lock reclamation
// separately so two retries cannot remove each other's newly acquired lock.
async function acquire(lock) {
  const busy = () => new Error('Configuration is being updated. Retry after the other operation finishes.');
  const claim = () => writeFile(lock, String(process.pid), { mode: 0o600, flag: 'wx' });
  try { return await claim(); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const owner = await readConfig(lock);
  if (!/^[1-9][0-9]{0,9}$/.test(owner)) throw busy();
  let dead = false;
  try { process.kill(Number(owner), 0); }
  catch (error) { dead = error.code === 'ESRCH'; }
  if (!dead) throw busy();
  const recovery = lock + '.recover';
  await writeFile(recovery, String(process.pid), { mode: 0o600, flag: 'wx' });
  try {
    if (await readConfig(lock) !== owner) throw busy();
    await unlink(lock);
    await claim();
  } finally { await unlink(recovery); }
}

// A Mac timeout sends SIGTERM. Finish the short local write or rollback and
// release its lock first. Network calls and prompts stay outside this section.
export async function withFileLock(lock, commit) {
  const finishWrite = () => {};
  process.on('SIGTERM', finishWrite);
  process.on('SIGINT', finishWrite);
  try {
    await acquire(lock);
    try { return await commit(); }
    finally { await unlink(lock); }
  } finally {
    process.off('SIGTERM', finishWrite);
    process.off('SIGINT', finishWrite);
  }
}

// A hard kill cannot run finally. Link the already written private receipt
// before the first replacement. It contains paths and hashes, never keys.
export async function protectSwitch(file, receipt, commit) {
  const pending = file + '.switching';
  await link(receipt, pending);
  try { return await commit(); }
  finally { await unlink(pending); }
}

async function recoverSwitch(file) {
  const pending = file + '.switching';
  const raw = await readConfig(pending);
  if (raw === undefined) return;
  const records = JSON.parse(raw);
  const id = records.find(row => row.file === file)?.switch_id;
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) conflict();
  // A complete switch and a complete undo are both consistent. For a mixed
  // state, only restore bytes matching the saved hashes, never newer edits.
  const changed = [];
  for (const item of records) {
    const current = await readConfig(item.file);
    const actual = digest(current);
    if (actual === item.before) continue;
    if (actual !== item.after) conflict();
    changed.push({ ...item, current });
  }
  if (changed.length && changed.length < records.length) {
    for (const entry of changed) {
      entry.original = await readConfig(entry.file + '.bak.' + id);
      if (digest(entry.original) !== entry.before) conflict();
    }
    for (const entry of changed) await replace(entry.file, entry.current, entry.original);
    await unlink(pending);
    throw new Error('已恢复中断的节点切换，请刷新后重试。');
  }
  await unlink(pending);
}

export function withCredentialLock(file, commit) {
  if (path.basename(file) !== 'credentials.json') return commit();
  return withFileLock(file + '.lock', async () => {
    await recoverSwitch(file);
    return commit();
  });
}

export async function recoverPendingSwitch(file) {
  if (await readConfig(file + '.switching') !== undefined) await withCredentialLock(file, () => {});
}
