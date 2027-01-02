// Exercise the built renderer without starting an HTTP server, external sites or real installers.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { agentSetup } from '../../src/api/agents.js';
import { OFFICIAL_NODES } from '../../src/api/config.js';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const executablePath = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  process.env.ProgramFiles + '/Google/Chrome/Application/chrome.exe',
  process.env['ProgramFiles(x86)'] + '/Microsoft/Edge/Application/msedge.exe',
].find((p) => p && existsSync(p));
const browser = await chromium.launch({ executablePath });
const page = await browser.newPage({ viewport: { width: 1064, height: 696 }, reducedMotion: 'reduce' });
page.setDefaultTimeout(4500);
const errors = [];
page.on('pageerror', (err) => {
  errors.push(err.message);
  console.error(err.message);
});
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});
await page.route(/^https?:/, (route) => {
  errors.push('Unexpected request');
  return route.abort();
});
const guides = (await agentSetup('', {}, {})).clients;
const links = await Promise.all(guides.map((c) => agentSetup(c.slug, { 'read-only': true }, {})));
const targets = [
  'codex',
  'claude',
  'workbuddy',
  'gemini',
  'openclaw',
  'opencode',
  'qwen',
  'kimi',
  'crush',
  'droid',
  'codebuddy',
];
const options = await Promise.all(
  targets.map(async (target) => {
    const { name, slug, install_supported } = await agentSetup(target, {}, {});
    return {
      target,
      name,
      slug,
      install_supported,
      command: 'npm install -g example',
      available: true,
      source: 'npm',
    };
  })
);
for (const g of guides) assert.ok(existsSync('.build/ui/marks/' + g.slug + '.png'), g.slug);
await mkdir('.build/shots', { recursive: true });
await page.addInitScript(
  ({ nodes, options, guides, links }) => {
    const events = {};
    const fixture = (window.fixture = {
      profile: 'default',
      active: 'default',
      profiles: [],
      agent: false,
      registration: null,
      model: '',
      base: nodes[0].url,
      calls: [],
    });
    const id = '93f21c67-8703-4cd0-a76e-79b17665eef6';
    const change = { changed: true, change_id: id };
    const file = 'C:\\Users\\测试用户\\.codex\\config.toml';
    const quota = { remaining: 843000, used: 257000 };
    const usage = {
      totals: {
        entries: 205,
        charges: 200,
        refunds: 2,
        errors: 3,
        consumed_quota: 200000,
        net_quota: 199000,
        input_tokens: 818000,
        completion_tokens: 128000,
        cache_read_tokens: 12900,
      },
      window: { count: 205, oldest: 1756030000, newest: 1756100000 },
      by_model: ['gpt-5.5', 'claude-sonnet-4-6', 'gemini-3-pro'].map((model, i) => ({
        model,
        consumed_quota: [108640, 60000, 31360][i],
        net_quota: [107640, 60000, 31360][i],
        charges: [104, 60, 36][i],
        errors: i,
        refunds: 2 - i,
        input_tokens: 4000,
        completion_tokens: 320,
      })),
    };
    const cli = async (op, p) => {
      fixture.calls.push({ op, ...p, key: undefined });
      switch (op) {
        case 'installOptions':
          return options;
        case 'nodes':
          return { nodes };
        case 'profiles':
          return {
            active: fixture.active,
            profiles: ['default', ...fixture.profiles.filter((x) => x !== 'default')].map((profile) => ({
              profile,
              configured: fixture.profiles.includes(profile),
              base_url: fixture.base,
            })),
          };
        case 'scan':
          return {
            version: '0.8.0',
            mcp: { local_handshake: true, tool_count: 9, full_tool_count: 13 },
            clients: options.map((c, i) => ({
              ...c,
              config_files: [],
              executable: fixture.agent && i < (fixture.installedCount || 1) ? 'codex.exe' : null,
              provider: i === 0 ? { model: fixture.model } : {},
              registration: (i === (fixture.registrationTarget ?? 0) && fixture.registration) || {
                status: 'missing',
              },
            })),
          };
        case 'quota':
          if (fixture.error) throw Error('额度查询失败');
          return quota;
        case 'usage':
          return usage;
        case 'logs':
          return {
            window: usage.window,
            logs: [
              {
                created_at: 1756100000,
                model: p.model || 'gpt-5.5',
                type: 'consume',
                quota: 320,
                request_id: 'r-example',
              },
            ],
          };
        case 'guides':
          return { clients: guides };
        case 'guide':
          return links.find((x) => x.slug === p.slug);
        case 'install':
          fixture.agent = true;
          return {};
        case 'websiteLogin':
          if (!p.attempt || p.attempt === fixture.attempt) throw Error('Invalid login attempt');
          fixture.attempt = p.attempt;
          return new Promise((resolve) => {
            fixture.finish = resolve;
          });
        case 'cancelLogin':
          if (p.attempt === fixture.attempt) fixture.finish?.({ cancelled: true });
          return {};
        case 'retryLogin':
          if (p.attempt !== fixture.attempt) throw Error('Wrong login attempt');
        case 'login':
          fixture.profiles.push(p.profile);
          return { authenticated: true, profile: p.profile };
        case 'useProfile':
          fixture.active = p.profile;
          return {};
        case 'removeProfile':
          fixture.profiles = fixture.profiles.filter((x) => x !== p.profile);
          return {};
        case 'models':
          return {
            models: [
              { id: 'gpt-5.5', category: 'text', endpoints: ['openai-response'] },
              { id: 'image-only', category: 'image', endpoints: ['openai'] },
              { id: 'no-tools', category: 'text', endpoints: ['openai-response'], capabilities: [] },
              { id: 'bad-tools', category: 'text', endpoints: ['openai-response'], capabilities: 'tools' },
              { id: 'bad-endpoints', category: 'text', endpoints: 'openai-response' },
            ],
          };
        case 'configure':
          if (!p.previewId)
            return {
              dry_run: true,
              would_change: true,
              profile: p.profile,
              base_url: p.base,
              models: { codex: 'gpt-5.5' },
              checks: { codex: { compatible: true } },
              preview_id: 'b'.repeat(64),
              files: [{ path: file, action: 'update', fields: ['model', 'model_providers'] }],
            };
          if (p.model !== 'gpt-5.5' || p.previewId !== 'b'.repeat(64)) throw Error('Wrong preview');
          fixture.model = p.model;
          return change;
        case 'undo':
          if (!p.confirm) return { dry_run: true, change_id: id, files: [file] };
          fixture.model = '';
          return change;
        case 'mcp':
          if (!p.confirm)
            return {
              ...p,
              dry_run: true,
              would_change: true,
              conflict: !!fixture.conflict,
              status: 'missing',
              scope: p.remove ? fixture.registration.scope : 'user',
              remaining: p.remove ? fixture.remaining : undefined,
              file: p.remove ? fixture.registration.file : file,
              registration_id: p.registrationId,
              registration: { command: 'C:\\Program Files\\ModelSell\\helpers\\modelsell.exe' },
              removable: true,
            };
          if (p.remove && p.registrationId !== 'a'.repeat(64)) throw Error('Wrong registration');
          const updatedFile = p.remove ? fixture.registration.file : file;
          fixture.registration = p.remove
            ? fixture.remaining || null
            : {
                status: 'registered',
                scope: 'user',
                profile: p.profile,
                removable: true,
                read_only: p.full !== 'true',
                file,
                registration_id: 'a'.repeat(64),
              };
          return { ...change, file: updatedFile, remaining: p.remove ? fixture.remaining : undefined };
        case 'testNodes':
          return {
            nodes: nodes.map((n, i) => ({
              ...n,
              latency_ms: 20 + i,
              reachable: true,
              attempts: 3,
              succeeded: 3,
            })),
          };
        case 'switchNode':
          if (p.from !== fixture.base) throw Error('Wrong original endpoint');
          fixture.base = p.base;
          return { ...change, updated_agents: ['codex'] };
        default:
          throw Error('Unexpected operation ' + op);
      }
    };
    window.runtime = {
      WindowSetSize: (w, h) => {
        fixture.size = [w, h];
      },
      WindowCenter: () => {},
      EventsOn: (name, fn) => {
        events[name] = fn;
        return () => delete events[name];
      },
      ClipboardSetText: async () => true,
    };
    window.go = { main: { App: { Call: async (op, p) => JSON.stringify(await cli(op, p)) } } };
  },
  { nodes: OFFICIAL_NODES, options, guides, links }
);
const button = (name) => page.getByRole('button', { name, exact: true }).first();
const click = (name) => button(name).click();
const see = (text) => page.getByText(text, { exact: true }).first().waitFor();
const shot = async (name) => {
  const outside = await page.evaluate(() =>
    [...document.querySelectorAll('main,header,.screen,.card,.metrics')]
      .filter(
        (el) =>
          el.scrollWidth > el.clientWidth + 2 ||
          (el.scrollHeight > el.clientHeight + 2 && getComputedStyle(el).overflowY !== 'auto')
      )
      .map((el) => [el.className, el.scrollWidth, el.clientWidth, el.scrollHeight, el.clientHeight])
  );
  assert.deepEqual(outside, [], name + ' container overflow ' + JSON.stringify(outside));
  await page.screenshot({ path: '.build/shots/' + name + '.png' });
};
try {
  await page.goto(new URL('../.build/ui/index.html', import.meta.url).href);
  await see('还未检测到 Agent');
  await shot('welcome');
  assert.deepEqual(await page.evaluate(() => window.fixture.size), [1048, 680]);
  await click('前往官网登录');
  await see('等待官网返回…');
  await click('取消');
  await see('欢迎使用 ModelSell');
  await click('前往官网登录');
  await see('等待官网返回…');
  await click('取消');
  await see('欢迎使用 ModelSell');
  await click('节点');
  await click('本机测速');
  await see('20 ms');
  await click('使用此地址');
  await click('首页');
  await click('使用 API Key');
  await page.getByPlaceholder('粘贴密钥').fill('fixture-key');
  await click('验证并连接');
  await see('843,000');
  await shot('dashboard');
  assert.ok(await page.locator('.ring circle').first().getAttribute('stroke-dasharray'));
  assert.equal(await page.locator('.ring circle').count(), 3);
  await click('用量');
  await see('按模型统计');
  await click('查看日志');
  await see('r-example');
  await shot('logs');
  await click('Agent');
  await see('可用工具 · 11');
  await shot('agents');
  await click('安装');
  await see('安装来源');
  await click('确认安装');
  await see('本机工具 · 1');
  await click('配置模型');
  await see('gpt-5.5');
  assert.equal(await page.getByText(/image-only|no-tools|bad-tools|bad-endpoints/).count(), 0);
  await click('预览配置');
  await see('确认应用');
  await shot('preview');
  await click('确认应用');
  await see('切换模型');
  await click('撤销配置');
  await click('预览撤销');
  await click('确认撤销');
  await see('配置模型');
  await click('接入指南');
  await page.getByPlaceholder('搜索全部接入指南').fill('workbuddy');
  await see('打开官方指南');
  await click('MCP');
  await see('本机自检通过');
  await shot('mcp');
  await page.evaluate(() => (window.fixture.conflict = true));
  await click('安装');
  await see('存在同名服务或配置已变化，请返回并刷新。');
  assert.ok(await button('确认安装').isDisabled());
  await click('取消');
  await page.evaluate(() => (window.fixture.conflict = false));
  await click('安装');
  await click('完整');
  await click('确认安装');
  await see('已安装 · 完整');
  await click('删除');
  await click('确认删除');
  await see('安装状态');
  await page.evaluate(() => {
    const row = {
      status: 'registered',
      removable: true,
      file: 'C:\\Users\\demo\\.claude.json',
      registration_id: 'a'.repeat(64),
    };
    window.fixture.registrationTarget = 1;
    window.fixture.installedCount = 2;
    window.fixture.registration = { ...row, scope: 'local', read_only: true };
    window.fixture.remaining = { ...row, scope: 'user', profile: 'other', read_only: false };
  });
  await click('刷新');
  await click('删除');
  await see('主目录本地注册 · 已安装 · 只读');
  await see('删除后仍有用户级注册，完整权限，账户 other。');
  await click('确认删除');
  await see('用户级 · other');
  assert.match(await page.locator('.toast').innerText(), /仍有用户级注册/);
  await click('节点');
  await click('本机测速');
  await see('20 ms');
  await click('切换地址');
  await shot('network');
  assert.ok(await page.locator('.space-list').evaluate((el) => el.scrollHeight <= el.clientHeight + 1));
  await click('验证并切换');
  await see('当前账户 · default');
  await click('default');
  await click('添加账户');
  await click('前往官网登录');
  await see('等待官网返回…');
  await page.evaluate(() => window.fixture.finish({ retry: true }));
  await click('重试保存');
  await see('account-2');
  await click('account-2');
  await click('设为 CLI 默认账户');
  await see('已设为 CLI 默认账户');
  await page.evaluate(() => (window.fixture.installedCount = 4));
  await click('首页');
  await click('刷新');
  await see('全部 4');
  await shot('many-agents');
  await click('全部 4');
  await see('本机工具 · 4');
  await click('首页');
  await page.evaluate(() => (window.fixture.error = true));
  await click('刷新');
  await see('额度查询失败');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 960, height: 615 });
  await shot('dark');
  for (const tab of ['MCP', 'Agent', '节点', '用量']) {
    await click(tab);
    await shot('compact-' + tab);
  }
  assert.deepEqual(errors, []);
  console.log(
    'PASS first launch, accounts, authorization, metrics, logs, install, model preview, undo, MCP, node sync and compact dark layout'
  );
} catch (err) {
  await page.screenshot({ path: '.build/shots/failure.png' });
  console.error(await page.locator('body').innerText(), errors);
  throw err;
} finally {
  await browser.close();
}
