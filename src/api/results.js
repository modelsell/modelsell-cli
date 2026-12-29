import path from 'node:path';
import { stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { saveJSON } from './config.js';
import { mimes } from './input.js';
import { extractText } from './tasks.js';

function containsMedia(value) {
  if (!value || typeof value !== 'object') return false;
  if (value.b64_json || value.audio_base64 || value.audio?.data || value.inlineData?.data) return true;
  return Object.values(value).some(v => typeof v === 'string' ? /^data:[^,]+;base64,/i.test(v) : containsMedia(v));
}

// Leave text and tool results intact by default. A saved file must never be
// the only copy of the result unless writing it actually succeeded.
export async function compactResult(result, settings, explicit = false) {
  const { response, ...summary } = result;
  const inline = containsMedia(response);
  if (!explicit && !inline && !result.files?.length && !result.file) return;
  const text = extractText(response);
  if (text && !/^data:[^,]+;base64,/i.test(text)) summary.text = text.slice(0, 1000);
  if (response?.usage) summary.usage = response.usage;
  if (response?.usageMetadata) summary.usage = response.usageMetadata;
  if (result.files?.length || result.file) {
    const files = [...(result.files || []), ...(result.file ? [result.file] : [])];
    summary.artifacts = await Promise.all(files.map(async file => ({
      path: file, bytes: (await stat(file)).size,
      type: file === result.file ? result.content_type?.split(';')[0] || 'application/json'
        : mimes[path.extname(file).toLowerCase()] || 'application/octet-stream'
    })));
  } else if (inline || text?.length > 1000 || !text && !result.outputs?.length && !result.task_id) {
    const file = path.join(settings.dir, 'results', randomUUID() + '.json');
    await saveJSON(file, response);
    summary.raw_file = file;
  }
  return { ...summary, compact: true };
}
