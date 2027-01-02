import { Client, APIError, positiveNumber } from './client.js';
import { publicSite } from './catalog.js';
import { filterModels, validateFilters } from './model-filter.js';
import { resolveProtocol } from './protocols.js';
import reference from './reference/index.cjs';

export const DISCOVERY_HELP = `
Read the public catalog without sending a key or submitting a model request.
  modelsell discover                         Website capabilities and next steps
  modelsell discover models [query]          Public models, up to 20 by default
    [--type TYPE] [--modality INPUT] [--capability NAME] [--endpoint TYPE] [--limit 1..100] [--offset N]
  modelsell discover capabilities            Model IDs by task, input and output
  modelsell discover schema MODEL_ID [--endpoint TYPE]   Partial request contracts
  modelsell discover guide [MODEL_ID]        Quickstart or model guide in Markdown
  modelsell discover actions [ACTION_ID]     Auth, possible charges and next steps
  modelsell discover openapi                 Common model API specification

Pass an exact, unencoded model ID. Use --json for automation. Output includes
scope and source. A bundled reference is not proof of current availability.
Use --profile NAME or --base-url URL to select a service. Verify access with
modelsell models --compact --json before previewing a request.
`;

const resources = {
  models: '/agents/models.json', capabilities: '/agents/capabilities.json',
  actions: '/agents/actions.json', openapi: '/openapi/models.json',
  model_schema: '/agents/models/{id}/schema.json', model_guide: '/agents/models/{id}/README.md',
  getting_started: '/agents/getting-started.md'
};
const sections = ['overview', 'models', 'capabilities', 'schema', 'guide', 'actions', 'openapi'];
const fields = ['categories', 'input_modalities', 'output_modalities', 'capabilities'];
const next = [
  'modelsell discover models --type image --json',
  'modelsell discover schema MODEL_ID --json',
  'modelsell models MODEL_ID --compact --json',
  'modelsell schema MODEL_ID --json',
  'modelsell run MODEL_ID -p "Hello" --dry-run --json'
];
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const strings = v => Array.isArray(v) && v.every(s => typeof s === 'string' && s.length);
const validID = id => typeof id === 'string' && !/[%?#\\\p{Cc}]/u.test(id)
  && id.split('/').every(s => s.trim() && s !== '.' && s !== '..') && encodeURIComponent(id).length <= 2048;

export function validateDiscovery(section, values, flags) {
  if (!sections.includes(section)) throw new Error('Unknown discovery section. See modelsell discover --help.');
  if (values.length > 1 || (values.length && !['models', 'actions', 'schema', 'guide'].includes(section))) {
    throw new Error('Unexpected argument. See modelsell discover --help.');
  }
  if ((section === 'schema' || (section === 'guide' && values.length)) && !validID(values[0])) {
    throw new Error('Specify one unencoded MODEL_ID. Use modelsell discover models to find it.');
  }
  if (section === 'models') validateFilters(flags);
  if (section === 'schema' && flags.endpoint !== undefined && !flags.endpoint.trim()) throw new Error('Specify a protocol for --endpoint.');
}

// Never follow links outside the supported v1 resources, even on the same host.
async function read(client, path) {
  const markdown = path.split('?', 1)[0].endsWith('.md');
  const accept = markdown ? 'text/markdown' : 'application/json';
  const { response, cleanup } = await client.request(path, { auth: false, raw: true, headers: { Accept: accept } });
  try {
    const kind = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (kind !== accept) {
      await response.body?.cancel();
      if (path === '/agent.json' && kind === 'text/html') return null; // Legacy SPA shell.
      throw new Error('Unexpected discovery media type for ' + path);
    }
    if (markdown) {
      const text = await response.text();
      if (!text.trim()) throw new Error('Empty Markdown guide.');
      return text;
    }
    const doc = await response.json();
    if (!object(doc) || doc.success === false || doc.error) throw new Error('Invalid discovery document for ' + path);
    return doc;
  } finally { cleanup(); }
}

async function manifestFor(client) {
  let manifest;
  try { manifest = await read(client, '/agent.json'); }
  catch (error) {
    if (error instanceof APIError && error.details.status === 404) return null;
    throw error;
  }
  if (manifest && (manifest.version !== '1' || manifest.scope !== 'public' || manifest.models !== resources.models)) {
    throw new Error('Unsupported public discovery manifest. Expected ModelSell agent v1.');
  }
  return manifest;
}

function legacyIndex(models) {
  const index = Object.fromEntries(fields.map(field => [field, Object.create(null)]));
  for (const m of models) {
    for (const field of fields) {
      const values = field === 'categories' ? [m.category] : m[field];
      if (!strings(values)) continue;
      for (const value of new Set(values)) (index[field][value] ??= []).push(m.id);
    }
  }
  return index;
}

function indexFields(index) {
  for (const field of fields) {
    if (!object(index[field]) || !Object.values(index[field]).every(strings)) throw new Error('Invalid capabilities index.');
  }
  return Object.fromEntries(fields.map(field => [field, index[field]]));
}

function publicModels(rows, index) {
  if (!Array.isArray(rows)) throw new Error('Invalid discovery model list.');
  const models = rows.map(row => {
    if (!validID(row?.id) || !strings(row.endpoints) || (row.catalog_only != null && !strings(row.catalog_only))) {
      throw new Error('Invalid discovery model entry.');
    }
    return { id: row.id, category: row.category, supported_endpoint_types: row.endpoints, catalog_only: row.catalog_only };
  });
  if (!index) {
    return models.map((m, i) => {
      for (const field of fields.slice(1)) {
        const values = rows[i][field];
        if (values != null && !strings(values)) throw new Error('Invalid public model metadata.');
        m[field] = values ?? [];
      }
      return m;
    });
  }
  const byID = new Map(models.map(m => [m.id, m]));
  for (const field of fields.slice(1)) {
    for (const [value, ids] of Object.entries(index[field])) {
      for (const id of ids) {
        const m = byID.get(id);
        if (m) (m[field] ??= []).push(value);
      }
    }
  }
  return models;
}

// Older public catalogs have no group-specific routing facts. Only project
// typed fields on listed protocols. Never copy operator config or examples.
function legacySchema(model, defaults, official) {
  const endpoints = (model.supported_endpoint_types || []).map(type => {
    const basic = { type, partial: true, catalog_only: true };
    const unavailable = { ...basic, available: false };
    const advertised = model.supported_endpoints?.[type] ?? defaults?.[type];
    const path = typeof advertised === 'string' ? advertised : advertised?.path;
    if (!/^\/[a-zA-Z0-9._{}:~-]+\/[a-zA-Z0-9._{}:/~-]+$/.test(path) || path.includes('/.') || path.includes('//')) return unavailable;
    let protocol;
    try { protocol = resolveProtocol(model.id, model, defaults || {}, type); }
    catch { return unavailable; }
    const method = advertised.method || protocol.method;
    if (path !== protocol.path || !['GET','POST'].includes(method)) return unavailable;
    const result = { ...basic, path, method };
    if (method === 'POST') {
      if (['/v1/chat/completions', '/v1/responses', '/v1beta/models/{model}:generateContent'].includes(path)
        && ((model.category && model.category !== 'text') || model.id.startsWith('mj_'))) return result;
      const known = official && reference.actions.actions.find(a => a.path === path && a.method === method)?.request_schema;
      const properties = Object.create(null);
      const required = new Set(known?.required);
      for (const [key, spec] of Object.entries(protocol.parameters || {})) {
        if (!/^[a-zA-Z][a-zA-Z0-9_]{0,79}$/.test(key) || /(?:auth|password|token$|secret|api_?key|headers?|cookie)/i.test(key)) continue;
        const types = String(spec?.type || '').split('|');
        if (types.some(t => !['array', 'object', 'string', 'number', 'integer', 'boolean'].includes(t))) continue;
        properties[key] = { type: types.length === 1 ? types[0] : types };
        if (spec.required === true) required.add(key);
      }
      if (known) {
        Object.assign(properties, known.properties);
        if (properties.model) properties.model = { ...properties.model, const: model.id };
      }
      result.schema_source = known ? 'bundled-reference' : protocol.schema_source;
      result.request_schema = { type: 'object', properties, required: [...required] };
    }
    return result;
  });
  return { model: model.id, category: model.category, endpoints };
}

function actionDirectory(doc, id) {
  if (!Array.isArray(doc.actions) || !doc.actions.every(a => typeof a?.id === 'string' &&
    typeof a.auth === 'string' && typeof a.billable === 'boolean' && typeof a.method === 'string' && typeof a.path === 'string')) {
    throw new Error('Invalid discovery action list.');
  }
  const actions = id === undefined ? doc.actions : doc.actions.filter(a => a.id === id);
  if (id !== undefined && !actions.length) throw new Error('Unknown action. Use modelsell discover actions.');
  return { actions, api_origin: doc.api_origin, errors: doc.errors, before_submit: doc.before_submit, on_timeout: doc.on_timeout };
}

const fallbackWarning = 'Public catalog only. Protocols and input fields may be incomplete. Verify access and prices before submitting.';
export async function discover(baseUrl, section, value, flags, options) {
  const site = publicSite(baseUrl);
  const official = site === 'https://modelsell.cc' || site === 'https://modelsell.com';
  const client = new Client({ baseUrl: site }, { ...options, timeout: positiveNumber(flags.timeout, 15, '--timeout') * 1000 });
  const manifest = await manifestFor(client);
  const meta = { section, scope: 'public', site, source: manifest ? 'agent-v1' : 'legacy-pricing' };
  const resource = (key, id) => {
    if (manifest[key] !== resources[key]) throw new Error('Missing or unsupported discovery link: ' + key);
    const route = id === undefined ? resources[key] : resources[key].replace('{id}', () => encodeURIComponent(id));
    return read(client, route);
  };
  if (section === 'overview' && manifest) return { ...meta, manifest, sections, next };
  if (section === 'actions' || section === 'openapi') {
    if (!manifest) {
      if (!official) throw new Error('This site does not publish an action directory or OpenAPI document.');
      meta.source = 'bundled-reference';
      meta.warning = 'Reference bundled with this CLI. The website does not advertise this contract. Verify support before use.';
    }
    const doc = manifest ? await resource(section) : reference[section];
    if (section === 'actions') return { ...meta, ...actionDirectory(doc, value) };
    if (typeof doc.openapi !== 'string' || !doc.openapi.startsWith('3.') || !object(doc.paths)) throw new Error('Invalid OpenAPI document.');
    return { ...meta, document: doc };
  }
  if (section === 'guide' && !value) {
    if (manifest) return { ...meta, markdown: await resource('getting_started') };
    return { ...meta, source: 'cli-help', markdown: '# ModelSell quickstart\n\n' + DISCOVERY_HELP.trim() };
  }
  if (section === 'guide' && manifest) return { ...meta, model: value, markdown: await resource('model_guide', value) };

  let models, schema, matches;
  const offset = Number(flags.offset ?? 0);
  const search = manifest?.model_search;
  if (!manifest) {
    const pricing = await read(client, '/api/pricing');
    if (!Array.isArray(pricing.data)) throw new Error('Invalid public pricing catalog.');
    models = pricing.data.map(m => {
      if (!validID(m?.model_name) || (m.supported_endpoint_types != null && !strings(m.supported_endpoint_types))) throw new Error('Invalid public model entry.');
      return { ...m, id: m.model_name };
    });
    meta.warning = fallbackWarning;
    if (section === 'overview') return { ...meta, count: models.length, sections: official
      ? sections : sections.filter(s => !['actions', 'openapi'].includes(s)), next };
    if (section === 'capabilities') return { ...meta, count: models.length, ...legacyIndex(models) };
    if (section === 'schema' || section === 'guide') {
      const model = models.find(m => m.id === value);
      if (!model) throw new Error('Unknown public model. Use modelsell discover models.');
      schema = legacySchema(model, pricing.supported_endpoint, official);
      if (section === 'guide') {
        const routes = schema.endpoints.map(e => '- ' + e.type + ' · ' + (e.available === false ? 'Path unconfirmed' : e.method + ' ' + e.path));
        return { ...meta, model: value, markdown: ['# ' + value, model.description, routes.join('\n'), fallbackWarning].filter(Boolean).join('\n\n') };
      }
    }
  } else if (section === 'schema') {
    schema = await resource('model_schema', value);
    if (schema.model !== value || schema.scope !== 'public' || !Array.isArray(schema.endpoints)
      || schema.endpoints.some(e => typeof e?.type !== 'string')) throw new Error('Invalid or mismatched public model schema.');
  } else if (section === 'models' && search?.path === resources.models) {
    // Use the fixed relative resource even when another link is advertised.
    const limit = validateFilters(flags) ?? 20;
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (value) params.set('q', value);
    for (const key of ['type', 'modality', 'capability', 'endpoint']) if (flags[key]) params.set(key, flags[key]);
    const page = await read(client, resources.models + '?' + params);
    if (page.scope !== 'public' || page.version !== '1' || !Number.isSafeInteger(page.total) || page.total < 0 ||
        !Array.isArray(page.models) || page.offset !== offset || page.count !== page.models.length ||
        page.count !== Math.min(limit, Math.max(0, page.total - offset))) throw new Error('Invalid public model page.');
    matches = { models: publicModels(page.models), total: page.total };
  } else {
    const index = await resource('capabilities');
    const taxonomy = indexFields(index);
    if (section === 'capabilities') return { ...meta, count: index.count, ...taxonomy };
    models = publicModels((await resource('models')).models, taxonomy);
  }
  if (schema) {
    const endpoints = schema.endpoints.filter(e => !flags.endpoint || e.type === flags.endpoint);
    if (flags.endpoint && !endpoints.length) throw new Error('Endpoint not listed for this public model.');
    return { ...schema, ...meta, endpoints };
  }
  matches ??= filterModels(models, value, flags, { publicDiscovery: true });
  return { ...meta, total: matches.total, offset, has_more: offset + matches.models.length < matches.total, models: matches.models.map(m => ({
    id: m.id, category: m.category, endpoints: m.supported_endpoint_types || [], catalog_only: m.catalog_only,
    input: m.input_modalities, output: m.output_modalities, capabilities: m.capabilities
  })) };
}

export function discoveryText(result) {
  const lines = ['Public · ' + result.source + ' · ' + result.site];
  if (result.warning) lines.push(result.warning);
  switch (result.section) {
    case 'overview':
      if (result.count !== undefined) lines.push(result.count + ' public models');
      lines.push(result.sections.join('  '), '', ...result.next);
      break;
    case 'models':
      lines.push(result.models.length + ' of ' + result.total + ' matching models',
        ...result.models.map(m => [m.id, m.category, m.endpoints.join(',')].join('\t')));
      break;
    case 'capabilities':
      for (const key of fields) lines.push(key + '\n' + Object.entries(result[key]).map(([name, ids]) => '  ' + name + ' (' + ids.length + ')').join('\n'));
      break;
    case 'actions':
      for (const a of result.actions) lines.push([a.id, a.method + ' ' + a.path, a.auth, a.billable ? 'billable' : 'read'].join('\t'), '  ' + a.next);
      break;
    case 'guide': lines.push('', result.markdown); break;
    case 'openapi': lines.push(JSON.stringify(result.document, null, 2)); break;
    default: lines.push(result.model, JSON.stringify(result.endpoints, null, 2));
  }
  // Remote Markdown and model names are data even on interactive terminals.
  return lines.join('\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}
