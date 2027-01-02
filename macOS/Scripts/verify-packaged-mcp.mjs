// Start only the verified app's own helper, under a private home without a global modelsell.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseConfig } from '../../src/api/changes.js';

const helper = resolve(process.argv[2], 'Contents/Helpers/modelsell');
const home = await mkdtemp(join(tmpdir(), 'modelsell-test-'));
const options = { cwd: home, env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 15000 };
const cli = (...args) => JSON.parse(execFileSync(helper, [...args, '--json'], options));
const messages = [
  { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {},
    clientInfo: { name: 'mac-test', version: '1' } } },
  { method: 'notifications/initialized' }, { id: 2, method: 'tools/list' },
  { id: 3, method: 'tools/call', params: { name: 'modelsell_status', arguments: {} } }
].map(m => JSON.stringify({ jsonrpc: '2.0', ...m })).join('\n') + '\n';

try {
  const root = join(home, 'Login Directory');
  options.env.MODELSELL_CONFIG_DIR = root;
  await mkdir(join(root, 'profiles/work'), { recursive: true });
  await writeFile(join(root, 'profiles/work/credentials.json'), JSON.stringify({ apiKey: 'local-fixture', baseUrl: 'https://bound.example' }));
  for (const target of ['codex', 'claude', 'workbuddy']) {
    const inspect = () => cli('agent', 'detect', '--target', target).clients[0].registration;
    for (const readOnly of [true, false]) {
      const args = ['agent', target, '--install', '--bundled', '--profile', 'work', ...(readOnly ? ['--read-only'] : [])];
      const plan = cli(...args, '--dry-run');
      assert.ok(plan.would_change && !plan.conflict && !plan.changed);
      const result = cli(...args);
      assert.ok(result.changed && result.change_id && result.file === plan.file);
      const data = parseConfig(result.file, await readFile(result.file, 'utf8'));
      const registration = (data.mcp_servers ?? data.mcpServers).modelsell;
      assert.deepEqual(registration, { command: helper, args: ['mcp', ...(readOnly ? ['--read-only'] : []), '--profile', 'work', '--config-dir', root] });
      const env = { ...options.env, MODELSELL_CONFIG_DIR: join(home, 'Different Directory') };
      const replies = execFileSync(helper, registration.args, { ...options, env, input: messages }).trim().split('\n').map(JSON.parse);
      const tools = replies.find(r => r.id === 2).result.tools;
      assert.equal(tools.length, readOnly ? 9 : 13);
      assert.ok(tools.some(t => t.name === 'modelsell_discover' && t.annotations.readOnlyHint));
      assert.equal(tools.some(t => t.name === 'modelsell_api_request'), !readOnly);
      const status = JSON.parse(replies.find(r => r.id === 3).result.content[0].text);
      assert.ok(status.authenticated && status.base_url === 'https://bound.example');
      assert.ok(!JSON.stringify(replies).includes('local-fixture'));
      const entry = inspect();
      assert.ok(entry.removable && entry.bundled && entry.read_only === readOnly && entry.profile === 'work');
      const remove = ['agent', target, '--remove', '--registration-id', entry.registration_id];
      assert.ok(cli(...remove, '--dry-run').would_change);
      const removed = cli(...remove);
      assert.ok(removed.changed && removed.change_id);
      assert.equal(inspect().status, 'missing');
      cli('undo', removed.change_id);
      assert.deepEqual(inspect(), entry);
      cli('undo', result.change_id);
      assert.equal(inspect().status, 'missing');
      console.log('PASS', target, tools.length, 'tools, local status, removal and restoration');
    }
  }
} finally {
  await rm(home, { recursive: true, force: true });
}
