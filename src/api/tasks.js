import { mkdir, writeFile, link, rename, unlink } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { APIError, sleep } from './client.js';
import { readJSON, saveJSON } from './config.js';
import { sunoItems, sunoState } from './suno.js';

export function taskURL(template, id) {
  if (typeof template !== 'string' || !id || ['.', '..'].includes(String(id))) throw new Error('A valid task path and ID are required.');
  const route = template.replace(/\{(?:request_id|task_id|id)\}/g, encodeURIComponent(id));
  if (/[{}]/.test(route)) throw new Error('The task path contains an unresolved placeholder.');
  return route;
}

export function taskState(raw, endpoint) {
  if (endpoint === 'suno-proxy') return sunoState(raw);
  const data = raw?.data && !Array.isArray(raw.data) && typeof raw.data === 'object' ? raw.data : raw;
  const native = endpoint === 'tencent.tokenhub.3d' ? data : raw?.output || raw?.task || data?.task || data;
  const status = String(native?.task_status || native?.status || native?.state || data?.status || data?.state || '').toLowerCase();
  const id = native?.task_id || native?.taskId || data?.task_id || data?.taskId || native?.id || raw?.id || (raw?.status_url ? raw.request_id : undefined) || (typeof raw?.data === 'string' ? raw.data : undefined) || (typeof raw?.result === 'string' ? raw.result : undefined);
  const done = ['succeeded', 'success', 'completed', 'done', 'finished'].includes(status);
  const failed = ['failed', 'failure', 'cancelled', 'canceled', 'error', 'expired', 'rejected', 'nsfw'].includes(status);
  return { id, status, done, failed, reason: native?.error?.message || native?.fail_reason || native?.failReason || native?.message || native?.task_status_msg || raw?.error?.message };
}

export function taskFile(settings, id) {
  const key = createHash('sha256').update(`${settings.baseUrl}\n${id}`).digest('hex');
  return path.join(settings.taskDir || path.join(settings.dir, 'tasks'), `${key}.json`);
}
export async function rememberTask(settings, record) { await saveJSON(taskFile(settings, record.id), { ...record, base_url: settings.baseUrl }); }
export async function recalledTask(settings, id) { return readJSON(taskFile(settings, id), null); }

export function attachSubtasks(record, state, fetchPath) {
  if (state.ids?.length > 1) {
    record.task_ids = state.ids;
    record.fetch_template = fetchPath;
  }
}

// The POST below is a status query, never a second generation request.
// Share this logic across show, wait, automatic polling and MCP.
export async function fetchTask(client, record, last = record.raw) {
  const method = record.fetch_method || 'GET';
  const query = async (route, body) => {
    try { return await client.request(route, { method, body }); }
    finally { if (client.lastRequestId) record.query_request_id = client.lastRequestId; }
  };
  if (record.endpoint === 'tencent.tokenhub.3d' && method === 'POST') {
    if (!record.model || !record.id) throw new Error('The 3D task is missing its original model or ID.');
    return query(record.fetch_path, JSON.stringify({ model: record.model, id: record.id }));
  }
  if (record.endpoint !== 'suno-proxy' || !record.task_ids?.length || !record.fetch_template) return query(record.fetch_path);
  const previous = new Map(sunoItems(last).map(item => [item.task_id, item]));
  const data = [];
  for (const task_id of record.task_ids) {
    const item = previous.get(task_id);
    const state = sunoState({ data: item });
    if (state.done || state.failed) { data.push(item); continue; }
    const raw = await query(taskURL(record.fetch_template, task_id));
    const result = Array.isArray(raw?.data) ? raw.data.find(row => row?.task_id === task_id) : raw?.data ?? raw;
    if (!result || typeof result !== 'object' || (result.task_id && result.task_id !== task_id)) {
      throw new APIError('Unexpected Suno task response.', { task_id, request_id: record.query_request_id });
    }
    data.push({ ...result, task_id });
  }
  return { data };
}

export async function waitTask(client, record, { timeout, interval, signal, progress }) {
  const deadline = Date.now() + timeout;
  let last = record.raw;
  while (true) {
    const state = taskState(last, record.endpoint);
    if (state.failed) throw new APIError(state.reason || `Task ${record.id} failed`, { task_id: record.id, status: state.status, response: last });
    if (state.done) return last;
    if (Date.now() >= deadline) throw new APIError('Polling timed out. Resume with modelsell wait; do not resubmit.', { task_id: record.id, fetch_path: record.fetch_path, response: last });
    progress?.(`Task ${record.id}: ${state.status || 'pending'}`);
    await sleep(Math.min(interval, Math.max(1, deadline - Date.now())), undefined, { signal });
    // Only GET polling can be retried safely; submissions are never retried.
    const previousTimeout = client.timeout;
    client.timeout = Math.min(previousTimeout, Math.max(1, deadline - Date.now()));
    try { last = await fetchTask(client, record, last); }
    catch (error) {
      if ((record.fetch_method || 'GET') !== 'GET' || ![429, 502, 503, 504].includes(error.details?.status)) {
        throw new APIError(error.message, { ...error.details, task_id: record.id, fetch_path: record.fetch_path });
      }
    } finally { client.timeout = previousTimeout; }
  }
}

export function extractOutputs(raw) {
  const found = new Set();
  function visit(value, key = '') {
    if (typeof value === 'string' && /^https?:\/\//.test(value) && /^(url|.*_url|imageUrl|videoUrl|outputs|videos|images|files|uri)$/i.test(key)) found.add(value);
    else if (Array.isArray(value)) value.forEach(v => visit(v, key));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) {
      if (!['input', 'inputs', 'request', 'messages'].includes(k)) visit(v, k);
    }
  }
  visit(raw);
  return [...found];
}
export function extractText(raw) {
  if (typeof raw === 'string') return raw;
  return raw?.choices?.map(c => typeof c.message?.content === 'string' ? c.message.content : c.text || '').join('') || raw?.output_text || raw?.text || raw?.content?.filter(c => c.type === 'text').map(c => c.text).join('') || raw?.candidates?.flatMap(c => c.content?.parts || []).map(p => p.text || '').join('') || (Array.isArray(raw?.output) ? raw.output.flatMap(o => o.content || []).map(c => c.text || '').join('') : '') || '';
}

export async function saveBytes(file, bytes, force = false) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    if (force) await rename(temp, file); else await link(temp, file);
  } finally { await unlink(temp).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
  return file;
}

export async function saveResponse(file, response, force = false) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    if (response.body) await pipeline(Readable.fromWeb(response.body), createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
    else await writeFile(temp, '', { flag: 'wx', mode: 0o600 });
    if (force) await rename(temp, file); else await link(temp, file);
  } finally { await unlink(temp).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
  return file;
}

export async function downloadOutputs(client, raw, directory, cwd, force = false) {
  const outputs = extractOutputs(raw);
  const files = [];
  for (let i = 0; i < outputs.length; i++) {
    const url = new URL(outputs[i]);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid download URL.');
    const sameOrigin = url.origin === new URL(client.baseUrl).origin;
    let response, cleanup = () => {};
    if (sameOrigin) {
      const basePath = new URL(client.baseUrl).pathname.replace(/\/$/, '');
      if (!url.pathname.startsWith(basePath + '/')) throw new Error('Download URL is outside the configured API base path.');
      ({ response, cleanup } = await client.request(url.pathname.slice(basePath.length) + url.search, { raw: true }));
    } else {
      if (url.protocol !== 'https:') throw new Error('External downloads require HTTPS.');
      response = await client.fetch(url, { redirect: 'error', signal: AbortSignal.timeout(client.timeout) });
    }
    try {
      if (!response.ok) throw new APIError(`Download failed: HTTP ${response.status}`, { output_url: outputs[i] });
      const contentExt = { 'video/mp4': '.mp4', 'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/svg+xml': '.svg', 'image/webp': '.webp', 'model/gltf-binary': '.glb' }[response.headers.get('content-type')?.split(';')[0]];
      const ext = path.extname(url.pathname).match(/^\.[a-z0-9]{1,8}$/i)?.[0] || contentExt || '.bin';
      files.push(await saveResponse(path.resolve(cwd, directory, `output-${i + 1}${ext}`), response, force));
    } finally { cleanup(); }
  }
  let index = outputs.length;
  function extension(bytes) {
    if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg';
    if (/^GIF8[79]a/.test(bytes.subarray(0, 6).toString())) return 'gif';
    if (/^\s*(?:<\?xml[^>]*>\s*)?<svg(?:\s|>)/i.test(bytes.subarray(0, 512).toString())) return 'svg';
    if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'webp';
    if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WAVE') return 'wav';
    if (bytes.subarray(0, 3).toString() === 'ID3' || (bytes[0] === 255 && (bytes[1] & 224) === 224)) return 'mp3';
    return 'bin';
  }
  async function embedded(value) {
    if (Array.isArray(value)) { for (const item of value) await embedded(item); }
    else if (value && typeof value === 'object') {
      if (typeof value.b64_json === 'string') {
        const bytes = Buffer.from(value.b64_json, 'base64');
        files.push(await saveBytes(path.resolve(cwd, directory, `output-${++index}.${extension(bytes)}`), bytes, force));
      }
      if (typeof value.audio?.data === 'string') {
        const bytes = Buffer.from(value.audio.data, 'base64');
        files.push(await saveBytes(path.resolve(cwd, directory, `output-${++index}.${extension(bytes)}`), bytes, force));
      }
      if (typeof value.audio_base64 === 'string') {
        const bytes = Buffer.from(value.audio_base64, 'base64');
        const stem = path.resolve(cwd, directory, `output-${++index}`);
        files.push(await saveBytes(stem + '.' + extension(bytes), bytes, force));
        const { alignment, normalized_alignment } = value;
        if (alignment || normalized_alignment) {
          files.push(await saveBytes(stem + '.alignment.json', JSON.stringify({ alignment, normalized_alignment }) + '\n', force));
        }
      }
      if (value.inlineData?.data) {
        const bytes = Buffer.from(value.inlineData.data, 'base64');
        const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'video/mp4': 'mp4' }[value.inlineData.mimeType] || extension(bytes);
        files.push(await saveBytes(path.resolve(cwd, directory, `output-${++index}.${ext}`), bytes, force));
      }
      for (const [key, item] of Object.entries(value)) if (!['b64_json', 'inlineData', 'input', 'inputs', 'request', 'messages'].includes(key)) await embedded(item);
    }
  }
  await embedded(raw);
  return files;
}
