import { protocols, resolveProtocol, prepareRequest } from './protocols.js';
import { profileContext } from './config.js';
import { APIError, positiveNumber } from './client.js';
import { callDevice, deviceSession, paid } from './device-auth.js';

export const DEVICE_HELP = `
Use a device grant independently of ordinary ModelSell API key commands.
  modelsell auth register --agent [--name NAME] [--allow-run]
  modelsell auth login --device [--wait]
  modelsell auth permissions
  modelsell auth revoke
  modelsell budget
  modelsell receipt REQUEST_ID_OR_SUBMISSION_ID
  modelsell sandbox [MODEL_ID] [--endpoint TYPE] [-p TEXT]
  modelsell device models [QUERY] [--type TYPE] [--limit 1..50] [--offset N]
  modelsell device describe MODEL_ID
  modelsell device estimate MODEL_ID [--input-tokens N --output-tokens N] [--quantity N]
  modelsell device preview MODEL_ID --endpoint TYPE -p TEXT [--max-tokens N] [--size WxH] [--duration N]
  modelsell device run MODEL_ID --endpoint TYPE -p TEXT [same options] --preview-id ID --confirm
  modelsell device task TASK_ID --endpoint TYPE

Register read-only by default. Open the official verification page to approve.
Login once for a pending or authorized JSON response, or --wait to poll.
Select the same --profile NAME for every step. Device grants only reach
https://modelsell.com and require remote MCP to be enabled there.
Use an exact remote_endpoints value. Save the preview's submission_id.
A confirmed run can charge money. On interruption, check receipt before retrying.
Use --json for automation. Ordinary API keys still use login and auth token.
`;

const required = value => {
  if (!value?.trim()) throw new Error('Missing argument. See modelsell device --help.');
  return value;
};
function integer(flags, key, min = 0, max = 1000000000) {
  if (flags[key] === undefined) return;
  const value = Number(flags[key]);
  if (!/^\d+$/.test(flags[key]) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error('Invalid --' + key + '. Use an integer from ' + min + ' to ' + max + '.');
  }
  return value;
}

export async function deviceCommand(command, positional, flags, only, env, io) {
  const [action, value, ...rest] = positional;
  const options = (...keys) => only('profile', 'timeout', ...keys);
  const usage = () => { throw new Error('Unexpected command or arguments. See modelsell device --help.'); };
  if (rest.length || command !== 'device' && value !== undefined) usage();
  if (command === 'sandbox') {
    only('endpoint', 'prompt');
    // Never inspect local files, keys, configuration or even the network here.
    const model = required(action ?? 'sample-text');
    const endpoint = flags.endpoint ?? 'openai';
    if (!Object.hasOwn(protocols, endpoint)) throw new Error('Unknown local protocol. See modelsell endpoints.');
    const protocol = resolveProtocol(model, {}, {}, endpoint);
    const { route, body } = prepareRequest(protocol, model, { prompt: required(flags.prompt ?? 'Hello') }, false);
    return { scope: 'sandbox', simulated: true, submit: false, charged_usd: 0, estimated_usd: null,
      request: { model, endpoint, method: protocol.method, path: route, body, schema_source: protocol.schema_source },
      result: { status: 'simulated', text: 'Local protocol example only. No model was called.' },
      next: 'Check availability with discover models, then use device preview after authorization.' };
  }

  io.timeout = positiveNumber(flags.timeout, command === 'device' && action === 'run' ? 600 : 20, '--timeout') * 1000;
  if (command === 'auth' && action !== 'permissions') {
    if (action === 'register' && flags.agent) options('agent', 'allow-run', 'name');
    else if (action === 'login' && flags.device) options('device', 'wait');
    else if (action === 'revoke') options();
    else usage();
    return deviceSession(action, flags, await profileContext(env, flags.profile), io);
  }

  let tool, args = {};
  if (command === 'auth' || command === 'budget') {
    if (command === 'budget' && action !== undefined) usage();
    options();
    tool = command === 'budget' ? 'get_balance' : 'status';
  } else if (command === 'receipt') {
    options();
    tool = 'receipt';
    args = { request_id: required(action) };
  } else if (action === 'models') {
    options('type', 'limit', 'offset');
    tool = 'list_models';
    args = { query: value, type: flags.type, limit: integer(flags, 'limit', 1, 50), offset: integer(flags, 'offset') };
  } else if (action === 'describe') {
    options();
    tool = 'describe_model';
    args = { model: required(value) };
  } else if (action === 'estimate') {
    options('input-tokens', 'output-tokens', 'quantity');
    tool = 'estimate_cost';
    args = { model: required(value), input_tokens: integer(flags, 'input-tokens'),
      output_tokens: integer(flags, 'output-tokens'), quantity: integer(flags, 'quantity', 1, 1000000) };
  } else if (action === 'task') {
    options('endpoint');
    tool = 'get_task';
    args = { task_id: required(value), endpoint: required(flags.endpoint) };
  } else if (action === 'preview' || action === 'run') {
    const submit = action === 'run';
    options('prompt', 'endpoint', 'max-tokens', 'duration', 'size', ...(submit ? ['confirm', 'preview-id'] : []));
    if (submit && (!flags.confirm || !flags['preview-id']?.trim())) {
      throw new Error('Get user approval, then repeat the exact preview with --preview-id ID --confirm.');
    }
    tool = 'run_model';
    args = { model: required(value), endpoint: required(flags.endpoint), prompt: required(flags.prompt),
      size: flags.size, duration: integer(flags, 'duration', 1), max_tokens: integer(flags, 'max-tokens', 1),
      dry_run: !submit, preview_id: flags['preview-id'] };
  } else usage();

  const context = await profileContext(env, flags.profile);
  const session = await deviceSession('use', flags, context, io);
  const submitting = tool === 'run_model' && !args.dry_run;
  if ((submitting || tool === 'get_task' || tool === 'receipt') && session.scope !== paid) throw new Error('This device grant is read-only.');
  try {
    const result = await callDevice(io, session, tool, args);
    if (tool === 'run_model' && result.submit !== submitting) throw new Error('Unexpected device submission status.');
    return result;
  } catch (error) {
    if (!submitting) throw error;
    throw new APIError(`Submission unconfirmed. Run modelsell receipt SUBMISSION_ID --profile ${context.profile} using the submission_id from the preview. Do not resubmit.`, {
      code: 'submission_unconfirmed', retryable: false
    });
  }
}
