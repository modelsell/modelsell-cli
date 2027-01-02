import { useState } from 'preact/hooks';
import { Check, ShieldCheck, Blocks, Plus, Trash2, Undo2 } from 'lucide-preact';
import { Mark, Query, useQuery, useStudio, Note, Title, Row, call, mcpState } from './shared';

const scopeName = (r) =>
  ({ user: '用户级', local: '主目录本地', project: '项目共享' })[r.scope] || '其他范围';
function remainingMessage(r) {
  if (r.status !== 'registered') return '还有同名配置，请在客户端核对权限。';
  const mode = r.read_only ? '只读' : '完整';
  const account = r.profile ? '账户 ' + r.profile : '跟随 CLI 账户';
  return '仍有' + scopeName(r) + '注册，' + mode + '权限，' + account + '。';
}

export function MCP() {
  const { clients, scan, open } = useStudio();
  const service = scan.data?.mcp;
  return (
    <>
      <Title title="ModelSell MCP" hint="让 Agent 使用内置 CLI 的工具，保留原有主模型。">
        <span class={'badge ' + (!service?.local_handshake ? 'warn' : '')}>
          {service?.local_handshake ? (
            <>
              <Check /> 本机自检通过
            </>
          ) : scan.loading ? (
            '正在自检'
          ) : (
            '自检未通过'
          )}
        </span>
      </Title>
      <div class="columns permissions">
        <div class="card stack">
          <h2 class="row">
            <ShieldCheck />
            只读模式 <span class="badge">{service?.tool_count ?? 9} 项工具</span>
          </h2>
          <p>查公开指南、模型参数与 Key 额度，按任务推荐模型并估价。模型调用与决策仅支持预览。</p>
        </div>
        <div class="card stack">
          <h2 class="row">
            <Blocks />
            完整模式 <span class="badge warn">{service?.full_tool_count ?? 13} 项工具</span>
          </h2>
          <p>增加日志、任务和原生 API 工具。可读写文件、执行模型和决策请求，可能产生费用。</p>
        </div>
      </div>
      <div class="card stack grow">
        <div class="row">
          <h2 class="grow">安装状态</h2>
          <button class="link" onClick={() => open('guides')}>
            其他工具接入指南
          </button>
        </div>
        <Query query={scan}>
          {() => (
            <div class="scroll grow">
              {clients
                .filter((c) => c.install_supported)
                .map((c) => {
                  const r = c.registration;
                  return (
                    <Row
                      key={c.target}
                      icon={<Mark slug={c.slug} />}
                      title={c.name}
                      sub={
                        r.status === 'registered'
                          ? scopeName(r) + ' · ' + (r.profile || '跟随 CLI 账户')
                          : c.executable
                            ? '已检测到客户端'
                            : '可提前配置'
                      }
                    >
                      <span
                        class={
                          'badge ' +
                          (r.status === 'registered' ? '' : r.status === 'missing' ? 'neutral' : 'warn')
                        }
                      >
                        {mcpState(r)}
                      </span>
                      {r.status === 'missing' ? (
                        <button
                          class="primary"
                          disabled={!service?.local_handshake}
                          onClick={() => open('registration', { client: c })}
                        >
                          <Plus /> 安装
                        </button>
                      ) : r.removable ? (
                        <button class="danger" onClick={() => open('registration', { client: c })}>
                          <Trash2 /> 删除
                        </button>
                      ) : (
                        <small>请在客户端检查</small>
                      )}
                    </Row>
                  );
                })}
            </div>
          )}
        </Query>
        <small>安装状态来自本机配置文件。更改后请重启对应 Agent，确认客户端已加载工具。</small>
      </div>
    </>
  );
}

export function Registration({ client: c }) {
  const { profile, configured, run, record, nav, back } = useStudio();
  const [full, setFull] = useState(false);
  const r = c.registration;
  const remove = r.status === 'registered';
  const params = remove
    ? { slug: c.slug, remove: true, registrationId: r.registration_id }
    : { slug: c.slug, profile, full };
  const query = useQuery('mcp', params);
  const plan = query.data;
  const safe =
    plan?.dry_run &&
    !plan.changed &&
    plan.would_change &&
    !plan.conflict &&
    !plan.writes_credentials &&
    plan.file &&
    (remove
      ? plan.registration_id === r.registration_id &&
        plan.file === r.file &&
        plan.scope === r.scope &&
        plan.removable
      : plan.slug === c.slug &&
        plan.profile === profile &&
        plan.scope === 'user' &&
        plan.status === 'missing');
  const apply = () =>
    run('正在更新 MCP 配置…', async () => {
      const result = await call('mcp', { ...params, confirm: true });
      if (!result.changed || result.file !== plan.file) throw new Error('配置已变化，请重新检测。');
      nav(3);
      const summary = remove ? '已删除' + scopeName(r) + '注册。' : '已安装。';
      record(
        result,
        c.name +
          ' 的 ModelSell MCP ' +
          summary +
          (result.remaining ? remainingMessage(result.remaining) : '请重启客户端。')
      );
    });
  return (
    <>
      <Title
        back
        title={(remove ? '删除' : '安装') + ' ModelSell MCP'}
        hint="仅更改所选客户端的 ModelSell MCP 注册。"
      />
      <div class="columns grow">
        <div class="card stack">
          <Row
            icon={<Mark slug={c.slug} size={54} />}
            title={c.name}
            sub={remove ? scopeName(r) + '注册 · ' + mcpState(r) : '用户级注册 · 内置 CLI'}
          />
          <div class="stack scroll">
            <h3>绑定账户 · {remove ? r.profile || '跟随 CLI 账户' : profile}</h3>
            {!remove && (
              <>
                <div class="segments">
                  <button aria-pressed={!full} onClick={() => setFull(false)}>
                    只读（推荐）
                  </button>
                  <button aria-pressed={full} onClick={() => setFull(true)}>
                    完整
                  </button>
                </div>
                {full ? (
                  <Note warning>
                    允许读写文件、提交模型请求和访问原生 API。操作可能产生费用，请仅授予可信 Agent。
                  </Note>
                ) : (
                  <p>允许查询和预览，不会提交模型请求。</p>
                )}
                {!configured && <Note>当前未登录。安装后请登录绑定的账户。</Note>}
              </>
            )}
            {remove && <p>只删除所选范围的注册。主模型、其他 MCP 服务和登录信息都会保留。</p>}
          </div>
        </div>
        <div class="card stack">
          <h2>变更预览</h2>
          <div class="scroll grow stack">
            <Query query={query}>
              {(data) =>
                safe ? (
                  <>
                    <code>{data.file}</code>
                    {remove && data.remaining && (
                      <Note warning>删除后{remainingMessage(data.remaining)}</Note>
                    )}
                    {!remove && (
                      <>
                        <small>启动命令</small>
                        <code>{data.registration.command}</code>
                      </>
                    )}
                    <Note>配置不包含 API Key。保存后可用变更 ID 撤销。</Note>
                  </>
                ) : (
                  <Note warning>存在同名服务或配置已变化，请返回并刷新。</Note>
                )
              }
            </Query>
          </div>
          <div class="row end">
            <button onClick={back}>取消</button>
            <button disabled={!safe} class={remove ? 'danger' : 'primary'} onClick={apply}>
              {remove ? '确认删除' : '确认安装'}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

export function Undo({ id }) {
  const { back, run, refresh, notify, nav, route } = useStudio();
  const [value, set] = useState(id || localStorage.getItem('lastChange') || '');
  const [plan, preview] = useState();
  const inspect = () =>
    run('正在检查本地变更…', async () => {
      const data = await call('undo', { id: value });
      if (!data.dry_run || data.changed || data.change_id !== value) throw new Error('请重新核对变更 ID。');
      preview(data);
    });
  const apply = () =>
    run('正在恢复原配置…', async () => {
      const data = await call('undo', { id: plan.change_id, confirm: true });
      if (!data.changed) throw new Error('未恢复任何文件。');
      if (localStorage.getItem('lastChange') === value) localStorage.removeItem('lastChange');
      nav(route.tab);
      refresh();
      notify('配置已恢复，请重启对应的 Agent。');
    });
  return (
    <>
      <Title back title="撤销配置" hint="可恢复 Agent 配置、MCP 注册或一次节点切换。" />
      <div class="card stack grow">
        <label>
          变更 ID
          <input
            value={value}
            placeholder="请输入变更 ID"
            onInput={(e) => {
              set(e.currentTarget.value.trim().toLowerCase());
              preview(null);
            }}
          />
        </label>
        <div class="stack scroll grow">
          {plan ? (
            <>
              <h3>将恢复以下文件</h3>
              {plan.files.map((path) => (
                <code>{path}</code>
              ))}
            </>
          ) : (
            <p>默认填入最近一次变更。撤销前将检查当前文件与本地备份，不会卸载软件。</p>
          )}
        </div>
        <div class="row end">
          <button onClick={back}>取消</button>
          <button class="primary" disabled={!value} onClick={plan ? apply : inspect}>
            <Undo2 />
            {plan ? '确认撤销' : '预览撤销'}
          </button>
        </div>
      </div>
    </>
  );
}
