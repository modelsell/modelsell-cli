import { useEffect, useRef, useState } from 'preact/hooks';
import { ArrowUpRight, Check, CircleUserRound, Plus, Radio, Trash2, UserRound } from 'lucide-preact';
import { call, useStudio, Mark, Title, Row, Note, Wait, CopyButton, routeName, message } from './shared';

export function Accounts() {
  const { accounts, profile, active, open, run, refresh, nav, notify, select, nodes } = useStudio();
  const list = accounts.filter((x) => x.configured);
  const [id, pick] = useState(profile);
  const [remove, setRemove] = useState(false);
  const current = list.find((x) => x.profile === id) || list[0];
  const name = current?.profile;
  const activeNamed = name !== 'default' && name === active;
  const restore = activeNamed && !list.some((x) => x.profile === 'default');
  function add() {
    let i = 2;
    while (list.some((x) => x.profile === 'account-' + i)) i++;
    open('login', { initial: list.some((x) => x.profile === 'default') ? 'account-' + i : 'default' });
  }
  const choose = () => {
    select(name);
    nav(0);
    refresh();
  };
  const setDefault = () =>
    run('正在更新 CLI 默认账户…', async () => {
      await call('useProfile', { profile: restore ? 'default' : name });
      refresh();
      notify('CLI 默认账户已更新。');
    });
  const clear = () =>
    run('正在移除本机登录…', async () => {
      await call('removeProfile', { profile: name });
      if (profile === name) select(active);
      nav(0);
      refresh();
      notify('本机登录已移除。');
    });
  return (
    <>
      <Title back title="本机账户" hint="应用与终端可以使用不同的默认账户。">
        <button class="primary" onClick={add}>
          <Plus /> 添加账户
        </button>
      </Title>
      {current ? (
        <div class="columns grow">
          <div class="card list scroll">
            {list.map((a) => (
              <button
                class={'choice ' + (name === a.profile ? 'selected' : '')}
                onClick={() => {
                  pick(a.profile);
                  setRemove(false);
                }}
              >
                <CircleUserRound />
                <span class="grow">{a.profile}</span>
                {a.profile === active && <small>CLI 默认</small>}
                {a.profile === profile && <span class="badge">使用中</span>}
              </button>
            ))}
          </div>
          <div class="card stack">
            <Row title={name} sub={routeName(nodes, current.base_url)} icon={<UserRound size={28} />} />
            <div class="scroll grow stack">
              <code>{current.base_url}</code>
              {remove ? (
                <>
                  <h2>移除这个账户的本机登录？</h2>
                  <Note warning>官网密钥和任务历史会保留。使用此登录的凭据助手和 MCP 将无法认证。</Note>
                  <div class="row">
                    <button onClick={() => setRemove(false)}>取消</button>
                    <button class="danger" onClick={clear}>
                      确认移除
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <button onClick={setDefault} disabled={name === active && !restore}>
                    {restore
                      ? '将 CLI 默认账户恢复为 default'
                      : active === name
                        ? '已设为 CLI 默认账户'
                        : '设为 CLI 默认账户'}
                  </button>
                  <button
                    onClick={() =>
                      open('login', {
                        initial: name,
                        replace: true,
                        initialBase: current.base_url,
                        manual: !nodes.some((n) => n.url === current.base_url),
                      })
                    }
                  >
                    更新登录
                  </button>
                  <button class="danger" disabled={activeNamed} onClick={() => setRemove(true)}>
                    <Trash2 /> 移除本机登录
                  </button>
                  {activeNamed && <small>请先更改 CLI 默认账户，再移除此登录。</small>}
                </>
              )}
            </div>
            {!remove && (
              <button class="primary" disabled={name === profile} onClick={choose}>
                {name === profile ? '应用正在使用' : '使用此账户'}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div class="card center empty grow">
          <Mark size={82} />
          <h2>连接第一个账户</h2>
          <button class="primary" onClick={() => open('login', { auto: true })}>
            前往官网登录
          </button>
          <button onClick={() => open('login', { manual: true })}>使用 API Key</button>
        </div>
      )}
    </>
  );
}

export function Login({ auto = false, manual = false, initial, replace = false, initialBase }) {
  const app = useStudio();
  const [name, setName] = useState(initial || app.profile);
  const [base, setBase] = useState(initialBase || app.preferred.url);
  const [custom, setCustom] = useState(!app.nodes.some((n) => n.url === base));
  const [usingKey, mode] = useState(manual);
  const [state, step] = useState('ready');
  const [attempt] = useState(() => crypto.getRandomValues(new Uint32Array(4)).join('-'));
  const mounted = useRef(true);
  const pending = useRef();
  const [error, problem] = useState('');
  const input = useRef();
  const profile = name.trim().toLowerCase();
  const waiting = state === 'waiting',
    retry = state === 'retry',
    saving = state === 'saving';
  const finish = (result) => {
    if (!result?.authenticated || result.profile !== profile) throw new Error('未能确认登录状态，请刷新。');
    app.select(profile);
    if (app.route.parent?.view === 'configure') app.back();
    else app.nav(0);
    app.refresh();
    app.notify('已连接 ' + profile);
  };
  const start = async (reuse = false) => {
    problem('');
    step(reuse ? 'saving' : 'waiting');
    app.setWaiting(true);
    try {
      pending.current = call(reuse ? 'retryLogin' : 'websiteLogin', { profile, base, replace, attempt });
      const result = await pending.current;
      if (!mounted.current) return;
      if (result.cancelled) {
        step('ready');
        return;
      }
      if (result.retry) {
        step('retry');
        return;
      }
      finish(result);
    } catch (err) {
      step('ready');
      problem(message(err));
    } finally {
      pending.current = null;
      if (mounted.current) app.setWaiting(false);
    }
  };
  useEffect(() => {
    const off = window.runtime.EventsOn('savingLogin', () => step('saving'));
    if (auto) start();
    return () => {
      mounted.current = false;
      off?.();
      call('cancelLogin', { attempt }).catch(() => {});
    };
  }, []);
  const cancel = async () => {
    try {
      await call('cancelLogin', { attempt });
      await pending.current?.catch(() => {});
      if (!mounted.current) return;
      app.setWaiting(false);
      app.back();
    } catch (err) {
      problem(message(err));
    }
  };
  const save = () => {
    const key = input.current.value.trim();
    input.current.value = '';
    if (!key) {
      problem('请填写 API Key。');
      return;
    }
    app.run('正在验证并保存登录…', async () => finish(await call('login', { profile, base, replace, key })));
  };
  return (
    <>
      <Title
        title={replace ? '更新登录' : usingKey ? '连接 API Key' : '官网登录'}
        hint="密钥由内置 CLI 验证后保存到本机。"
      />
      <div class="columns grow">
        <div class="card empty center login-art">
          <Mark size={112} />
          <h2>连接 ModelSell</h2>
          <p>{usingKey ? '使用已有的密钥登录。' : '在默认浏览器完成登录与二次验证。'}</p>
          <button class="link" onClick={() => app.external({ page: 'keys' })}>
            管理官网密钥 <ArrowUpRight />
          </button>
        </div>
        <div class="card stack">
          <div class="stack scroll grow">
            {waiting || saving || retry ? (
              <>
                <h2>{retry ? '密钥尚未保存' : saving ? '正在保存登录' : '请在浏览器确认授权'}</h2>
                <div class="well">
                  <strong>{profile}</strong>
                  <p>{base}</p>
                </div>
                {retry ? (
                  <Note warning>
                    已获取专用密钥。请重试保存，无需再次授权。离开页面后未保存的密钥将被丢弃。
                  </Note>
                ) : (
                  <>
                    <Wait>{saving ? '正在验证密钥…' : '等待官网返回…'}</Wait>
                    <p>确认浏览器地址为 modelsell.com，授权后允许浏览器打开 ModelSell。</p>
                  </>
                )}
              </>
            ) : (
              <>
                <label>
                  本机账户名称
                  <input
                    disabled={replace}
                    value={name}
                    onInput={(e) => setName(e.currentTarget.value)}
                    placeholder="例如 work"
                  />
                </label>
                <label>
                  接口地址
                  <select
                    disabled={replace}
                    value={custom ? 'custom' : base}
                    onChange={(e) => {
                      const val = e.currentTarget.value;
                      setCustom(val === 'custom');
                      setBase(val === 'custom' ? '' : val);
                      if (input.current) input.current.value = '';
                    }}
                  >
                    {app.nodes.map((n) => (
                      <option value={n.url}>
                        {n.route} · {n.url}
                      </option>
                    ))}
                    {usingKey && <option value="custom">自定义 HTTPS 地址</option>}
                  </select>
                </label>
                {custom && (
                  <input
                    placeholder="https://"
                    value={base}
                    disabled={replace}
                    onInput={(e) => {
                      setBase(e.currentTarget.value);
                      input.current.value = '';
                    }}
                  />
                )}
                {usingKey && (
                  <>
                    <label>
                      API Key
                      <input
                        ref={input}
                        type="password"
                        autoComplete="off"
                        placeholder="粘贴密钥"
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') save();
                        }}
                      />
                    </label>
                    <small>请确认接口地址，密钥会发送至该地址进行验证。</small>
                  </>
                )}
                {replace && (
                  <Note>更换节点请使用「节点」页，以便同步 Agent。更新密钥后请检查仍引用旧密钥的配置。</Note>
                )}
              </>
            )}
            {!usingKey && <small>官网共用桌面授权入口，授权页及专用密钥可能显示为 ModelSell Mac。</small>}
            <Note warning>{error}</Note>
          </div>
          <div class="row">
            <button onClick={cancel} disabled={saving}>
              取消
            </button>
            {state === 'ready' && !custom && (
              <button
                class="link"
                onClick={() => {
                  problem('');
                  if (usingKey) {
                    mode(false);
                    start();
                  } else mode(true);
                }}
              >
                {usingKey ? '前往官网登录' : '使用 API Key'}
              </button>
            )}
            <span class="grow" />
            {state === 'ready' && (
              <button
                class="primary"
                disabled={!name.trim() || !base}
                onClick={usingKey ? save : () => start()}
              >
                {usingKey ? '验证并连接' : '前往官网登录'}
              </button>
            )}
            {retry && (
              <button class="primary" onClick={() => start(true)}>
                重试保存
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

export function Network() {
  const { nodes, profile, base, configured, setPreferred, run, record, notify } = useStudio();
  const [results, setResults] = useState([]);
  const [testing, test] = useState(false);
  const [choice, pick] = useState(null);
  const external = configured && !nodes.some((n) => n.url === base);
  const best = results
    .filter((n) => n.reachable && n.succeeded === n.attempts)
    .sort((a, b) => a.latency_ms - b.latency_ms)[0];
  const measure = async () => {
    test(true);
    try {
      setResults((await call('testNodes')).nodes);
    } catch (err) {
      notify(message(err), true);
    } finally {
      test(false);
    }
  };
  const apply = () =>
    run('正在验证新地址并同步 Agent…', async () => {
      const result = await call('switchNode', { profile, base: choice.url, from: base });
      pick(null);
      record(result, '已切换到' + choice.route + '，同步 ' + result.updated_agents.length + ' 个 Agent。');
    });
  return (
    <>
      <Title title="节点" hint="每条线路匿名测试 3 次，显示成功请求的延迟中位数。测速不会自动换线。">
        <button class="primary" disabled={testing || choice} onClick={measure}>
          <Radio class={testing ? 'spin' : ''} />
          {testing ? '正在测速…' : '本机测速'}
        </button>
      </Title>
      <div class="card stack grow">
        {external ? (
          <Note warning>当前账户使用自定义接口，无法将该密钥切换到官方节点。</Note>
        ) : (
          <div class="row">
            <h2 class="grow">{configured ? '当前账户 · ' + profile : '新账户首选线路'}</h2>
            <small>{best ? '最快线路 · ' + best.route : '选择前可先测试本机连接'}</small>
          </div>
        )}
        <div class="scroll grow space-list">
          {nodes.map((n) => {
            const selected = n.url === base,
              r = results.find((v) => v.url === n.url);
            return (
              <div class="row network" key={n.url}>
                <div class={'symbol ' + (selected ? 'active' : '')}>
                  <Radio />
                </div>
                <div class="grow">
                  <strong>
                    {n.route} {n.is_default && <small>默认</small>}
                  </strong>
                  <small>{n.description}</small>
                </div>
                <div class="url row">
                  <code>{n.url}</code>
                  <CopyButton text={n.url} />
                </div>
                <div class="latency">
                  {testing ? (
                    '测量中'
                  ) : !r ? (
                    '未测速'
                  ) : (
                    <>
                      <b class={r.succeeded !== r.attempts ? 'warning' : r === best ? 'good' : ''}>
                        {r.reachable ? r.latency_ms + ' ms' : r.error}
                      </b>
                      <small>
                        {r.succeeded}/{r.attempts} 成功
                      </small>
                    </>
                  )}
                </div>
                <div class="action">
                  {selected ? (
                    <span class="badge">
                      <Check />
                      使用中
                    </span>
                  ) : (
                    <button
                      disabled={external || testing || choice}
                      onClick={() => {
                        if (configured) pick(n);
                        else {
                          setPreferred(n.url);
                          notify('新账户将优先使用' + n.route);
                        }
                      }}
                    >
                      {configured ? '切换地址' : '使用此地址'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {choice ? (
          <div class="row well">
            <div class="grow">
              <strong>切换到{choice.route}？</strong>
              <p>使用本机密钥验证 {choice.url} 并同步绑定的 Agent。</p>
            </div>
            <button onClick={() => pick(null)}>取消</button>
            <button class="primary" onClick={apply}>
              验证并切换
            </button>
          </div>
        ) : (
          <small>仅测试接口连通性。切换节点会保留所选模型，已打开的 Agent 可能需要重启。</small>
        )}
      </div>
    </>
  );
}
