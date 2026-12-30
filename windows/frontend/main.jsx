import { render } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import {
  ChartNoAxesCombined,
  House,
  Bot,
  Blocks,
  Radio,
  RefreshCw,
  Undo2,
  X,
  CheckCircle2,
  CircleAlert,
  UserRound,
  ChevronDown,
} from 'lucide-preact';
import { State, Mark, Wait, Note, useQuery, call, message } from './shared';
import { Home, Usage } from './dashboard';
import { Agents, Guides, Configure, Installer } from './agents';
import { Accounts, Login, Network } from './accounts';
import { MCP, Registration, Undo } from './mcp';
import './style.css';

const tabs = [
  ['首页', House],
  ['用量', ChartNoAxesCombined],
  ['Agent', Bot],
  ['MCP', Blocks],
  ['节点', Radio],
];
const pages = [Home, Usage, Agents, MCP, Network];
const views = {
  accounts: Accounts,
  login: Login,
  guides: Guides,
  configure: Configure,
  installer: Installer,
  registration: Registration,
  undo: Undo,
};
const home = { tab: 0, data: {} };
function Studio() {
  const [route, setRoute] = useState(home);
  const [revision, tick] = useState(0);
  const [chosen, choose] = useState(localStorage.getItem('profile'));
  const [preference, prefer] = useState(localStorage.getItem('preferredNode'));
  const [notice, show] = useState();
  const [busy, setBusy] = useState('');
  const [waiting, setWaiting] = useState(false);
  const locked = useRef(false);
  const profiles = useQuery('profiles', {}, revision);
  const nodesQuery = useQuery('nodes');
  const options = useQuery('installOptions', {}, revision);
  const accounts = profiles.data?.profiles || [];
  const active = profiles.data?.active || 'default';
  const account =
    accounts.find((x) => x.profile === chosen && x.configured) ||
    accounts.find((x) => x.profile === active) ||
    accounts[0];
  const profile = account?.profile || 'default';
  const configured = !!account?.configured;
  const scan = useQuery(account ? 'scan' : null, { profile }, revision);
  const nodes = nodesQuery.data?.nodes || [];
  const preferred = nodes.find((x) => x.url === preference) || nodes.find((x) => x.is_default) || nodes[0];
  const base = configured ? account.base_url : preferred?.url;
  const clients = (options.data || [])
    .map((option) => {
      const info = scan.data?.clients.find((c) => c.target === option.target);
      return info && { ...info, option };
    })
    .filter(Boolean);
  const nav = (tab, data = {}) => {
    setRoute({ tab, data });
    show(null);
  };
  const open = (view, data = {}) => {
    setRoute({ tab: route.tab, view, data, parent: route });
    show(null);
  };
  const back = () => {
    setRoute(route.parent || home);
    show(null);
  };
  const refresh = () => tick((n) => n + 1);
  const notify = (text, error = false, id) => show({ text, error, id });
  const select = (name) => {
    localStorage.setItem('profile', name);
    choose(name);
  };
  const setPreferred = (url) => {
    localStorage.setItem('preferredNode', url);
    prefer(url);
  };
  const record = (result, text) => {
    if (result.change_id) localStorage.setItem('lastChange', result.change_id);
    refresh();
    notify(text, false, result.change_id);
  };
  const run = async (label, fn) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(label);
    show(null);
    try {
      await fn();
    } catch (err) {
      notify(message(err), true);
    } finally {
      locked.current = false;
      setBusy('');
    }
  };
  const external = (params) => call('open', params).catch((e) => notify(message(e), true));
  const disabled = !!busy || waiting;
  useEffect(() => {
    const handler = (e) => {
      if (
        e.key === 'F5' ||
        (e.ctrlKey && ['r', 'n', '1', '2', '3', '4', '5', ','].includes(e.key.toLowerCase()))
      )
        e.preventDefault();
      if (disabled) return;
      if (e.key === 'Escape' && route.parent) {
        back();
        return;
      }
      if (!e.ctrlKey && e.key !== 'F5') return;
      if (e.key >= '1' && e.key <= '5') nav(Number(e.key) - 1);
      else if (e.key === ',') open('accounts');
      else if (e.key.toLowerCase() === 'n') nav(2, { all: true });
      else if (e.key.toLowerCase() === 'r' || e.key === 'F5') {
        nav(route.tab);
        refresh();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });
  useEffect(() => {
    const off = window.runtime.EventsOn('writeInProgress', () =>
      notify('正在保存更改，请完成后再关闭窗口。')
    );
    return () => off?.();
  }, []);
  useEffect(() => {
    if (!notice || notice.error) return;
    const id = setTimeout(() => show(null), 7000);
    return () => clearTimeout(id);
  }, [notice]);
  const Page = views[route.view] || pages[route.tab];
  const error = profiles.error || nodesQuery.error || options.error;
  const ctx = {
    profile,
    account,
    accounts,
    configured,
    active,
    nodes,
    preferred,
    base,
    scan,
    clients,
    revision,
    nav,
    open,
    back,
    route,
    refresh,
    select,
    setPreferred,
    notify,
    run,
    record,
    external,
    setWaiting,
    busy,
    waiting,
  };
  return (
    <State.Provider value={ctx}>
      <header>
        <button class="logo" disabled={disabled} onClick={() => nav(0)}>
          <Mark size={42} />
          ModelSell
        </button>
        <nav>
          {tabs.map(([title, Icon], i) => (
            <button
              key={i}
              aria-current={route.tab === i ? 'page' : undefined}
              title={title + '  Ctrl+' + (i + 1)}
              disabled={disabled}
              onClick={() => nav(i)}
            >
              <Icon />
              {title}
            </button>
          ))}
        </nav>
        <div class="row utilities">
          <button
            class="bare"
            aria-label="刷新"
            title="刷新  Ctrl+R"
            disabled={disabled}
            onClick={() => {
              nav(route.tab);
              refresh();
            }}
          >
            <RefreshCw class={scan.loading ? 'spin' : ''} />
          </button>
          <button
            class="bare"
            aria-label="撤销配置"
            disabled={disabled}
            title="撤销配置"
            onClick={() => open('undo')}
          >
            <Undo2 />
          </button>
          <button
            class="account"
            disabled={disabled || !account}
            onClick={() => open('accounts')}
            title="管理账户  Ctrl+,"
          >
            <UserRound />
            <span>{configured ? profile : '账户'}</span>
            <ChevronDown size={14} />
          </button>
        </div>
      </header>
      <main>
        {error ? (
          <div class="card center stack">
            <Note warning>{error}</Note>
            <button onClick={() => location.reload()}>重试</button>
          </div>
        ) : !account || !preferred || !options.data ? (
          <Wait>正在读取本机配置…</Wait>
        ) : (
          <div
            class="screen"
            key={[
              route.tab,
              route.view,
              profile,
              revision,
              route.data.target,
              route.data.model,
              route.data.all,
            ].join(':')}
            inert={busy ? '' : undefined}
          >
            <Page {...route.data} />
          </div>
        )}
      </main>
      {busy && (
        <div class="busy">
          <Wait>{busy}</Wait>
        </div>
      )}
      {notice && (
        <div role="status" class={'toast row ' + (notice.error ? 'alert' : '')}>
          {notice.error ? <CircleAlert /> : <CheckCircle2 />}
          <span>{notice.text}</span>
          {notice.id && (
            <button disabled={disabled} onClick={() => open('undo', { id: notice.id })}>
              撤销
            </button>
          )}
          <button class="bare" aria-label="关闭提示" onClick={() => show(null)}>
            <X />
          </button>
        </div>
      )}
    </State.Provider>
  );
}
// Keep the same window on every page and leave room for the taskbar on small displays.
const { availWidth, availHeight } = window.screen;
if (availWidth > 0 && availHeight > 0 && (availWidth < 1096 || availHeight < 750)) {
  window.runtime.WindowSetSize(Math.min(1080, availWidth - 16), Math.min(734, availHeight - 16));
  window.runtime.WindowCenter();
}
render(<Studio />, document.getElementById('root'));
