import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { api } from "../api";
import { formatDateTime } from "../format-datetime";
import "./site-feedback.css";

function source(path: string, query: string) {
  if (path === "/login") {
    switch (new URLSearchParams(query).get("mode")) {
      case "register": return "邮箱注册";
      case "reset": return "忘记密码";
      case "link": case "migrate": return "关联旧账号";
      default: return "登录";
    }
  }
  if (path === "/admin") return "管理后台";
  if (path === "/upload") return "上传";
  if (path === "/dashboard" || path === "/account") return "工作台";
  if (path.startsWith("/spaces/") || path.startsWith("/s/")) return "空间";
  return "首页";
}

export function SiteFeedback() {
  const { pathname, search } = useLocation();
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [page, setPage] = useState("");
  const host = useRef<HTMLDivElement>(null);
  const launch = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  function collapse() {
    setOpen(false);
    requestAnimationFrame(() => launch.current?.focus({ preventScroll: true }));
  }
  useEffect(() => {
    if (!open) return;
    function outside(e: PointerEvent) {
      if (!host.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside, true);
    if (sent) close.current?.focus({ preventScroll: true });
    else input.current?.focus({ preventScroll: true });
    const timer = sent ? window.setTimeout(collapse, 3000) : undefined;
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.clearTimeout(timer);
    };
  }, [open, sent]);

  async function submit() {
    if (sending || sent) return;
    if (!message.trim()) { setError("请先填写问题描述。"); input.current?.focus(); return; }
    setSending(true); setError("");
    try {
      const { data } = await api.post("/feedback", { message: message.trim(), page }, { timeout: 15000 });
      if (!data?.ok) throw Error();
      setMessage(""); setSent(true);
    } catch (err: any) {
      setError(err.response?.status === 429 ? "反馈过于频繁，请稍后再试。" : "提交未确认，请稍后重试。");
      input.current?.focus();
    } finally { setSending(false); }
  }

  return <div className={"ds-feedback" + (open ? " expanded" : "")} ref={host}
    onKeyDown={e => { e.stopPropagation(); if (e.key === "Escape" && open) collapse(); }}>
    {!open ? <button className="df-launch" ref={launch} type="button" title="反馈网站问题" aria-label="反馈网站问题" onClick={() => {
      if (!message) setPage(source(pathname, search));
      setOpen(true); setSent(false);
    }}><svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
      <path d="M7 18H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-6l-5 3z"/><path d="M8 9h8M8 13h5"/>
    </svg></button> :
    <form role="dialog" aria-label="问题反馈" onSubmit={e => { e.preventDefault(); void submit(); }}>
      <div><strong>问题反馈</strong><button ref={close} type="button" aria-label="收起反馈" className="df-close" onClick={collapse}>×</button></div>
      {sent ? <section role="status">
        <svg viewBox="0 0 80 80" width="80" height="80" aria-hidden="true"><circle cx="40" cy="40" r="40" fill="var(--df-halo)"/><circle cx="40" cy="40" r="31" fill="var(--df-accent)"/>
          <path d="M25 40l10 10 20-21" pathLength="1" fill="none" stroke="white" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round"/></svg>
        <strong>感谢你的宝贵建议</strong><span>网站会尽快解决这个问题</span>
      </section> : <>
        <div><label htmlFor="df-message">遇到了什么问题？</label><span>{page}</span></div>
        <textarea ref={input} id="df-message" value={message} readOnly={sending} maxLength={1500}
          onChange={e => { setMessage(e.target.value); setError(""); }} placeholder="请描述操作步骤、实际结果或报错提示。" />
        <small>请勿填写密码、验证码或私人分享链接。</small>
        <div><small role="status" className={error ? "df-error" : ""}>{error || message.length + " / 1500"}</small>
        <button type="submit" disabled={sending}>{sending ? "正在发送…" : "提交反馈"}</button></div>
      </>}
    </form>}
  </div>;
}

type Issue = { id: string; createdAt: string; author: string; guest: boolean; page: string; message: string; done: boolean };
export function FeedbackInbox() {
  const [rows, setRows] = useState<Issue[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  async function load(before?: string) {
    setBusy(true); setError("");
    try {
      const { data } = await api.get<{ items: Issue[]; nextBefore: string | null }>("/admin/feedback", { params: { before } });
      setRows(prev => before ? [...prev, ...data.items] : data.items);
      setCursor(data.nextBefore);
    } catch { setError("反馈读取失败，请刷新重试。"); }
    finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, []);
  async function toggle(item: Issue) {
    setBusy(true); setError("");
    try {
      await api.patch("/admin/feedback/" + item.id, { done: !item.done });
      setRows(prev => prev.map(row => row.id === item.id ? { ...row, done: !item.done } : row));
    } catch { setError("更新失败，请刷新重试。"); }
    finally { setBusy(false); }
  }
  return <div className="admin-panel df-inbox">
    <div><h3>问题反馈</h3><button disabled={busy} onClick={() => void load()}>刷新</button></div>
    {error && <p role="alert">{error}</p>}
    {!rows.length && !error && <p>{busy ? "正在读取…" : "暂时没有反馈。"}</p>}
    {rows.map(row => <article key={row.id}>
      <div><strong>{row.page}</strong><span>{row.guest ? "未登录访客" : row.author}</span><time>{formatDateTime(row.createdAt)}</time>
      <button disabled={busy} onClick={() => void toggle(row)}>{row.done ? "已处理 · 重新打开" : "标为已处理"}</button></div>
      <p>{row.message}</p></article>)}
    {cursor && <button disabled={busy} onClick={() => void load(cursor)}>加载更多</button>}
  </div>;
}
