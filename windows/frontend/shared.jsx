import { createContext } from 'preact';
import { useContext, useEffect, useState } from 'preact/hooks';
import { ArrowLeft, CircleAlert, LoaderCircle, Check, Copy, Search, ChevronRight } from 'lucide-preact';

export const State = createContext(null);
export const useStudio = () => useContext(State);

export async function call(op, params = {}) {
  const fields = Object.fromEntries(
    Object.entries(params)
      .filter(([, value]) => value != null)
      .map(([key, value]) => [key, String(value)])
  );
  const result = await window.go.main.App.Call(op, fields);
  return JSON.parse(result);
}

export const message = (e) => String(e?.message || e || '操作未完成，请重试。').slice(0, 480);
export function useQuery(op, params = {}, revision = 0) {
  const key = JSON.stringify([op, params, revision]);
  const [state, set] = useState({});
  useEffect(() => {
    if (!op) return;
    let current = true;
    call(op, params).then(
      (data) => current && set({ key, data }),
      (e) => current && set({ key, error: message(e) })
    );
    return () => {
      current = false;
    };
  }, [key]);
  return op && state.key !== key ? { loading: true } : op ? state : {};
}

export const format = (n) => (Number.isFinite(n) ? n.toLocaleString('zh-CN') : '—');
export const short = (n) => (Number.isFinite(n) && n >= 100000 ? (n / 10000).toFixed(1) + ' 万' : format(n));
export const date = (seconds) =>
  seconds > 0 && seconds < 8640000000000
    ? new Date(seconds * 1000).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '—';

export function Mark({ slug = 'modelsell', size = 40 }) {
  return (
    <span class={'mark ' + (slug === 'modelsell' ? 'brand' : '')} style={{ width: size, height: size }}>
      <img src={'./marks/' + encodeURIComponent(slug) + '.png'} alt="" draggable={false} />
    </span>
  );
}
export function Title({ title, hint, back = false, children }) {
  const app = useStudio();
  return (
    <div class="heading row">
      {back && (
        <button class="icon" aria-label="返回" onClick={app.back}>
          <ArrowLeft />
        </button>
      )}
      <div class="grow">
        <h1>{title}</h1>
        {hint && <p>{hint}</p>}
      </div>
      {children}
    </div>
  );
}
export function Wait({ children = '正在加载…' }) {
  return (
    <span class="row dim center" role="status">
      <LoaderCircle class="spin" />
      {children}
    </span>
  );
}
export function Note({ children, warning = false }) {
  return children ? (
    <div class={'note ' + (warning ? 'warning' : '')} role={warning ? 'alert' : 'status'}>
      {warning && <CircleAlert />}
      <span>{children}</span>
    </div>
  ) : null;
}
export function Query({ query, children, label }) {
  if (query.loading) return <Wait>{label}</Wait>;
  if (query.error) return <Note warning>{query.error}</Note>;
  return query.data ? children(query.data) : null;
}
export function SearchBox({ text, set, placeholder }) {
  return (
    <label class="search row">
      <Search />
      <input
        value={text}
        onInput={(e) => set(e.currentTarget.value)}
        placeholder={placeholder}
        type="search"
        aria-label={placeholder}
      />
    </label>
  );
}
export function CopyButton({ text }) {
  const [copied, set] = useState(false);
  const { notify } = useStudio();
  return (
    <button
      class="bare"
      title="复制"
      aria-label="复制"
      onClick={async () => {
        try {
          if (!(await window.runtime.ClipboardSetText(text))) throw new Error();
          set(true);
          setTimeout(() => set(false), 1600);
        } catch {
          notify('复制失败，请选中文字后按 Ctrl+C。', true);
        }
      }}
    >
      {copied ? <Check /> : <Copy />}
    </button>
  );
}
export function Row({ title, sub, icon, onClick, children }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag class="item row" onClick={onClick}>
      {icon}
      <div class="grow">
        <strong title={title}>{title}</strong>
        {sub && <small title={sub}>{sub}</small>}
      </div>
      {children}
      {onClick && <ChevronRight class="dim" />}
    </Tag>
  );
}
export function Connect({ manual = false }) {
  const { open } = useStudio();
  return (
    <div class="row">
      <button class="primary" onClick={() => open('login', { auto: true })}>
        前往官网登录
      </button>
      {manual && <button onClick={() => open('login', { manual: true })}>使用 API Key</button>}
    </div>
  );
}
export const routeName = (nodes, base) => nodes.find((n) => n.url === base)?.route || '自定义接口';
export const mcpState = (r) =>
  r.status === 'registered'
    ? r.read_only
      ? '已安装 · 只读'
      : '已安装 · 完整'
    : { invalid: '配置异常', conflict: '同名冲突', missing: '未安装' }[r.status] || '手动接入';
