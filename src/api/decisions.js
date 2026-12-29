import { buildInput, object } from './input.js';
import { resolveProtocol } from './protocols.js';

const gemini = 'gemini-decisions', openai = 'openai-decisions', systemOne = 'typesafe-systemone';
export const decisionEndpoints = [gemini, openai, systemOne];
const options = new Set(['profile', 'base-url', 'endpoint', 'timeout', 'header', 'json', 'dry-run', 'output', 'force',
  'prompt', 'input', 'input-file', 'question']);
const text = value => typeof value === 'string' && value.trim().length > 0;

function checkFields(value, fields, context) {
  if (!object(value)) throw new Error(context + ' must be an object.');
  const extra = Object.keys(value).find(key => !fields.includes(key));
  if (extra !== undefined) throw new Error('Unsupported ' + context + ' field: ' + extra + '. Use run with native JSON for other fields.');
}

function parseQuestion(raw) {
  if (!raw.trim().startsWith('{')) return raw;
  try { return JSON.parse(raw); } catch { throw new Error('Invalid JSON in --question.'); }
}

// Use the same question vocabulary in the CLI and MCP. Never turn the
// probability of "yes" into a decision using an arbitrary cutoff.
function convertQuestion(q, endpoint, model) {
  const { instructions, choices, levels, criteria } = q;
  const inferred = choices !== undefined ? 'choice' : levels !== undefined ? 'score' : 'predicate';
  const type = q.type === undefined ? inferred : q.type;
  if (!text(instructions)) throw new Error('Each question requires non-empty text instructions.');
  const ordered = endpoint === openai;
  if (type === 'predicate' || type === 'noul') {
    if (choices !== undefined || levels !== undefined || (criteria !== undefined && (ordered || !object(criteria)))) {
      throw new Error('Predicates do not support choices or levels. Custom criteria require a named-question endpoint.');
    }
    return { type: ordered ? 'predicate' : 'noul', instructions, ...(criteria === undefined ? {} : { criteria }) };
  }
  if (!['choice', 'score'].includes(type)) throw new Error('Supported question types: predicate (noul), choice, score.');
  const choice = type === 'choice';
  if ([choices, levels, criteria].filter(x => x !== undefined).length !== 1 || (choice ? levels : choices) !== undefined) {
    throw new Error('Specify either criteria or the corresponding choices or levels.');
  }
  let list = choice ? choices : levels;
  if (criteria !== undefined) {
    if (choice && !object(criteria)) throw new Error('Choice criteria must be a named object.');
    list = choice ? Object.entries(criteria).map(([value, description]) => description === null ? { value } : { value, description }) : criteria;
  }
  const max = choice || endpoint === gemini || /^google\/gemini-decision-[12]$/.test(model) ? 255 : 10;
  if (!Array.isArray(list) || list.length < 2 || list.length > max) throw new Error(type + ' requires between 2 and ' + max + ' options.');
  const field = choice ? 'value' : 'label';
  const seen = new Set();
  const entries = list.map(item => {
    const entry = object(item) ? item : { [field]: item };
    checkFields(entry, [field, 'description'], type + ' option');
    const value = entry[field];
    if (!text(value) && !(choice && ordered && typeof value === 'boolean')) throw new Error('Invalid ' + field + '. Boolean choices require openai-decisions.');
    if (seen.has(value)) throw new Error('Duplicate ' + field + ' in ' + type + ' question.');
    seen.add(value);
    if (entry.description !== undefined && !text(entry.description)) throw new Error('Invalid option description.');
    return entry;
  });
  if (ordered) return { type, instructions, [choice ? 'choices' : 'levels']: entries };
  const native = choice ? Object.fromEntries(entries.map(({ value, description }) => [value, description ?? value]))
    : entries.map(entry => entry.description === undefined ? entry.label : entry);
  return { type, instructions, criteria: native };
}

function convertQuestions(questions, endpoint, model) {
  const named = object(questions);
  if (!named && !Array.isArray(questions)) throw new Error('Supply --question TEXT or a questions array or object.');
  const entries = Object.entries(questions);
  // The gateway accepts 400 ordered questions, with a lower limit for native Clef/Luna routes.
  const limited = /^(?:(?:cloudflare\/)?clef(?:-2|-flash|-omni)?|(?:openai\/)?gpt-6-luna)$/.test(model);
  const max = endpoint === gemini ? 1000 : endpoint === openai ? (limited ? 200 : 400) : Infinity;
  if (!entries.length || entries.length > max) throw new Error('Invalid number of decision questions.');
  const seen = new Set();
  const pairs = entries.map(([key, raw], index) => {
    const q = typeof raw === 'string' ? { instructions: raw } : raw;
    checkFields(q, ['name', 'type', 'instructions', 'choices', 'levels', 'criteria'], 'question');
    const name = q.name === undefined ? named ? key : 'q' + (index + 1) : q.name;
    if (!text(name) || (named && name !== key) || (endpoint === gemini && !/^[A-Za-z0-9_-]{1,64}$/.test(name))) {
      throw new Error('Invalid or conflicting question name.');
    }
    if (seen.has(name)) throw new Error('Duplicate question name: ' + name);
    seen.add(name);
    return [name, convertQuestion(q, endpoint, model)];
  });
  return endpoint === openai ? pairs.map(([name, q]) => ({ name, ...q })) : Object.fromEntries(pairs);
}

function validInput(input, endpoint) {
  if (text(input)) return true;
  if (endpoint === systemOne) return object(input) || (Array.isArray(input) && input.length > 0);
  if (endpoint === gemini && object(input)) return text(input.type);
  return Array.isArray(input) && input.length > 0 && input.every(part =>
    object(part) && (text(part.type) || (endpoint === openai && text(part.role))));
}

export async function prepareDecision({ data, model, flags, stdin, cwd }) {
  for (const key of Object.keys(flags)) if (!options.has(key)) throw new Error('Unsupported option for decide: --' + key);
  if (data.scope !== 'api-key' && !flags['dry-run']) throw new Error('Sign in with modelsell login before submitting decisions.');
  const entry = data.models.find(m => m.id === model);
  if (!entry) throw new Error('Select a decision model from the available catalog.');
  const source = await buildInput({ 'input-file': flags['input-file'] }, {}, {}, stdin, cwd);
  checkFields(source, ['model', 'input', 'state', 'questions', 'safety_identifier'], 'decision');
  if (source.model !== undefined && source.model !== model) throw new Error('Input model conflicts with the selected model.');
  const inputs = [source.input, source.state, flags.prompt, ...(flags.input || [])].filter(x => x !== undefined);
  if (inputs.length !== 1) throw new Error('Supply one decision input via --input TEXT, --prompt or the JSON body.');
  if (source.questions !== undefined && flags.question) throw new Error('Supply questions either in JSON or with --question.');
  const questions = source.questions ?? flags.question?.map(parseQuestion);

  const preferred = source.state !== undefined ? [systemOne, gemini, openai] : decisionEndpoints;
  const available = preferred.filter(t => entry.supported_endpoint_types?.includes(t) && !entry.catalog_only?.includes(t)
    && (flags.endpoint === undefined || flags.endpoint === t));
  if (!available.length) throw new Error('No matching authorized decision endpoint. Check modelsell recommend decision.');

  // Resolve protocol-specific constraints locally. Only one prepared request
  // leaves this module, so an incompatible question cannot trigger a paid retry.
  const [input] = inputs;
  let firstError;
  for (const endpoint of available) {
    try {
      const protocol = resolveProtocol(model, entry, data.endpoints, endpoint);
      if (protocol.method !== 'POST' || protocol.websocket) throw new Error('Decisions require a synchronous POST endpoint.');
      if (!validInput(input, endpoint)) throw new Error('Invalid decision input for ' + endpoint + '.');
      const body = { model, [endpoint === systemOne ? 'state' : 'input']: input, questions: convertQuestions(questions, endpoint, model) };
      if (source.safety_identifier !== undefined) {
        if (endpoint !== openai || !text(source.safety_identifier)) throw new Error('safety_identifier requires openai-decisions and a non-empty string.');
        body.safety_identifier = source.safety_identifier;
      }
      return { model, endpoint, route: protocol.path, body, method: 'POST' };
    } catch (err) { firstError ??= err; }
  }
  throw firstError;
}

function probability(value) {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('Invalid decision probability.');
  return value;
}

// Match by question name for named maps and by position plus name for arrays.
// A missing answer must not be interpreted as zero, false or a refusal.
export function normalizeDecision(raw, { endpoint, body }) {
  const ordered = endpoint === openai;
  const source = raw?.answers;
  const pairs = ordered ? body.questions.map(q => [q.name, q]) : Object.entries(body.questions);
  if (!(ordered ? Array.isArray(source) : object(source)) || Object.keys(source).length !== pairs.length) {
    throw new Error('Missing or incomplete decision answers.');
  }
  const answers = pairs.map(([name, q], i) => {
    const key = ordered ? i : name;
    const answer = Object.hasOwn(source, key) && source[key];
    if (!object(answer) || (ordered && answer.name !== name)) throw new Error('Decision answer name or order mismatch.');
    if (answer.type === 'refusal') return { name, type: 'refusal', refusal: answer.refusal ?? true };
    if (q.type !== answer.type) throw new Error('Mismatched decision answer type.');
    const type = q.type === 'noul' ? 'predicate' : q.type;
    const item = { name, type };
    if (answer.confidence !== undefined) item.confidence = probability(answer.confidence);
    if (type === 'predicate') {
      item.probability = probability(ordered ? answer.probability : answer.noul);
      return item;
    }
    const score = type === 'score';
    const values = score ? (q.levels || q.criteria).map((_, index) => index)
      : ordered ? q.choices.map(c => c.value) : Object.keys(q.criteria);
    const selected = answer[type];
    if (score ? !Number.isFinite(selected) || selected < 0 || selected > values.length - 1 : !values.includes(selected)) {
      throw new Error('Invalid decision ' + type + '.');
    }
    item[type] = selected;
    if (answer.probabilities !== undefined) {
      const probs = answer.probabilities;
      if (!(ordered ? Array.isArray(probs) : object(probs)) || Object.keys(probs).length !== values.length) throw new Error('Incomplete decision probabilities.');
      const indexed = ordered ? new Map(probs.map(p => [p?.value, p?.probability])) : null;
      item.probabilities = values.map(value => {
        const p = ordered ? indexed.get(value) : probs[value];
        const label = score && (ordered ? q.levels[value].label : q.criteria[value]?.label ?? q.criteria[value]);
        return { value, ...(score ? { label } : {}), probability: probability(p) };
      });
    }
    return item;
  });
  const u = raw.usage;
  const usage = u && { ...u, input_tokens: u.input_tokens ?? u.total_input_tokens, output_tokens: u.output_tokens ?? u.total_output_tokens };
  return { endpoint, answers, usage };
}
