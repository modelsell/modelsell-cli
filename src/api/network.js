import path from 'node:path';
import { OFFICIAL_NODES, isOfficialNode, profileContext } from './config.js';
import { businessError } from './client.js';
import { ChangeSet, readConfig, parseConfig } from './changes.js';
import { recoverPendingSwitch } from './file-transaction.js';
import { stageAgentSwitch } from '../agent-network.js';

const attempts = 3;

// Both modes use the same GET. Only an explicit switch supplies a key. Discard
// upstream messages and request IDs since proxies can echo credentials in them.
async function checkModels(url, { fetch = globalThis.fetch, timeout, signal }, apiKey) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, timeout);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const response = await fetch(new URL('/v1/models', url), {
      method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store',
      headers: { Accept: 'application/json', ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}) },
      signal: controller.signal
    });
    const { status } = response;
    if (response.redirected || (status !== 200 && (apiKey || status !== 401))) {
      await response.body?.cancel();
      return response.redirected || (status >= 300 && status < 400) ? '拒绝重定向' : 'HTTP ' + status;
    }
    const body = await response.json();
    if (status === 401) return body?.error?.type === 'new_api_error' ? null : 'HTTP 401';
    return Array.isArray(body?.data) && !businessError(body) ? null : '响应异常';
  } catch (error) {
    signal?.throwIfAborted();
    if (controller.signal.aborted || error?.name === 'TimeoutError') return '超时';
    if (error instanceof SyntaxError) return '响应异常';
    if (error?.cause?.message === 'unexpected redirect') return '拒绝重定向';
    if (['ENOTFOUND', 'EAI_AGAIN'].includes(error?.cause?.code)) return '域名解析失败';
    return '连接失败';
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

export async function testNodes(options) {
  return Promise.all(OFFICIAL_NODES.map(async node => {
    const samples = [];
    let error;
    for (let i = 0; i < attempts; i++) {
      const start = performance.now();
      const failure = await checkModels(node.url, options);
      if (failure) error = failure;
      else samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    const succeeded = samples.length;
    const middle = Math.floor(succeeded / 2);
    const median = !succeeded ? null : Math.round((samples[middle] + samples[succeeded - 1 - middle]) / 2);
    return {
      ...node, reachable: succeeded > 0, latency_ms: median,
      succeeded, attempts, ...(error ? { error } : {})
    };
  }));
}

export async function switchNode(env, flags, options) {
  const target = flags['base-url'];
  if (!flags.yes || !flags.profile || !target) {
    throw new Error('Use modelsell network use --profile NAME --base-url URL --yes.');
  }
  if (!isOfficialNode(target)) throw new Error('请选择 network list 中的官方接口地址。');
  const { dir, profile, rootDir } = await profileContext(env, flags.profile);
  const file = path.resolve(dir, 'credentials.json');
  await recoverPendingSwitch(file);
  const changes = new ChangeSet(rootDir);
  const before = await changes.read(file);
  const saved = parseConfig(file, before);
  if (typeof saved?.apiKey !== 'string' || !saved.apiKey || /\s/.test(saved.apiKey)) {
    throw new Error('该账号尚未登录，请先登录。');
  }
  if (!isOfficialNode(saved.baseUrl)) throw new Error('自定义地址的账号无法直接切换到官方节点，请重新登录。');
  if (flags['from-url'] !== undefined && flags['from-url'] !== saved.baseUrl) {
    throw new Error('当前接口地址已变更，请刷新后重试。');
  }

  const failure = await checkModels(target, options, saved.apiKey);
  if (failure) throw new Error('新地址验证失败（' + failure + '）。');
  options.signal?.throwIfAborted();
  // Recheck path types after the network wait and compare the exact snapshot
  // inside the writer lock, including any metadata unrelated to the API key.
  await profileContext(env, profile);
  if (await readConfig(file) !== before) throw new Error('登录信息已变更，请刷新后重试。');
  const changed = saved.baseUrl !== target;
  const info = { authenticated: true, profile, previous_base_url: saved.baseUrl, base_url: target, changed, updated_agents: [] };
  if (!changed) return info;
  info.updated_agents = await stageAgentSwitch(changes, env, {
    profile, baseUrl: saved.baseUrl, apiKey: saved.apiKey, next: target
  });
  await changes.stage(file, JSON.stringify({ ...saved, baseUrl: target }, null, 2) + '\n', true);
  options.signal?.throwIfAborted();
  const result = await changes.finish(false, { nodeSwitch: true });
  if (result.change_id) info.change_id = result.change_id;
  return info;
}
