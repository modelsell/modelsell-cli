// Several separately authorized operations share /generate. Bind the operation
// from the selected model so that a missing source cannot start a new song.
const modes = {
  suno_stem: { task: 'gen_stem', stem_task: 'two', mv: 'chirp-auk' },
  suno_stem_all: { task: 'gen_stem', stem_task: 'twelve', mv: 'chirp-auk' },
  suno_add_instrumental: { task: 'underpainting', mv: 'chirp-bluejay' },
  suno_add_vocals: { task: 'overpainting', mv: 'chirp-bluejay' }
};
const references = {
  suno_stem: 'continue_clip_id', suno_stem_all: 'continue_clip_id',
  suno_extend: 'continue_clip_id', suno_cover: 'cover_clip_id',
  suno_add_instrumental: 'underpainting_clip_id', suno_add_vocals: 'overpainting_clip_id'
};
const sourceKeys = new Set(Object.values(references));
const field = (description, required = false, type = 'string') => ({ type, description, ...(required ? { required } : {}) });

export function configureSuno(protocol, model) {
  protocol.noModel = true;
  const legacy = protocol.type === 'suno';
  if (legacy) {
    if (!['suno_music', 'suno_lyrics'].includes(model)) throw new Error('This operation needs the model-specific suno-proxy endpoint.');
    protocol.path = model === 'suno_lyrics' ? '/suno/submit/lyrics' : '/suno/submit/music';
    return;
  }
  // The live per-model route may be either the group or per-clip API.
  if (!protocol.path) throw new Error('Suno operation metadata is unavailable. Refresh the model catalog.');
  if (!protocol.fetch_path && !['/api/suno/relink', '/api/suno/lyrics'].includes(protocol.path)) {
    protocol.fetch_path = protocol.path.startsWith('/suno/') ? '/suno/fetch/{task_id}' : '/api/suno/feed?task_id={task_id}';
  }
  const params = protocol.parameters;
  if (protocol.path.endsWith('/generate') || protocol.path.endsWith('/music')) {
    Object.assign(params, {
      prompt: field('Description or lyrics', model === 'suno_add_vocals'),
      mv: field('Suno version'), title: field('Song title'), tags: field('Style tags'),
      custom_mode: field('Supply lyrics', false, 'boolean'), make_instrumental: field('Instrumental only', false, 'boolean')
    });
    const ref = references[model];
    if (ref) params[ref] = field('Source clip ID', true);
    if (model === 'suno_extend') params.continue_at = field('Continuation position in seconds', false, 'number');
    const task = modes[model]?.task;
    if (task === 'underpainting' || task === 'overpainting') {
      params[task + '_start_s'] = field('Start in seconds', false, 'number');
      params[task + '_end_s'] = field('End in seconds', true, 'number');
    }
  } else if (model === 'suno_lyrics') params.prompt = field('Lyrics prompt', true);
  else if (model === 'suno_upload') params.file = field('Hosted audio file URL', true);
  else if (model === 'suno_relink') params.clip_id = field('Source clip ID', true);
  else {
    const either = ['suno_midi','suno_timing'].includes(model);
    params.task_id = field('Completed individual task ID', !either);
    if (either) params.clip_id = field('Alternative clip ID');
    if (model === 'suno_speed') params.speed_multiplier = field('Speed multiplier', true, 'number');
    if (model === 'suno_crop') {
      params.crop_start_s = field('Start in seconds', false, 'number');
      params.crop_end_s = field('End in seconds', true, 'number');
    }
    if (model === 'suno_concat') params.callback_url = field('Callback URL', true);
  }
}

export function prepareSuno(protocol, model, body) {
  for (const key of ['custom_mode', 'make_instrumental']) {
    if ([0, 1, '0', '1'].includes(body[key])) body[key] = Number(body[key]) === 1;
  }
  if (protocol.path.startsWith('/suno/') && model === 'suno_music' && body.prompt !== undefined &&
      !body.custom_mode) {
    if (body.gpt_description_prompt !== undefined) throw new Error('Use either --prompt or gpt_description_prompt.');
    body.gpt_description_prompt = body.prompt;
    delete body.prompt;
  }
  if (protocol.type !== 'suno-proxy') return;
  const ref = references[model];
  for (const key of sourceKeys) {
    if (body[key] && key !== ref) throw new Error(key + ' conflicts with the selected Suno operation.');
  }
  for (const key of ['task', 'stem_task', 'mv']) {
    const fixed = modes[model]?.[key];
    if (fixed && protocol.config?.[key] != null && protocol.config[key] !== fixed) {
      throw new Error('Suno operation metadata disagrees with the selected model.');
    }
    if (fixed !== undefined) {
      if (body[key] !== undefined && body[key] !== fixed) throw new Error(key + ' conflicts with the selected Suno operation.');
      body[key] = fixed;
    } else if (key !== 'mv' && body[key]) throw new Error('Select the corresponding Suno operation instead of overriding ' + key + '.');
  }
  if (ref && !body[ref]?.trim?.()) throw new Error('A non-empty ' + ref + ' is required.');
  if (body.task === 'gen_stem' && (body.continue_clip_id.startsWith('task_') || body.continue_at != null || body.task_id || body.clip_id)) {
    throw new Error('Use only the completed song’s clip ID as continue_clip_id for stem separation.');
  }
  if (['suno_timing', 'suno_midi'].includes(model) && !body.task_id?.trim?.() && !body.clip_id?.trim?.()) {
    throw new Error('Provide task_id or clip_id for this Suno operation.');
  }
  if (model === 'suno_upload') {
    let url;
    try { url = new URL(body.file); } catch { /* reported below */ }
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('Use --ref-audio URL or -i file=URL with a hosted HTTP(S) audio file.');
    }
  }
  if (model === 'suno_speed' && !(body.speed_multiplier > 0)) throw new Error('speed_multiplier must be positive.');
  if (['suno_lyrics', 'suno_add_vocals'].includes(model) && !body.prompt?.trim?.()) throw new Error('A non-empty prompt is required.');
  const range = model === 'suno_crop' ? 'crop' : modes[model]?.task;
  if (['crop', 'underpainting', 'overpainting'].includes(range)) {
    const start = body[range + '_start_s'] ?? 0;
    const end = body[range + '_end_s'];
    if (start < 0 || !(end > start)) throw new Error(range + '_end_s must be greater than the non-negative start time.');
  }
}

// Native Suno returns one job per song. A song's "id" is a clip ID, not a
// polling key. Some submissions return comma-separated task IDs instead.
export function sunoItems(raw) {
  const data = raw?.data ?? raw;
  const items = Array.isArray(data) ? data : [data];
  return items.flatMap(item => {
    const source = typeof item === 'string' ? item : item?.task_id;
    if (typeof source !== 'string') return [];
    return source.split(',').map(s => s.trim()).filter(Boolean)
      .map(task_id => typeof item === 'string' ? { task_id } : { ...item, task_id });
  });
}

export function sunoState(raw) {
  const items = sunoItems(raw);
  // A feed may omit task_id but still supply status/state and the resulting clip.
  if (!items.length) items.push(raw?.data ?? raw);
  const statuses = items.map(item => {
    const value = String(item?.status ?? item?.state ?? '').toLowerCase();
    if (['3', 'completed', 'complete', 'success', 'succeeded', 'done', 'finished'].includes(value)) return 'completed';
    if (['2', 'failed', 'error', 'failure', 'canceled', 'cancelled', 'expired', 'rejected'].includes(value)) return 'failed';
    return value === '0' ? 'queued' : value === '1' ? 'processing' : value;
  });
  const failures = items.filter((_, i) => statuses[i] === 'failed');
  const finished = statuses.every(status => status === 'completed' || status === 'failed');
  const failed = failures.length === items.length;
  const status = items.length === 1 ? statuses[0] : !finished ? 'processing' :
    failed ? 'failed' : failures.length ? 'partial' : 'completed';
  const ids = [...new Set(items.map(item => item?.task_id).filter(Boolean))];
  const reason = failures.map(f => f.fail_reason || f.msg || f.message || f.error?.message).filter(Boolean).join('; ');
  return { id: ids[0], ids, status, done: finished && !failed, failed, reason };
}

// Some unfinished tracks contain temporary preview streams. Keep those in
// the original response but never offer or download them as final results.
export function completedSunoResults(raw) {
  const data = raw?.data ?? raw;
  const items = Array.isArray(data) ? data : [data];
  return items.filter(item => sunoState({ data: item }).done);
}
