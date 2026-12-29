// /api/log/token returns one recent window, without pagination. Never interpret
// the response as a full statement or forward free text, IP or "other" to agents.
const kinds = new Map([[2, 'consume'], [5, 'error'], [6, 'refund']]);
const fields = ['input_tokens', 'completion_tokens', 'cache_read_tokens', 'cache_write_tokens'];
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const label = v => typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 256) : '';

function entry(row) {
  const type = kinds.get(row.type) || 'other';
  const quota = Number.isSafeInteger(row.quota) ? row.quota : null;
  return {
    type, model: label(row.model_name), request_id: label(row.request_id),
    created_at: count(row.created_at), elapsed_seconds: count(row.use_time),
    stream: row.is_stream === true, quota,
    input_tokens: count(row.input_tokens) > 0 ? row.input_tokens : count(row.prompt_tokens) ?? count(row.input_tokens),
    completion_tokens: count(row.completion_tokens),
    cache_read_tokens: count(row.cache_read_tokens), cache_write_tokens: count(row.cache_write_tokens)
  };
}

function summarize(rows) {
  const sum = (items, field) => {
    let total = 0;
    for (const item of items) {
      if (item[field] == null) return null;
      total += item[field];
      if (!Number.isSafeInteger(total)) return null;
    }
    return total;
  };
  const charges = rows.filter(item => item.type === 'consume');
  const refunds = rows.filter(item => item.type === 'refund');
  const consumed = sum(charges, 'quota'), refunded = sum(refunds, 'quota');
  const net = consumed == null || refunded == null ? null : consumed - refunded;
  return {
    entries: rows.length, charges: charges.length, refunds: refunds.length,
    errors: rows.filter(item => item.type === 'error').length,
    consumed_quota: consumed, refunded_quota: refunded, net_quota: Number.isSafeInteger(net) ? net : null,
    ...Object.fromEntries(fields.map(key => [key, sum(charges, key)]))
  };
}

export async function recentActivity(client, flags, { usage = false } = {}) {
  const limit = Number(flags.limit ?? (usage || flags['request-id'] ? 1000 : 20));
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('Use --limit 1..1000.');
  if (flags.type != null && ![...kinds.values(), 'other'].includes(flags.type)) throw new Error('Use --type consume|refund|error|other.');
  for (const name of ['request-id', 'model']) {
    if (flags[name] != null && !flags[name].trim()) throw new Error('Empty --' + name);
  }
  const response = await client.request('/api/log/token');
  const source = response?.data;
  if (!Array.isArray(source) || source.some(r => !r || !Number.isInteger(r.type))) throw new Error('Invalid key log response.');
  const window = source.map(entry);
  const times = window.map(r => r.created_at).filter(t => t != null);
  const matches = window.filter(item =>
    (!flags.model || item.model === flags.model) &&
    (!flags['request-id'] || item.request_id === flags['request-id']) &&
    (!flags.type || item.type === flags.type));
  const rows = matches.slice(0, limit);
  const result = {
    scope: 'api-key', unit: 'server-quota', recent: true,
    window: { count: source.length, oldest: times.length ? Math.min(...times) : null,
      newest: times.length ? Math.max(...times) : null, possibly_truncated: source.length >= 1000 },
    matched: matches.length, limited: matches.length > limit, totals: summarize(rows),
    note: rows.length ? 'Totals cover only the selected recent records. Refunds can refer to earlier charges.' :
      'No matching recent records. This does not establish that a request was free.'
  };
  if (flags['by-model']) {
    const groups = new Map();
    for (const item of rows) {
      if (!groups.has(item.model)) groups.set(item.model, []);
      groups.get(item.model).push(item);
    }
    result.by_model = [...groups].map(([model, entries]) => ({ model, ...summarize(entries) }));
  }
  if (!usage) result.logs = rows;
  return result;
}

export function activityText(report) {
  const { totals: t, window: w } = report;
  const time = seconds => seconds && seconds < 8640000000000 ? new Date(seconds * 1000).toISOString() : '-';
  const lines = [`Key · ${t.entries} of ${report.matched} matches · ${w.count} recent records (${time(w.oldest)} – ${time(w.newest)})`,
    `Quota  consumed ${t.consumed_quota ?? '?'}  refunded ${t.refunded_quota ?? '?'}  net ${t.net_quota ?? '?'}  errors ${t.errors}`];
  const tokens = row => fields.map(k => row[k] ?? '?').join(' / ');
  if (report.by_model) {
    lines.push('Model\tCharges\tRefunds\tErrors\tNet quota\tInput / output / cache read / write');
    for (const r of report.by_model) lines.push([r.model || '-', r.charges, r.refunds, r.errors, r.net_quota ?? '?', tokens(r)].join('\t'));
  } else if (report.logs) {
    lines.push('Time (UTC)\tType\tModel\tQuota\tSeconds\tInput / output / cache read / write\tRequest ID');
    for (const r of report.logs) lines.push([time(r.created_at), r.type, r.model || '-', r.quota ?? '?', r.elapsed_seconds ?? '?', tokens(r), r.request_id || '-'].join('\t'));
  } else lines.push('Input / output / cache read / write  ' + tokens(t));
  lines.push(report.note);
  return lines.join('\n');
}
