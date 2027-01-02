import { Client } from './client.js';
import { isOfficialNode } from './config.js';

// The model API host does not serve the website's public catalog.
export function publicSite(baseUrl) {
  return isOfficialNode(baseUrl) ? 'https://modelsell.cc' : baseUrl;
}

export function publicPricing({ baseUrl, fetch, timeout, signal }) {
  const origin = publicSite(baseUrl);
  const client = new Client({ baseUrl: origin }, { fetch, timeout, signal });
  return client.request('/api/pricing', { auth: false });
}

export const discoveryHeader = { 'X-ModelSell-Discovery': 'agent-v1' };

// Always start with authenticated IDs. On a gateway with agent-v1 hints,
// never merge endpoints from a different supplier back into that list.
export function scopedModels(pricing, allowed) {
  if (!Array.isArray(allowed?.data) || allowed.success === false) throw new Error('Invalid authorized model list.');
  const byId = new Map(pricing.data.map(m => [m.model_name, m]));
  const hints = allowed.agent_catalog;
  if (hints !== undefined && (!hints || typeof hints !== 'object' || Array.isArray(hints))) throw new Error('Invalid agent catalog.');
  return allowed.data.map(row => {
    if (typeof row?.id !== 'string' || !row.id) throw new Error('Invalid authorized model ID.');
    const model = { ...row, ...byId.get(row.id), id: row.id };
    const hint = hints && Object.hasOwn(hints, row.id) ? hints[row.id] : null;
    if (!hints) return { ...model, protocol_scope: 'catalog' };
    // A partial scoped response must not revive supplier-wide defaults.
    if (!hint) return { ...model, supported_endpoint_types: [], supported_endpoints: {},
      protocol_scope: 'key-groups', rate_scenarios: [] };
    if (!Array.isArray(hint.endpoints) || !hint.endpoints.every(t => typeof t === 'string' && t)
      || !Array.isArray(hint.rates) || (hint.catalog_only != null && (!Array.isArray(hint.catalog_only)
        || !hint.catalog_only.every(t => hint.endpoints.includes(t))))) throw new Error('Invalid agent discovery hints.');
    for (const key of ['category', 'input_modalities', 'output_modalities', 'capabilities', 'context_length', 'max_output_tokens']) {
      if (Object.hasOwn(hint, key)) model[key] = hint[key];
    }
    const endpoints = hint.endpoints;
    const explicit = Object.entries(model.supported_endpoints || {}).filter(([type]) => endpoints.includes(type));
    return { ...model, supported_endpoint_types: endpoints, supported_endpoints: Object.fromEntries(explicit),
      protocol_scope: 'key-groups', catalog_only: hint.catalog_only || [], rate_scenarios: hint.rates };
  });
}

export async function catalog(client, { all = false } = {}) {
  let pricing;
  try { pricing = await publicPricing(client); }
  catch (error) {
    if (all || !client.apiKey) throw error;
    pricing = { data: [], supported_endpoint: {}, warning: 'Public metadata unavailable; choose --endpoint to run models without protocol metadata.' };
  }
  if (!Array.isArray(pricing.data)) throw new Error('Invalid model catalog response.');
  let models = pricing.data.map(m => ({ ...m, id: m.model_name }));
  let scope = 'public';
  if (client.apiKey && !all) {
    const allowed = await client.request('/v1/models', { headers: discoveryHeader });
    models = scopedModels(pricing, allowed);
    scope = 'api-key';
  }
  return { models, featured: new Set(pricing.featured_model_names || []), endpoints: pricing.supported_endpoint || {}, scope, ...(pricing.warning ? { warning: pricing.warning } : {}) };
}

// A token-light view for agents; the full metadata is still available without --compact.
export function summarizeModel(m) {
  const docs = [...new Set(Object.values(m.supported_endpoints || {}).map(e => e?.docs_url).filter(Boolean))];
  const description = String(m.description || '');
  const summary = {
    id: m.id,
    category: m.category,
    endpoints: m.supported_endpoint_types,
    protocol_scope: m.protocol_scope,
    catalog_only: m.catalog_only,
    input: m.input_modalities,
    output: m.output_modalities,
    capabilities: m.capabilities,
    context_length: m.context_length,
    max_output_tokens: m.max_output_tokens,
    description: description.length > 160 ? description.slice(0, 157) + '...' : description || undefined,
    docs: docs.length ? docs : undefined
  };
  // Missing tool metadata is unknown. An explicit [] rules out tool calls.
  return Object.fromEntries(Object.entries(summary).filter(([key, v]) =>
    v != null && (key === 'capabilities' || !Array.isArray(v) || v.length)));
}
