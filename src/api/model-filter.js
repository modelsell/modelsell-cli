export function validateFilters(flags) {
  for (const key of ['modality', 'capability', 'endpoint']) {
    if (flags[key] !== undefined && (typeof flags[key] !== 'string' || !flags[key].trim())) {
      throw new Error('--' + key + ' requires a non-empty filter.');
    }
  }
  if (flags.offset !== undefined && (!/^\d+$/.test(String(flags.offset)) || Number(flags.offset) > 2147483647)) {
    throw new Error('--offset must be a non-negative integer.');
  }
  if (flags.limit !== undefined) {
    if (!['string', 'number'].includes(typeof flags.limit) || !/^\d+$/.test(String(flags.limit)) ||
        Number(flags.limit) < 1 || Number(flags.limit) > 100) {
      throw new Error('--limit must be an integer from 1 to 100.');
    }
    return Number(flags.limit);
  }
}

// Preserve the exact input rows and their authorization scope.
export function filterModels(models, query, flags = {}, { publicDiscovery = false } = {}) {
  const { type, modality, capability, endpoint } = flags;
  const limit = validateFilters(flags) ?? (publicDiscovery ? 20 : models.length);
  const search = (query || '').toLowerCase();
  const has = (values, value) => Array.isArray(values) && values.includes(value);
  const matched = models.filter(m =>
    (!search || [m.id, m.description, m.category].some(v => String(v || '').toLowerCase().includes(search))) &&
    (!type || m.category === type || has(m.supported_endpoint_types, type) || has(m.output_modalities, type)) &&
    (!modality || has(m.input_modalities, modality)) &&
    (!capability || has(m.capabilities, capability)) &&
    (!endpoint || has(m.supported_endpoint_types, endpoint))
  );
  const offset = Number(flags.offset ?? 0);
  return { models: matched.slice(offset, offset + limit), total: matched.length };
}
