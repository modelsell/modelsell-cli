import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { VERSION } from '../version.js';
import { APIError, sleep } from './client.js';
import { readConfig, replace, withFileLock } from './file-transaction.js';

// A device grant is a bearer token for this MCP resource only. Project files,
// API key profiles, MODELSELL_BASE_URL and discovery links cannot retarget it.
const site = 'https://modelsell.com';
const auth = '/api/integrations/mcp';
const read = 'models.read';
export const paid = 'models.read models.run';
const validScope = value => value === read || value === paid;
const opaque = value => typeof value === 'string' && /^[a-zA-Z0-9._~+/=-]{1,4096}$/.test(value);
const seconds = value => Number.isInteger(value) && value > 0 && value <= 86400;
const invalid = () => new Error('Invalid ModelSell device response.');
const expired = () => new APIError('Device authorization expired. Register again.', { code: 'expired_token' });

async function post(io, route, data, token) {
  const form = data instanceof URLSearchParams;
  const headers = {
    Origin: site,
    'User-Agent': 'modelsell-cli/' + VERSION,
    'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json',
    Accept: 'application/json'
  };
  if (token) {
    headers.Authorization = 'Bearer ' + token;
    headers.Accept = 'application/json, text/event-stream';
    headers['MCP-Protocol-Version'] = '2025-11-25';
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, io.timeout);
  io.signal.addEventListener('abort', cancel, { once: true });
  if (io.signal.aborted) cancel();
  try {
    const response = await (io.fetch || fetch)(site + route, {
      method: 'POST', redirect: 'error', credentials: 'omit', headers,
      body: form ? data.toString() : JSON.stringify(data), signal: controller.signal
    });
    if (response.ok && form) {
      // ModelSell's revoke endpoint returns an empty 200. A proxy login
      // page, a JSON error or an accepted-but-pending response is not proof.
      const unconfirmed = new APIError('Device revocation unconfirmed. Local credentials were retained.', {
        code: 'revocation_unconfirmed'
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        throw unconfirmed;
      }
      for await (const chunk of response.body ?? []) {
        if (chunk.byteLength) throw unconfirmed;
      }
      return {};
    }
    if (!response.ok && !(route === auth + '/device/token' && response.status === 400)) {
      await response.body?.cancel();
      throw new APIError('ModelSell device request failed (HTTP ' + response.status + ').', { status: response.status });
    }
    const result = await response.json();
    if (!response.ok && !result?.error) throw invalid();
    return result;
  } catch (error) {
    // Never print a response body, bearer, device code or transport diagnostic.
    if (error instanceof APIError) throw error;
    throw new Error(controller.signal.aborted ? 'Device request cancelled or timed out.' : 'Could not read ModelSell device response.');
  } finally {
    clearTimeout(timer);
    io.signal.removeEventListener('abort', cancel);
  }
}

function publicPending(state, now, next) {
  return { status: 'pending_claim', authenticated: false, scope_requested: state.scope,
    verification_uri: state.uri, user_code: state.user, expires_in: Math.ceil((state.expires - now()) / 1000),
    interval: state.interval, next };
}

function checked(state) {
  if (state?.site !== site || !Number.isSafeInteger(state.expires) || !validScope(state.scope)) return false;
  if (state.access) return opaque(state.access) && opaque(state.client) && !state.device;
  return opaque(state.device) && seconds(state.interval) && Number.isSafeInteger(state.next) &&
    typeof state.user === 'string' && /^[A-Z2-7]{5}-[A-Z2-7]{5}$/.test(state.user) &&
    state.user !== state.device && state.uri === site + '/activate';
}

// Report only local state. The permissions command verifies live access.
export async function deviceProfileStatus(dir, now = Date.now) {
  const raw = await readConfig(path.join(dir, 'device.json'));
  if (raw === undefined) return 'none';
  let state;
  try { state = JSON.parse(raw); } catch { return 'invalid'; }
  if (!checked(state)) return 'invalid';
  if (state.expires <= now()) return 'expired';
  return state.access ? 'saved' : 'pending_claim';
}

async function revoke(io, state) {
  const form = new URLSearchParams({ token: state.access, client_id: state.client });
  await post(io, auth + '/revoke', form);
}

export async function deviceSession(action, flags, { dir, profile }, io) {
  const file = path.join(dir, 'device.json');
  // Use the same validated profile as the state file, even if the active
  // profile or MODELSELL_PROFILE changes before the next command.
  const loginCommand = 'modelsell auth login --device --wait --profile ' + profile;
  const revokeCommand = 'modelsell auth revoke --profile ' + profile;
  const now = io.now ?? Date.now;
  let raw = await readConfig(file), state;
  if (raw !== undefined) {
    try { state = JSON.parse(raw); } catch { throw new Error('Invalid device configuration.'); }
    if (!checked(state)) throw new Error('Invalid device configuration.');
  }
  const save = async value => {
    const next = value && JSON.stringify(value) + '\n';
    await mkdir(dir, { mode: 0o700, recursive: true });
    await withFileLock(file + '.lock', () => replace(file, raw, next));
    state = value;
    raw = next;
  };

  if (action === 'revoke') {
    if (!state) return { status: 'no_grant', authenticated: false };
    if (state.access) await revoke(io, state);
    const status = state.access ? 'revoked' : 'pending_discarded_locally';
    await save(undefined);
    return { status, authenticated: false };
  }
  if (state && state.expires <= now()) {
    await save(undefined);
    if (action !== 'register') throw expired();
  }
  if (action === 'register' && state?.access) throw new Error(`Revoke the current device grant with ${revokeCommand} before registering another.`);
  if (!state && (action === 'register' || action === 'login')) {
    const name = flags.name ?? 'ModelSell CLI';
    if (Buffer.byteLength(name.trim()) > 40 || !/^[\p{L}\p{N}][\p{L}\p{N} ._+-]*$/u.test(name.trim())) {
      throw new Error('Use --name starting with a letter or digit. Allowed characters include spaces, ._+- (40 bytes max).');
    }
    const scope = flags['allow-run'] ? paid : read;
    const start = now();
    const info = await post(io, auth + '/device', { client_name: name.trim(), scope });
    if (!seconds(info?.expires_in) || !seconds(info.interval)) throw invalid();
    const pending = { site, scope, name: name.trim(), device: info.device_code, user: info.user_code, uri: info.verification_uri,
      expires: start + info.expires_in * 1000, interval: info.interval, next: now() + info.interval * 1000 };
    if (!checked(pending)) throw invalid();
    await save(pending);
  }
  if (!state) throw new Error(`Use modelsell auth register --agent --profile ${profile} and ${loginCommand} first.`);
  if (action === 'register') {
    if (state.scope !== (flags['allow-run'] ? paid : read) || state.name !== (flags.name ?? 'ModelSell CLI').trim()) {
      throw new Error(`A different device request is pending. Discard it with ${revokeCommand} before registering another.`);
    }
    return publicPending(state, now, loginCommand);
  }
  if (action === 'login') {
    if (state.device && flags.wait) io.progress('Open ' + state.uri + ' and confirm code ' + state.user + ' only for your own request.');
    while (state.device) {
      if (state.expires <= now()) { await save(undefined); throw expired(); }
      const delay = Math.min(state.next, state.expires) - now();
      if (delay > 0) {
        if (!flags.wait) return publicPending(state, now, loginCommand);
        await (io.sleep || sleep)(delay, undefined, { signal: io.signal });
        continue;
      }
      // Reserve the poll slot atomically, including across separate CLI calls.
      await save({ ...state, next: now() + state.interval * 1000 });
      const result = await post(io, auth + '/device/token', { device_code: state.device });
      if (result?.error === 'slow_down' || result?.error === 'authorization_pending') {
        const interval = state.interval + (result.error === 'slow_down' ? 5 : 0);
        await save({ ...state, interval, next: now() + interval * 1000 });
        if (!flags.wait) return publicPending(state, now, loginCommand);
        continue;
      }
      if (result?.error === 'access_denied' || result?.error === 'expired_token') {
        await save(undefined);
        throw result.error === 'expired_token' ? expired() : new APIError('Device authorization denied.', { code: 'access_denied' });
      }
      if (result?.error || result?.token_type !== 'Bearer' || !seconds(result.expires_in)) throw invalid();
      const grant = { site, access: result.access_token, client: result.client_id, scope: result.scope,
        expires: now() + result.expires_in * 1000 };
      if (!checked(grant) || !grant.access) throw invalid();
      try {
        if (grant.scope === paid && state.scope !== paid) throw invalid();
        await save(grant);
      } catch (error) {
        await revoke(io, grant).catch(() => {});
        throw error;
      }
    }
    return { status: 'authorized', authenticated: true, scope: state.scope, expires_at: Math.floor(state.expires / 1000) };
  }
  if (!state.access) throw new Error(`Authorization pending. Run ${loginCommand}.`);
  return state;
}

export async function callDevice(io, state, name, args) {
  // ModelSell's Streamable HTTP server is stateless and returns JSON.
  const response = await post(io, '/mcp', {
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'modelsell_' + name, arguments: args }
  }, state.access);
  const result = response?.result?.structuredContent;
  if (response?.id !== 1 || response.jsonrpc !== '2.0' || response.error || response.result?.isError ||
      !result || typeof result !== 'object' || Array.isArray(result)) {
    throw new Error('Device tool ' + name + ' failed. Check the grant, model ID, endpoint and inputs.');
  }
  if (JSON.stringify(result).includes(state.access)) throw invalid();
  return result;
}
