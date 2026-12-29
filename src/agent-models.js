import { discoveryHeader, publicPricing, scopedModels } from './api/catalog.js';
import { Client } from './api/client.js';

// Picks agent defaults from the live ModelSell catalog so new releases are used
// without shipping a new CLI. Static defaults are for offline configuration fixtures only.

export const FALLBACK_MODELS = {
  codex: 'gpt-5.5',
  claude: 'claude-sonnet-5-5',
  claudeFamilies: { sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5', haiku: 'claude-haiku-5-5', fable: 'claude-fable-5-1' },
  gemini: 'gemini-3.1-pro-preview',
  qwen: 'qwen3.7-plus',
  kimi: 'gpt-5.5'
};

const FALLBACK_TEXT_MODELS = [
  { id: 'gpt-5.5', name: 'GPT-5.5', contextWindow: 1050000, maxTokens: 128000, input: ['text', 'image'], endpoints: ['openai-response', 'openai'] },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', contextWindow: 1000000, maxTokens: 128000, input: ['text', 'image'], endpoints: ['anthropic', 'openai'] },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', contextWindow: 1000000, maxTokens: 128000, input: ['text', 'image'], endpoints: ['anthropic', 'openai'] },
  { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro Preview', contextWindow: 1048576, maxTokens: 65536, input: ['text', 'image'], endpoints: ['gemini', 'openai'] },
  { id: 'qwen3.7-plus', name: 'Qwen 3.7 Plus', contextWindow: 1000000, maxTokens: 131072, input: ['text'], endpoints: ['openai'] },
  { id: 'glm-5.1', name: 'GLM-5.1', contextWindow: 204800, maxTokens: 128000, input: ['text'], endpoints: ['openai'] }
];

const versionOf = id => (id.match(/\d+(?:[.-]\d+)*/)?.[0] || '0').split(/[.-]/).map(Number);
function compareVersions(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? -1) - (b[i] ?? -1);
    if (d) return d;
  }
  return 0;
}
const newest = (models, rank = () => 0) => [...models].sort((a, b) => compareVersions(versionOf(b.id), versionOf(a.id)) || rank(b) - rank(a))[0]?.id;
const supports = (model, type) => model.endpoints?.includes(type) && !model.catalogOnly?.includes(type);
const supportsTools = model => model.capabilities == null || (Array.isArray(model.capabilities) &&
  model.capabilities.some(c => c === 'tools' || c === 'function_calling'));
const primaryEndpoint = { codex: 'openai-response', claude: 'anthropic', gemini: 'gemini' };

const routedTargets = new Set(['openclaw', 'qwen', 'kimi', 'droid']);
function endpointFor(target, model) {
  if (routedTargets.has(target)) {
    return { responses: 'openai-response', anthropic: 'anthropic', chat: 'openai' }[routeOf(model)];
  }
  return primaryEndpoint[target] || 'openai';
}

export function modelsForTarget(target, recommendations) {
  if (recommendations.source !== 'catalog') return recommendations;
  return { ...recommendations, textModels: recommendations.textModels.filter(m => supports(m, endpointFor(target, m))) };
}

export function checkAgentModel(target, id, catalog) {
  const model = catalog.find(m => m.id === id);
  if (!model) return { compatible: false, reason: 'Model is not in the authorized catalog.' };
  if (model.category !== 'text') return { compatible: false, reason: 'Requires a text model.' };
  if (!supportsTools(model)) return { compatible: false, reason: 'This model does not advertise tool calling.' };
  const endpoint = endpointFor(target, model);
  if (!supports(model, endpoint)) return { compatible: false, endpoint,
    reason: model.catalogOnly?.includes(endpoint) ? 'Protocol is catalog-only; key access is unconfirmed.' : 'Requires the ' + endpoint + ' protocol.' };
  return { compatible: true, endpoint, verified: model.protocolScope === 'key-groups' && model.capabilities != null };
}

export function agentModelsFromCatalog(allowed, featured = new Set()) {
  return allowed.map(m => ({
    id: m.id, category: m.category, endpoints: m.supported_endpoint_types || [],
    catalogOnly: m.catalog_only || [], protocolScope: m.protocol_scope, capabilities: m.capabilities,
    contextWindow: m.context_length, maxTokens: m.max_output_tokens,
    input: (m.input_modalities || ['text']).filter(x => ['text', 'image'].includes(x)),
    featured: featured.has(m.id)
  }));
}

export class AgentAccessError extends Error {}

export async function loadAgentCatalog({ baseUrl, apiKey, fetch = globalThis.fetch, timeout = 8000 }) {
  const client = new Client({ baseUrl: baseUrl.replace(/\/+$/, ''), apiKey }, { fetch, timeout });
  const pricing = await publicPricing(client).catch(() => ({ data: [] }));
  let allowed;
  try {
    const response = await client.request('/v1/models', { headers: discoveryHeader });
    allowed = scopedModels(pricing, response).filter(m => m.model_name || m.protocol_scope === 'key-groups');
  } catch {
    throw new AgentAccessError('Unable to verify model access. Check offline status, service address, key and workspace policy.');
  }
  if (!allowed.length) throw new AgentAccessError('No authorized models match the provider catalog.');
  return agentModelsFromCatalog(allowed, new Set(pricing.featured_model_names || []));
}

export function recommendModels(catalog) {
  if (!catalog?.length) return { ...FALLBACK_MODELS, textModels: FALLBACK_TEXT_MODELS, source: 'fallback' };
  catalog = catalog.filter(m => m.category === 'text' && supportsTools(m));
  const pick = (filter, fallback, rank) => newest(catalog.filter(filter), rank) || fallback;
  // Codex only speaks the Responses API.
  const first = type => catalog.find(m => m.category === 'text' && supports(m, type) && m.featured)?.id ||
    catalog.find(m => m.category === 'text' && supports(m, type))?.id;
  const codex = pick(m => /^gpt-\d/.test(m.id) && supports(m, 'openai-response'), first('openai-response'), m => (m.featured ? 2 : 0) + (/-sol$/.test(m.id) ? 1 : 0));
  const claudeFamilies = Object.fromEntries(Object.keys(FALLBACK_MODELS.claudeFamilies).map(family =>
    [family, pick(m => new RegExp(`^claude-${family}-\\d+(-\\d+)?$`).test(m.id) && supports(m, 'anthropic'), first('anthropic'))]));
  const gemini = pick(m => /^gemini-[\d.]+-pro(-preview)?$/.test(m.id) && supports(m, 'gemini'), null)
    || pick(m => /^gemini-[\d.]+-flash(-preview)?$/.test(m.id) && supports(m, 'gemini'), first('gemini'));
  // Vendor CLIs default to their own vendor's newest featured model when the key has one.
  const chat = catalog.some(m => m.id === codex && supports(m, 'openai')) ? codex : first('openai');
  const routed = codex || chat || first('anthropic');
  const routable = m => supports(m, 'openai') || supports(m, 'anthropic') || supports(m, 'openai-response');
  const vendor = re => pick(m => re.test(m.id) && routable(m) && m.featured, null)
    || pick(m => re.test(m.id) && routable(m), routed);
  const qwen = vendor(/^qwen\d/), kimi = vendor(/^kimi-/);
  const chosen = new Set([codex, chat, ...Object.values(claudeFamilies), gemini, qwen, kimi]);
  const textModels = catalog
    .filter(m => routable(m) && (m.featured || chosen.has(m.id)))
    .map(m => ({ ...m, name: m.id }));
  return { codex, chat, routed, claude: claudeFamilies.sonnet, claudeFamilies, gemini, qwen, kimi, textModels, source: 'catalog' };
}

// Prefer the vendor protocol, then Chat Completions. When a key only has
// Responses or Messages, multi-protocol clients can still use that route.
export function routeOf(model) {
  if (/^claude-/.test(model.id) && supports(model, 'anthropic')) return 'anthropic';
  if (/^gpt-/.test(model.id) && supports(model, 'openai-response')) return 'responses';
  if (!supports(model, 'openai')) {
    if (supports(model, 'openai-response')) return 'responses';
    if (supports(model, 'anthropic')) return 'anthropic';
  }
  return 'chat';
}
