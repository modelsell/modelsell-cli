import { useState } from 'preact/hooks';
import { BookOpen, Plus, ArrowUpRight, Check, Download, FileCheck2, Sparkles } from 'lucide-preact';
import {
  Mark,
  Note,
  Query,
  Row,
  Title,
  SearchBox,
  useQuery,
  useStudio,
  call,
  Connect,
  CopyButton,
} from './shared';

export function Agents({ all = false }) {
  const { clients, scan, open } = useStudio();
  const [library, setLibrary] = useState(all);
  const [text, setText] = useState('');
  const found = clients.filter((c) => c.executable || c.config_files.length);
  const visible = library || !found.length;
  const list = (visible ? clients : found).filter((c) =>
    (c.name + ' ' + c.target).toLowerCase().includes(text.trim().toLowerCase())
  );
  return (
    <>
      <Title
        title={visible ? '添加 Agent' : '我的 Agent'}
        hint={visible ? '选择工具进行安装，也可以提前配置模型。' : '选择已检测到的工具，查看或切换模型。'}
      >
        {found.length > 0 && (
          <button
            onClick={() => {
              setText('');
              setLibrary(!visible);
            }}
          >
            {visible ? (
              '我的 Agent'
            ) : (
              <>
                <Plus /> 添加 Agent
              </>
            )}
          </button>
        )}
        <button onClick={() => open('guides')}>
          <BookOpen /> 接入指南
        </button>
      </Title>
      <Query query={scan}>
        {() => (
          <div class="card stack grow">
            <div class="row">
              <h2 class="grow">
                {visible ? '可用工具' : '本机工具'} · {list.length}
              </h2>
              <SearchBox text={text} set={setText} placeholder="搜索 Agent" />
            </div>
            <div class="agent-grid scroll grow">
              {list.map((c) => (
                <div class="agent row" key={c.target}>
                  <Mark slug={c.slug} size={42} />
                  <div class="grow">
                    <strong>{c.name}</strong>
                    <small title={c.provider?.model}>
                      {c.provider?.model ||
                        (c.executable ? '已安装' : c.config_files.length ? '已检测到配置' : c.option.source)}
                    </small>
                  </div>
                  {!c.executable && <button onClick={() => open('installer', { client: c })}>安装</button>}
                  {(c.target !== 'kimi' || c.config_files.length > 0) && (
                    <button
                      class={c.executable ? 'primary' : 'soft'}
                      onClick={() => open('configure', { client: c })}
                    >
                      {c.provider?.model ? '切换模型' : '配置模型'}
                    </button>
                  )}
                </div>
              ))}
              {!list.length && <p>没有找到匹配的工具。</p>}
            </div>
          </div>
        )}
      </Query>
    </>
  );
}

export function Installer({ client: c }) {
  const { run, record, nav, open, external } = useStudio();
  const option = c.option;
  const install = () =>
    run('正在安装 ' + c.name + '，请勿关闭应用…', async () => {
      await call('install', { target: c.target });
      nav(2);
      record({}, c.name + ' 已安装，正在重新检测。');
    });
  return (
    <>
      <Title title={'安装 ' + c.name} back hint="安装 Agent 软件不会修改现有模型或 MCP 设置。" />
      <div class="columns grow">
        <div class="card center empty">
          <Mark slug={c.slug} size={90} />
          <h2>{c.name}</h2>
          <p>{option.source}</p>
          {c.target !== 'kimi' && (
            <button onClick={() => open('configure', { client: c })}>先配置模型</button>
          )}
        </div>
        <div class="card stack">
          <h2>安装来源</h2>
          <div class="scroll grow stack">
            <p>{option.source}</p>
            {option.command ? (
              <>
                <code>{option.command}</code>
                <p>将安装到当前用户的 npm 目录。安装过程会下载依赖，部分软件会执行厂商提供的安装脚本。</p>
                {!option.available && (
                  <Note warning>未找到支持自动安装的 Node.js 和 npm 环境，请查看官方安装说明。</Note>
                )}
              </>
            ) : (
              <p>请根据官网说明安装 Windows 版本，完成后回到本窗口按 Ctrl+R 重新检测。</p>
            )}
            {c.target === 'kimi' && <Note>CLI 仅支持旧版 Kimi 配置文件。新版 Kimi 请参照官网手动接入。</Note>}
          </div>
          <div class="row end">
            <button onClick={() => external({ page: 'installer', target: c.target })}>
              打开官网 <ArrowUpRight />
            </button>
            {option.available && (
              <button class="primary" onClick={install}>
                <Download /> 确认安装
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function compatible(m, target) {
  if (
    typeof m?.id !== 'string' ||
    !m.id ||
    m.category !== 'text' ||
    !Array.isArray(m.endpoints) ||
    (m.catalog_only != null && !Array.isArray(m.catalog_only)) ||
    (m.capabilities != null &&
      (!Array.isArray(m.capabilities) ||
        !m.capabilities.some((c) => ['tools', 'function_calling'].includes(c))))
  )
    return false;
  const routes = m.endpoints.filter((e) => !m.catalog_only?.includes(e));
  const required = { codex: 'openai-response', claude: 'anthropic', gemini: 'gemini' }[target];
  if (required) return routes.includes(required);
  return ['openclaw', 'qwen', 'kimi', 'droid'].includes(target)
    ? routes.some((e) => ['openai', 'openai-response', 'anthropic'].includes(e))
    : routes.includes('openai');
}

export function Configure({ client: c }) {
  const { configured, profile, base, run, record, nav } = useStudio();
  const [model, choose] = useState('');
  const [filter, setFilter] = useState('');
  const [plan, preview] = useState(null);
  const catalog = useQuery(configured ? 'models' : null, { profile });
  const models =
    catalog.data?.models.filter(
      (m) => compatible(m, c.target) && m.id.toLowerCase().includes(filter.trim().toLowerCase())
    ) || [];
  const pick = (m) => {
    choose(m);
    preview(null);
  };
  const inspect = () =>
    run('正在核对授权和配置文件…', async () => {
      const result = await call('configure', { target: c.target, profile, base, model });
      if (
        !result.dry_run ||
        result.changed ||
        result.profile !== profile ||
        result.base_url !== base ||
        !result.checks?.[c.target]?.compatible ||
        !result.models?.[c.target] ||
        !result.preview_id
      )
        throw new Error('预览与当前账户不一致，请重新检测。');
      preview(result);
    });
  const apply = () =>
    run('正在保存配置…', async () => {
      preview(null);
      const pinned = plan.models[c.target];
      const result = await call('configure', {
        profile,
        base,
        target: c.target,
        model: pinned,
        previewId: plan.preview_id,
      });
      nav(2);
      record(result, result.changed ? c.name + ' 已配置 ' + pinned + '。请重启 Agent。' : '配置未变化。');
    });
  return (
    <>
      <Title title={'配置 ' + c.name} back hint="预览不会写入文件，也不会调用模型。" />
      {!configured ? (
        <div class="card center empty grow">
          <Mark slug={c.slug} size={70} />
          <h2>登录后为 {c.name} 选择模型</h2>
          <Connect manual />
        </div>
      ) : (
        <div class="columns grow">
          <div class="card stack">
            <Row
              title={c.name}
              sub={c.provider?.model ? '当前模型 · ' + c.provider.model : '选择一个兼容的授权模型'}
              icon={<Mark slug={c.slug} />}
            />
            <button class={'choice ' + (!model ? 'selected' : '')} onClick={() => pick('')}>
              <Sparkles />
              自动推荐{!model && <Check />}
            </button>
            {catalog.error ? (
              <>
                <Note warning>{catalog.error}</Note>
                <input
                  placeholder="手动输入模型 ID"
                  value={model}
                  onInput={(e) => pick(e.currentTarget.value.trim())}
                />
              </>
            ) : (
              <Query query={catalog}>
                {() => (
                  <>
                    <SearchBox text={filter} set={setFilter} placeholder="搜索模型 ID" />
                    <div class="scroll grow list">
                      {models.map((m) => (
                        <button
                          key={m.id}
                          class={'choice ' + (model === m.id ? 'selected' : '')}
                          onClick={() => pick(m.id)}
                        >
                          <span class="grow">{m.id}</span>
                          {model === m.id && <Check />}
                        </button>
                      ))}
                      {!models.length && <p>未找到兼容的模型。</p>}
                    </div>
                  </>
                )}
              </Query>
            )}
          </div>
          <div class="card stack">
            <h2 class="row">
              <FileCheck2 />
              配置预览
            </h2>
            <div class="stack scroll grow">
              <div class="well">
                <small>本机账户 · {profile}</small>
                <p>{base}</p>
                <strong>{plan?.models[c.target] || model || '自动推荐'}</strong>
              </div>
              {plan ? (
                <>
                  {plan.files.map((f) => (
                    <div class="file" key={f.path}>
                      <b>{{ create: '新建', update: '更新', unchanged: '无变化' }[f.action]}</b>
                      {f.writes_credentials && <span class="badge warn">包含密钥</span>}
                      <code>{f.path}</code>
                      <small>{f.fields.join(' · ')}</small>
                    </div>
                  ))}
                  {!plan.would_change && <Note>当前配置已是最新。</Note>}
                  {plan.files.some((f) => f.writes_credentials) && (
                    <Note warning>目标配置和本地备份可能包含 API Key，请妥善保管。</Note>
                  )}
                </>
              ) : (
                <p>预览会列出配置路径，并提示哪些文件将保存凭据。确认后会保留原配置的本地备份。</p>
              )}
              {c.target === 'claude' && (
                <Note>为使所选模型生效，将移除设置文件中的 ANTHROPIC_MODEL 覆盖值，可通过撤销恢复。</Note>
              )}
              {['workbuddy', 'codebuddy', 'droid'].includes(c.target) && (
                <Note>保存后请在客户端选择自定义模型。</Note>
              )}
            </div>
            <button class="primary" disabled={plan && !plan.would_change} onClick={plan ? apply : inspect}>
              {plan ? '确认应用' : '预览配置'}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export function Guides() {
  const { profile, external } = useStudio();
  const [term, setTerm] = useState('');
  const [slug, select] = useState('');
  const catalog = useQuery('guides');
  const list =
    catalog.data?.clients.filter((c) =>
      (c.name + ' ' + c.slug).toLowerCase().includes(term.trim().toLowerCase())
    ) || [];
  const client = list.find((x) => x.slug === slug) || list[0];
  const guide = useQuery(client ? 'guide' : null, { slug: client?.slug, profile });
  return (
    <>
      <Title title="接入指南" hint="查看 CLI 提供的只读接入示例，复制命令前请确认已安装全局 CLI。" back />
      <div class="columns grow">
        <div class="card stack">
          <SearchBox text={term} set={setTerm} placeholder="搜索全部接入指南" />
          <Query query={catalog}>
            {() => (
              <div class="scroll grow list">
                {list.map((c) => (
                  <button class={'choice ' + (client === c ? 'selected' : '')} onClick={() => select(c.slug)}>
                    <Mark slug={c.slug} size={32} />
                    {c.name}
                  </button>
                ))}
                {!list.length && <p>没有匹配的工具。</p>}
              </div>
            )}
          </Query>
        </div>
        <div class="card stack">
          <Query query={guide}>
            {(data) => (
              <>
                <Row title={data.name} sub={data.mode.toUpperCase()} icon={<Mark slug={data.slug} />} />
                <div class="scroll grow stack">
                  {data.registration && (
                    <div>
                      <h3>接入配置</h3>
                      <Snippet
                        text={
                          typeof data.registration === 'string'
                            ? data.registration
                            : JSON.stringify(data.registration, null, 2)
                        }
                      />
                    </div>
                  )}
                  {data.check?.map((text) => (
                    <Snippet text={text} />
                  ))}
                  {data.verify && <p>{data.verify}</p>}
                </div>
                <button class="primary" onClick={() => external({ page: 'guide', slug: data.slug })}>
                  打开官方指南 <ArrowUpRight />
                </button>
              </>
            )}
          </Query>
        </div>
      </div>
    </>
  );
}
function Snippet({ text }) {
  return (
    <div class="well row">
      <code class="grow">{text}</code>
      <CopyButton text={text} />
    </div>
  );
}
