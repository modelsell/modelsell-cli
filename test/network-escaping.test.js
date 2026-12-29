import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { agentPaths } from '../src/agent-paths.js';
import { stageAgentSwitch } from '../src/agent-network.js';
import { ChangeSet, undoChange } from '../src/api/changes.js';

const west = 'https://api.modelsell.cc', hk = 'https://api-hk.modelsell.cc';
const escaped = 'https:\\/\\/api.modelsell.cc';
const unicode = '\\u0068ttps\\u003a\\u002f\\u002F\\u0061pi\\u002Emodelsell.cc';
const key = 'sample-key';

test('node switches preserve JSON and JSONC escaping outside managed origins', async t => {
  const HOME = await mkdtemp(path.join(os.tmpdir(), 'modelsell-escaping-'));
  t.after(() => rm(HOME, { recursive: true, force: true }));
  const env = { HOME, MODELSELL_CONFIG_DIR: path.join(HOME, 'private') };
  const file = agentPaths(HOME);
  const records = [
    [file.claude, url => '{"env":{"ANTHROPIC_AUTH_TOKEN":"sample-key","ANTHROPIC_BASE_URL":"' + url +
      '"},"literal":"\\\\u0068ttps://api.modelsell.cc"}\n', unicode, '\\u0068ttps\\u003a\\u002f\\u002Fapi-hk.modelsell.cc'],
    [file.opencode + 'c', url => '// keep "' + escaped + '"\r\n{"provider": {\r\n' +
      '  "modelsell":{"options": {"apiKey":"sample-key", "baseURL":"' + url + '\\/v1"}},\r\n' +
      '  "other":{"options":{"baseURL":"' + escaped + '\\/v1"}}, /* ' + west + ' */\r\n}}\r\n',
      escaped, 'https:\\/\\/api-hk.modelsell.cc'],
    [file.workbuddy, url => '[{"name":"A (ModelSell)","apiKey":"sample-key","url":"' + url +
      '\\u002fv1\\/chat\\/completions"},{"name":"B (ModelSell)","apiKey":"different","url":"' + escaped +
      '\\/v1\\/chat\\/completions"}]', escaped, 'https:\\/\\/api-hk.modelsell.cc'],
    [file.droid, url => '{"customModels":[{"displayName":"D (ModelSell)","baseUrl":"' + url +
      '\\/v1","apiKeyHelper":"modelsell auth token --base-url ' + url + ' --profile work"}]}',
      escaped, 'https:\\/\\/api-hk.modelsell.cc']
  ];
  for (const [name, content, before] of records) {
    await mkdir(path.dirname(name), { recursive: true });
    await writeFile(name, content(before));
  }
  const changes = new ChangeSet(env.MODELSELL_CONFIG_DIR);
  const updated = await stageAgentSwitch(changes, env, { profile: 'work', apiKey: key, baseUrl: west, next: hk });
  assert.deepEqual(updated.sort(), ['claude', 'droid', 'opencode', 'workbuddy']);
  const { change_id } = await changes.finish();
  for (const [name, content, , after] of records) assert.equal(await readFile(name, 'utf8'), content(after));
  await undoChange(change_id, { env });
  for (const [name, content, before] of records) assert.equal(await readFile(name, 'utf8'), content(before));
});
