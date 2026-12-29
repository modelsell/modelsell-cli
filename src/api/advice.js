import { resolveProtocol } from './protocols.js';
import { decisionEndpoints } from './decisions.js';

// Match capabilities in the key-scoped catalog. A suggestion is never executed.
const tasks = {
  decision: { endpoints: decisionEndpoints },
  text: { category: 'text', endpoints: ['openai', 'openai-response', 'anthropic', 'gemini'] },
  coding: { category: 'text', endpoints: ['openai-response', 'anthropic', 'openai', 'gemini'], features: ['tools', 'function_calling'] },
  image: { category: 'image', endpoints: ['image-generation', 'gemini-image-generation', 'gemini'] },
  'image-edit': { category: 'image', input: 'image', endpoints: ['openai-image-edit', 'gemini-image-generation', 'image-generation'] },
  video: { category: 'video', endpoints: ['higgsfield-magi-2-text-to-video', 'vidu-text2video', 'seedance2-native-video', 'minimax-h3-generic-video', 'openai-video', 'videos', 'kling', 'dashscope.wan3.video'] },
  'image-to-video': { category: 'video', input: 'image', endpoints: ['higgsfield-magi-2-image-to-video', 'vidu-img2video', 'kling-image-to-video', 'seedance2-native-video', 'minimax-h3-generic-video', 'openai-video', 'videos'] },
  'reference-to-video': { category: 'video', endpoints: ['higgsfield-magi-2-reference-to-video', 'vidu-reference2video', 'seedance2-native-video'] },
  speech: { category: 'audio', endpoints: ['elevenlabs-tts', 'speech', 'volcengine-ark-audio-generate'] },
  music: { endpoints: ['elevenlabs-music', 'suno-proxy', 'suno'] },
  transcription: { endpoints: ['transcription', 'audio-transcription', 'elevenlabs-transcription'] },
  embeddings: { category: 'vector', endpoints: ['embeddings', 'gemini-embedding'] },
  rerank: { endpoints: ['jina-rerank'] },
  '3d': { endpoints: ['dashscope.tripo.3d', 'tencent.tokenhub.3d', 'volcengine.ark.3d', 'tencent.world2.panorama', 'tencent.world2.scene'] }
};
export const taskTypes = Object.keys(tasks);
const aliases = new Map(Object.entries({
  decisions: 'decision', '决策': 'decision', '判断': 'decision', '分类': 'decision', '评分': 'decision',
  chat: 'text', 'text-to-image': 'image', 'text-to-video': 'video', audio: 'speech', tts: 'speech', stt: 'transcription', embedding: 'embeddings',
  '文本': 'text', '对话': 'text', '代码': 'coding', '图片': 'image', '生图': 'image', '改图': 'image-edit', '视频': 'video',
  '图生视频': 'image-to-video', '参考生视频': 'reference-to-video', '语音': 'speech', '音乐': 'music', '转写': 'transcription', '向量': 'embeddings', '重排': 'rerank'
}));

function integer(value, key, min = 0, max = 1000000000) {
  if (!/^\d+$/.test(String(value)) || Number(value) > max || Number(value) < min) throw new Error(key + ' must be an integer from ' + min + ' to ' + max + '.');
  return Number(value);
}

function authorized(data) {
  if (data.scope !== 'api-key') throw new Error('Sign in privately with modelsell login to check permitted models.');
  if (data.warning && !data.models.some(m => m.protocol_scope === 'key-groups' && m.supported_endpoint_types?.length)) throw new Error('Model metadata unavailable. Retry discovery before selecting a model.');
}

const positive = n => Number.isFinite(n) && n > 0;
const finite = n => Number.isFinite(n) && n >= 0;

// Group-aware snapshots contain only effective rates. Compute every eligible
// scenario, and use the upper estimate for ordering and budget filtering.
function estimateScenarios(model, flags, base) {
  const rates = model.rate_scenarios;
  const info = { ...base, basis: 'eligible-group-rates', exclusions: 'Only the supplied usage scenario is covered. Other inputs, tools, caching and actual usage can change the charge. No funds are reserved.' };
  const unknown = reason => ({ ...info, estimated_usd: null, reason });
  if (!Array.isArray(rates) || !rates.length || rates.some(r => !r || !['tokens','request','image'].includes(r.unit))) {
    return unknown('An eligible price is dynamic or unavailable. Check the rate table before submitting.');
  }
  if (new Set(rates.map(r => r.unit)).size !== 1) return unknown('Eligible groups use different billing units.');
  const unit = rates[0].unit;
  let amounts;
  if (unit === 'tokens') {
    if (flags['input-tokens'] == null || flags['output-tokens'] == null) return unknown('Supply expected input-tokens and output-tokens per request.');
    info.input_tokens = integer(flags['input-tokens'], 'input-tokens');
    info.output_tokens = integer(flags['output-tokens'], 'output-tokens');
    if (rates.some(r => !positive(r.input_per_million_usd) || !finite(r.output_per_million_usd))) return unknown('Incomplete token pricing.');
    amounts = rates.map(r => info.quantity * (info.input_tokens * r.input_per_million_usd + info.output_tokens * r.output_per_million_usd) / 1000000);
  } else {
    amounts = rates.map(r => positive(r.unit_usd) ? r.unit_usd * info.quantity : null);
  }
  if (!amounts.every(positive)) return unknown('Cannot calculate a reliable non-zero estimate.');
  const min = Number(Math.min(...amounts).toPrecision(12)), max = Number(Math.max(...amounts).toPrecision(12));
  return { ...info, unit: unit === 'tokens' ? 'request' : unit, estimated_usd: max, estimated_range_usd: { min, max } };
}

// Only show a public base scenario when its units and inputs are known. Do not
// evaluate server billing expressions or infer which supplier/wallet is in use.
export function estimate(model, flags) {
  const requests = integer(flags.quantity ?? 1, 'quantity', 1, 1000000);
  const base = { model: model.id, quote: false, submit: false, currency: 'USD', basis: 'public-base-rate', quantity: requests,
    exclusions: 'Group and account rates, cache, media, tools, taxes and actual usage may change the charge. No funds are reserved.' };
  if (Object.hasOwn(model, 'rate_scenarios')) return estimateScenarios(model, flags, base);
  const unknown = reason => ({ ...base, estimated_usd: null, reason });
  if (model.billing_expr || model.billing_mode) return unknown('Dynamic pricing. Check the model’s rate table and request parameters.');
  if (model.quota_type === 1 && positive(model.model_price) && (!model.fixed_price_unit || ['image', 'request'].includes(model.fixed_price_unit))) {
    return { ...base, unit: model.fixed_price_unit || 'request', unit_price_usd: model.model_price, estimated_usd: model.model_price * requests };
  }
  if (model.quota_type !== 0 || !['text', 'vector'].includes(model.category) || !positive(model.model_ratio) || !finite(model.completion_ratio)) {
    return unknown('No supported flat public rate. Inspect model pricing before submitting.');
  }
  if (flags['input-tokens'] == null || flags['output-tokens'] == null) return unknown('Supply expected input-tokens and output-tokens per request for uncached plain text.');
  const input = integer(flags['input-tokens'], 'input-tokens');
  const output = integer(flags['output-tokens'], 'output-tokens');
  if (input + output === 0) return unknown('Supply non-zero token counts.');
  const inputRate = model.model_ratio * 2;
  const outputRate = inputRate * model.completion_ratio;
  const amount = requests * (input * inputRate + output * outputRate) / 1000000;
  if (!positive(amount)) return unknown('Cannot calculate a reliable non-zero estimate.');
  return { ...base, unit: 'request', input_tokens: input, output_tokens: output, input_usd_per_million: inputRate, output_usd_per_million: outputRate, estimated_usd: Number(amount.toPrecision(12)) };
}

export function estimateFor(data, id, flags) {
  authorized(data);
  const model = data.models.find(m => m.id === id);
  if (!model) throw new Error('Select a model from the authorized catalog.');
  return { scope: data.scope, ...estimate(model, flags) };
}

export function recommend(data, request, flags) {
  authorized(data);
  const name = (request || '').trim().toLowerCase();
  const task = aliases.get(name) || name;
  if (!Object.hasOwn(tasks, task)) throw new Error('Specify a task: ' + taskTypes.join(', '));
  const spec = tasks[task];
  const limit = integer(flags.limit ?? 3, 'limit', 1, 20);
  const priority = flags.priority || 'fit';
  if (!['fit','cost','featured'].includes(priority)) throw new Error('Use priority fit, cost or featured.');
  const budget = flags['budget-usd'] === undefined ? undefined : Number(flags['budget-usd']);
  if (budget !== undefined && !finite(budget)) throw new Error('budget-usd must be a non-negative number.');
  for (const key of ['input-tokens', 'output-tokens']) {
    if (flags[key] !== undefined) integer(flags[key], key);
  }
  if (flags.quantity !== undefined) integer(flags.quantity, 'quantity', 1, 1000000);
  const input = flags.modality || spec.input;
  const featuredOrder = new Map([...data.featured || []].map((id, i) => [id, i]));
  const rank = id => featuredOrder.get(id) ?? Number.MAX_SAFE_INTEGER;
  const candidates = [];
  let excluded = 0;
  for (const model of data.models) {
    if (spec.category && model.category !== spec.category) continue;
    if (spec.features && !spec.features.some(f => model.capabilities?.includes(f))) continue;
    if (input && !model.input_modalities?.includes(input)) continue;
    if (spec.input && !model.input_modalities?.includes(spec.input)) continue;
    if (task === 'video' && /(?:i2v|r2v|image-to-video|video-edit|regeneration|context-ir)(?:$|[-_])/i.test(model.id)) continue;
    if (task === 'image-to-video' && /(?:t2v|text-to-video|context-ir)(?:$|[-_])/i.test(model.id)) continue;
    if (flags['input-tokens'] != null && Number(flags['input-tokens']) > model.context_length) continue;
    if (flags['output-tokens'] != null && Number(flags['output-tokens']) > model.max_output_tokens) continue;
    if (task === 'music' && model.id.startsWith('suno_') && model.id !== 'suno_music') continue;
    const advertised = (model.supported_endpoint_types || []).filter(t => task !== 'decision' || !model.catalog_only?.includes(t));
    if (!advertised.length) continue;
    let fallback;
    try { fallback = resolveProtocol(model.id, model, data.endpoints); } catch { continue; }
    if (fallback.websocket) continue;
    const supported = spec.endpoints.filter(t => {
      if (task === 'image-edit' && t === 'image-generation' && !/seedream-5-5/i.test(model.id)) return false;
      if (task === 'reference-to-video' && t === 'seedance2-native-video' &&
        !model.input_modalities?.some(v => ['image','audio','video'].includes(v))) return false;
      return advertised.includes(t) ||
      (t === fallback.type && ['embeddings','gemini-embedding','jina-rerank','suno','speech','transcription'].includes(t));
    });
    const endpoint = flags.endpoint || supported[0];
    if (!endpoint || !supported.includes(endpoint)) continue;
    let protocol;
    try { protocol = resolveProtocol(model.id, model, data.endpoints, endpoint); } catch { continue; }
    if (protocol.websocket || protocol.method !== 'POST') continue;
    const pricing = estimate(model, flags);
    if (budget !== undefined && (pricing.estimated_usd == null || pricing.estimated_usd > budget)) { excluded++; continue; }
    const featured = data.featured?.has(model.id) || false;
    candidates.push({ model: model.id, endpoint, featured, input: model.input_modalities, output: model.output_modalities,
      context_length: model.context_length, estimated_usd: pricing.estimated_usd, unit: pricing.unit,
      pricing_note: pricing.reason, basis: pricing.basis, estimated_range_usd: pricing.estimated_range_usd,
      protocol_scope: model.protocol_scope === 'key-groups' && !model.catalog_only?.includes(endpoint) && advertised.includes(endpoint) ? 'key-groups' : 'catalog',
      docs_url: protocol.docs_url });
  }
  const prices = new Set(candidates.filter(c => c.estimated_usd != null).map(c => c.unit));
  if (priority === 'cost' && prices.size > 1) throw new Error('Prices use different units. Narrow the endpoint before comparing costs.');
  candidates.sort((a, b) => {
    if (priority === 'cost') {
      const price = (a.estimated_usd ?? Infinity) - (b.estimated_usd ?? Infinity);
      if (price) return price;
    }
    const preference = spec.endpoints.indexOf(a.endpoint) - spec.endpoints.indexOf(b.endpoint);
    if (priority === 'fit' && preference) return preference;
    if (priority === 'featured' || priority === 'fit') {
      const editorial = rank(a.model) - rank(b.model);
      if (editorial) return editorial;
    }
    return preference || Number(b.featured) - Number(a.featured) || (b.context_length || 0) - (a.context_length || 0) || a.model.localeCompare(b.model, 'en', { numeric: true });
  });
  return { task, scope: data.scope, priority, submit: false, quote: false, matched: candidates.length, budget_excluded: excluded,
    models: candidates.slice(0, limit),
    note: 'Suggestions use published capabilities, not a quality benchmark. Check basis for key group rates or public base rates. The upper scenario is used to filter costs. A budget filter is not a spending cap. Verify the key limit and preview before submission.' };
}

export function quotaSummary(response) {
  const info = response?.data;
  if (!info || typeof info.unlimited_quota !== 'boolean' || !finite(info.total_available)) throw new Error('No reliable API key quota returned.');
  return { scope: 'api-key', unit: 'server-quota', unlimited: info.unlimited_quota,
    remaining: info.unlimited_quota ? null : info.total_available, used: finite(info.total_used) ? info.total_used : null,
    expires_at: info.expires_at, note: 'API key quota only. Account funds and workspace limits are separate.' };
}
