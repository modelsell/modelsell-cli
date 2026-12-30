import { useState } from 'preact/hooks';
import {
  ArrowUpRight,
  ArrowRight,
  Plus,
  Radio,
  Blocks,
  MonitorCheck,
  Bot,
  ShieldCheck,
  ChartNoAxesColumn,
  ChevronRight,
  Coins,
  Clock4,
} from 'lucide-preact';
import {
  Mark,
  Query,
  Connect,
  Row,
  Title,
  useQuery,
  useStudio,
  short,
  format,
  date,
  routeName,
  SearchBox,
} from './shared';

function Metrics({ quota, usage }) {
  const totals = usage.data?.totals;
  const numbers = totals?.entries ? totals : null;
  const available = quota.loading ? '…' : quota.data?.unlimited ? '不限额' : format(quota.data?.remaining);
  return (
    <section class="metrics">
      {[
        [
          'Key 剩余额度',
          available,
          quota.error
            ? '额度查询失败'
            : quota.data?.expires_at > 0
              ? '到期 ' + date(quota.data.expires_at)
              : '当前 API Key',
        ],
        [
          '近期净消耗',
          usage.loading ? '…' : format(numbers?.net_quota),
          usage.error
            ? '用量查询失败'
            : !numbers
              ? '暂无消费记录'
              : format(numbers.charges) + ' 笔消费 · ' + format(numbers.refunds) + ' 笔退款',
        ],
        ['输入 Token', short(numbers?.input_tokens), '缓存读取  ' + short(numbers?.cache_read_tokens)],
        ['输出 Token', short(numbers?.completion_tokens), '错误记录  ' + format(numbers?.errors)],
      ].map(([title, value, desc]) => (
        <div class="metric" key={title}>
          <span>{title}</span>
          <b title={String(value)}>{value}</b>
          <small>{desc}</small>
        </div>
      ))}
    </section>
  );
}

function Shares({ data }) {
  const { nav } = useStudio();
  const colors = ['#ecaa24', '#579bef', '#41b797', '#a891e9'];
  const total = data.totals.consumed_quota;
  const list = data.by_model
    .filter((row) => row.consumed_quota > 0)
    .sort((a, b) => b.consumed_quota - a.consumed_quota);
  if (!(total > 0) || list.reduce((sum, v) => sum + v.consumed_quota, 0) !== total)
    return (
      <div class="center empty">
        <ChartNoAxesColumn size={34} />
        暂无可统计的模型消费
      </div>
    );
  const rows =
    list.length <= 4
      ? list
      : [
          ...list.slice(0, 3),
          {
            label: '其他 ' + (list.length - 3) + ' 个',
            consumed_quota: list.slice(3).reduce((sum, v) => sum + v.consumed_quota, 0),
          },
        ];
  let offset = 0;
  return (
    <div class="shares row">
      <div class="ring">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          {rows.map((v, i) => {
            const percent = (v.consumed_quota * 100) / total;
            const circle = (
              <circle
                cx="50"
                cy="50"
                r="41"
                pathLength="100"
                fill="none"
                stroke={colors[i]}
                stroke-width="11"
                stroke-dasharray={Math.max(0.12, percent - (rows.length === 1 ? 0 : 1)) + ' 100'}
                stroke-dashoffset={-offset}
              />
            );
            offset += percent;
            return circle;
          })}
        </svg>
        <div>
          <b>{list.length}</b>
          <small>个模型</small>
        </div>
      </div>
      <div class="legend grow">
        {rows.map((v, i) => {
          const n = (v.consumed_quota * 100) / total;
          return (
            <button
              onClick={() => nav(1, { model: v.model, detail: true })}
              title={'查看日志 · 消费 ' + format(v.consumed_quota)}
            >
              <i style={{ background: colors[i] }} />
              <span class="grow">{v.model || v.label || '未标注模型'}</span>
              <b>{n < 1 ? '<1' : n > 99 && n < 100 ? '>99' : Math.round(n)}%</b>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Welcome() {
  return (
    <div class="card welcome stack">
      <div class="art-clip" aria-hidden="true">
        <div class="constellation">
          <div class="orbit" />
          <div class="orbit" />
          <div class="orbit" />
          <Mark size={112} />
          <Mark slug="codex-cli" />
          <Mark slug="claude-code" />
          <Mark slug="gemini-cli" />
        </div>
      </div>
      <span class="eyebrow row">
        <ShieldCheck /> 官网安全授权
      </span>
      <h2>连接 ModelSell</h2>
      <p>
        用一个账户管理常用 Agent。
        <br />
        在浏览器中确认授权，自动获取本机专用密钥。
      </p>
      <Connect manual />
    </div>
  );
}

export function Home() {
  const { nav, open, profile, configured, clients, base, nodes, scan } = useStudio();
  const quota = useQuery(configured ? 'quota' : null, { profile });
  const usage = useQuery(configured ? 'usage' : null, { profile });
  const installed = clients.filter((c) => c.executable || c.config_files.length);
  const registered = clients.filter((c) => c.install_supported && c.registration.status === 'registered');
  return (
    <>
      <Title
        title={configured ? '用量概览' : '欢迎使用 ModelSell'}
        hint={configured ? '按当前 API Key 最近的记录统计' : '从连接账户或添加第一个 Agent 开始。'}
      >
        {configured && (
          <button onClick={() => nav(1)}>
            用量明细 <ArrowRight />
          </button>
        )}
      </Title>
      {configured && <Metrics quota={quota} usage={usage} />}
      <div class="columns home-grid grow">
        {configured ? (
          <div class="card stack">
            <div class="row">
              <h2 class="grow">模型消费占比</h2>
              <span class="dim">按消费额度</span>
            </div>
            <Query query={usage}>{(data) => <Shares data={data} />}</Query>
            <small class="foot">
              {usage.data?.window.possibly_truncated
                ? '仅展示最近 1,000 条记录，统计可能不完整。'
                : '消费不含退款，额度与账户余额分开计算。'}
            </small>
          </div>
        ) : (
          <Welcome />
        )}
        <div class="card stack">
          <div class="row">
            <h2 class="grow">我的 Agent</h2>
            {installed.length > 2 && (
              <button class="link" onClick={() => nav(2)}>
                全部 {installed.length}
                <ChevronRight />
              </button>
            )}
            <button class="link" onClick={() => nav(2, { all: true })}>
              <Plus />
              添加 Agent
            </button>
          </div>
          <Query query={scan}>
            {() =>
              installed.length ? (
                <div class="list grow scroll">
                  {installed.slice(0, 2).map((c) => (
                    <Row
                      title={c.name}
                      icon={<Mark slug={c.slug} />}
                      sub={c.provider?.model || (c.executable ? '已安装' : '检测到配置')}
                      onClick={() =>
                        open(c.target === 'kimi' && !c.config_files.length ? 'installer' : 'configure', {
                          client: c,
                        })
                      }
                    />
                  ))}
                </div>
              ) : (
                <div class="center empty">
                  <Bot size={40} />
                  <strong>还未检测到 Agent</strong>
                  <p>选择工具，安装并配置模型。</p>
                  <button onClick={() => nav(2, { all: true })}>
                    浏览可用工具 <ArrowUpRight />
                  </button>
                </div>
              )
            }
          </Query>
        </div>
      </div>
      <div class="card strip">
        <Row title={routeName(nodes, base)} sub={base} icon={<Radio />} onClick={() => nav(4)} />
        <Row
          title="ModelSell MCP"
          sub={scan.data ? '已安装到 ' + registered.length + ' 个 Agent' : '等待本机检测'}
          icon={<Blocks />}
          onClick={() => nav(3)}
        />
        <Row
          title={scan.data ? '内置 CLI ' + scan.data.version : '内置 CLI'}
          icon={<MonitorCheck />}
          sub={
            scan.error
              ? '检测失败'
              : scan.loading
                ? '正在检测'
                : scan.data?.mcp.local_handshake
                  ? 'MCP 本机自检通过'
                  : '请检查 MCP 服务'
          }
          onClick={() => open('guides')}
        />
      </div>
    </>
  );
}

export function Usage({ model, detail = false }) {
  const { profile, configured } = useStudio();
  const [mode, setMode] = useState(detail ? 'logs' : 'summary');
  const [filter, setFilter] = useState(model || '');
  const [search, setSearch] = useState('');
  const usage = useQuery(configured ? 'usage' : null, { profile });
  const quota = useQuery(configured ? 'quota' : null, { profile });
  const logs = useQuery(configured && mode === 'logs' ? 'logs' : null, { profile, model: filter });
  const query = mode === 'logs' ? logs : usage;
  const list = (query.data?.logs || query.data?.by_model || []).filter((row) =>
    [row.model, row.request_id].join(' ').toLowerCase().includes(search.trim().toLowerCase())
  );
  if (!configured)
    return (
      <>
        <Title title="用量" />
        <div class="card center empty grow">
          <Coins size={44} />
          <h2>登录后查看用量和日志</h2>
          <Connect manual />
        </div>
      </>
    );
  return (
    <>
      <Title title="用量" hint={'当前密钥 · ' + profile + '  /  额度按服务端单位显示'}>
        <div class="segments">
          {[
            ['summary', '模型汇总'],
            ['logs', '请求日志'],
          ].map(([key, name]) => (
            <button
              aria-pressed={mode === key}
              onClick={() => {
                setFilter('');
                setSearch('');
                setMode(key);
              }}
            >
              {name}
            </button>
          ))}
        </div>
      </Title>
      <Metrics quota={quota} usage={usage} />
      <div class="card stack grow">
        <div class="row">
          <Clock4 />
          <h2 class="grow">{filter || (mode === 'logs' ? '最近请求' : '按模型统计')}</h2>
          {filter && <button onClick={() => setFilter('')}>全部模型</button>}
          <SearchBox
            text={search}
            set={setSearch}
            placeholder={mode === 'logs' ? '搜索模型或请求 ID' : '搜索模型'}
          />
        </div>
        <Query query={query}>
          {(data) => (
            <>
              <div class="table scroll grow">
                <table>
                  <thead>
                    <tr>
                      {(mode === 'logs'
                        ? ['时间', '模型', '类型', '输入 / 输出', '额度', '用时', '请求 ID']
                        : ['模型', '消费笔数', '退款 / 错误', '输入 / 输出', '净消耗', '']
                      ).map((h) => (
                        <th>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((row) =>
                      mode === 'logs' ? (
                        <tr>
                          <td>{date(row.created_at)}</td>
                          <td title={row.model}>{row.model || '—'}</td>
                          <td>{{ consume: '消费', refund: '退款', error: '错误' }[row.type] || '其他'}</td>
                          <td>
                            {format(row.input_tokens)} / {format(row.completion_tokens)}
                          </td>
                          <td>{format(row.quota)}</td>
                          <td>{row.elapsed_seconds == null ? '—' : row.elapsed_seconds + 's'}</td>
                          <td title={row.request_id}>{row.request_id || '—'}</td>
                        </tr>
                      ) : (
                        <tr>
                          <td title={row.model}>{row.model || '未标注模型'}</td>
                          <td>{format(row.charges)}</td>
                          <td>
                            {format(row.refunds)} / {format(row.errors)}
                          </td>
                          <td>
                            {format(row.input_tokens)} / {format(row.completion_tokens)}
                          </td>
                          <td>{format(row.net_quota)}</td>
                          <td>
                            {row.model && (
                              <button
                                class="link"
                                onClick={() => {
                                  setMode('logs');
                                  setFilter(row.model);
                                  setSearch('');
                                }}
                              >
                                查看日志
                              </button>
                            )}
                          </td>
                        </tr>
                      )
                    )}
                  </tbody>
                </table>
                {!list.length && <div class="empty">暂无匹配记录</div>}
              </div>
              <small>
                {format(list.length)} 条 ·{' '}
                {data.window.count
                  ? '时间范围 ' + date(data.window.oldest) + ' 至 ' + date(data.window.newest)
                  : '暂无近期记录'}
                {data.window.possibly_truncated ? ' · 最多返回 1,000 条，统计可能不完整。' : ''}
              </small>
            </>
          )}
        </Query>
      </div>
    </>
  );
}
