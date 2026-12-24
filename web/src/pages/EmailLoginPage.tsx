import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { api, setAuthToken } from "../api";
import { hasCloudbaseSession, storeCloudbaseSession } from "../cloudbase-session";
import type { AuthResponse, CurrentUser } from "../types";
import { getCurrentUser, getLoginDestination, notifyAuthChanged } from "../auth";

type Mode = "login" | "register" | "migrate" | "reset";
const passwordPattern = "(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[^A-Za-z0-9]).+";
// CloudBase rejects verification-code requests for emails containing "+", so say so up front.
const plusEmailHint = "本站无法向含有“+”号的邮箱发送验证码，请改用不含“+”号的邮箱。";
const usernamePattern = "[a-z][a-z0-9_\\-]{5,24}";
const usernameHint = "6–25 位，以英文字母开头，大写自动转为小写。可只用字母，也可加入数字、下划线或短横线。";
export function EmailLoginPage() {
  const [params, setParams] = useSearchParams();
  const requested = params.get("mode");
  const mode: Mode = requested === "register" ? "register" : requested === "migrate" || requested === "link" ? "migrate" : requested === "reset" ? "reset" : "login";
  const location = useLocation();
  // Signing in remounts the notification provider and its login page.
  const registered = location.state?.nicknameFor ? getCurrentUser() : null;
  const [loginAccount, setLoginAccount] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [code, setCode] = useState("");
  const [challenge, setChallenge] = useState("");
  const [remaining, setRemaining] = useState(0);
  const [proofMethod, setProofMethod] = useState<"session" | "recovery">(hasCloudbaseSession() ? "session" : "recovery");
  const [recoveryToken, setRecoveryToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [captcha, setCaptcha] = useState<{ data: string; token: string } | null>(null);
  const [captchaAnswer, setCaptchaAnswer] = useState("");
  const version = useRef(0);
  const resetDone = useRef(false);
  const navigate = useNavigate();
  useEffect(() => {
    version.current++;
    setChallenge(""); setCode(""); setPassword(""); setConfirmPassword(""); setCaptcha(null); setCaptchaAnswer("");
    // Keep the confirmation after a successful reset, which returns to the login form.
    setMessage(resetDone.current && mode === "login" ? "密码已重置，请使用新密码登录" : "");
    resetDone.current = false;
    return () => { version.current++; };
  }, [mode]);
  useEffect(() => {
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => setRemaining(value => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [remaining]);
  function invalidate() {
    version.current++; setChallenge(""); setCode(""); setMessage(""); setCaptcha(null); setCaptchaAnswer("");
  }
  function changeMode(value: Mode) {
    if (busy) return;
    setParams(current => { const next = new URLSearchParams(current); next.set("mode", value); return next; });
  }
  async function captchaToken() {
    if (!captcha) return undefined;
    return (await api.post<{ captchaToken: string }>("/auth/captcha/verify", { token: captcha.token, key: captchaAnswer })).data.captchaToken;
  }
  async function failure(error: any, current: number, fallback: string) {
    if (version.current !== current) return;
    setMessage(error.response?.data?.message ?? fallback);
    if (error.response?.data?.captchaRequired || captcha) {
      try {
        const { data } = await api.post<{ data: string; token: string }>("/auth/captcha", {});
        if (version.current === current) { setCaptcha(data); setCaptchaAnswer(""); }
      } catch { if (version.current === current) setMessage("无法加载图形验证码，请稍后重试"); }
    }
  }
  async function sendCode() {
    if (busy || remaining > 0) return;
    if (mode === "migrate") {
      if (proofMethod === "recovery" && !recoveryToken.trim()) {
        setMessage("请先填写迁移码，再获取新邮箱验证码。迁移码区分大小写，无需单独生成。");
        return;
      }
      if (proofMethod === "session" && !hasCloudbaseSession()) {
        setMessage("当前浏览器没有原账号的登录会话。请回到原来已登录的浏览器操作，或选择输入迁移码。");
        return;
      }
      if (!phone.trim()) { setMessage("请填写原账号使用的手机号。"); return; }
    }
    if (!email.trim()) { setMessage("请先填写邮箱，再获取验证码。"); return; }
    if (mode === "reset" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setMessage("请输入有效的邮箱地址。"); return; }
    if (email.includes("+")) { setMessage(plusEmailHint); return; }
    if (mode === "migrate" && !new RegExp("^" + usernamePattern + "$").test(username)) {
      setMessage("请检查用户名。" + usernameHint); return;
    }
    if (captcha && !captchaAnswer.trim()) { setMessage("请先填写图形验证码。"); return; }
    const current = version.current;
    setBusy(true); setMessage(""); setChallenge("");
    try {
      const human = await captchaToken();
      const payload = { email, ...(mode === "migrate" ? { username, phone, ...(proofMethod === "recovery" ? { recoveryToken } : {}) } : {}), ...(human ? { captchaToken: human } : {}) };
      const { data } = await api.post<{ challenge: string }>(mode === "migrate" ? "/auth/migration/code" : mode === "reset" ? "/auth/password/reset/code" : "/auth/email/code", payload);
      if (version.current === current) { setChallenge(data.challenge); setRemaining(60); setCaptcha(null); setCaptchaAnswer(""); setMessage("验证码已发送，请检查邮箱和垃圾邮件文件夹"); }
    } catch (error) { await failure(error, current, "发送失败，请稍后重试"); }
    finally { setBusy(false); }
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || mode !== "login" && !challenge) return;
    if ((mode === "migrate" || mode === "reset") && password !== confirmPassword) { setMessage("两次输入的密码不一致"); return; }
    if (mode === "reset") {
      const current = version.current;
      setBusy(true); setMessage("");
      try {
        await api.post("/auth/password/reset", { challenge, code, password });
        if (version.current !== current) return;
        setChallenge(""); setCode(""); setPassword(""); setConfirmPassword(""); setRemaining(0);
        if (email.trim()) setLoginAccount(email.trim());
        resetDone.current = true;
        changeMode("login");
      } catch (error) { await failure(error, current, "重置密码失败，请稍后重试"); }
      finally { setBusy(false); }
      return;
    }
    const current = version.current;
    setBusy(true); setMessage("");
    try {
      const human = mode === "login" ? await captchaToken() : undefined;
      const { data } = await api.post<AuthResponse>(mode === "login" ? "/auth/password/login" : mode === "register" ? "/auth/email/verify" : "/auth/migration/verify", mode === "login"
        ? { username: loginAccount, password, ...(human ? { captchaToken: human } : {}) }
        : { challenge, code, ...(mode === "migrate" ? { username } : {}), password });
      if (version.current !== current) return;
      storeCloudbaseSession(data); setAuthToken(data.token);
      if (mode === "register") {
        setPassword(""); setCode(""); setChallenge("");
        navigate(location.pathname + location.search, { replace: true, state: { nicknameFor: data.user.id } });
      } else navigate(getLoginDestination(params.get("next")));
    } catch (error) { await failure(error, current, mode === "migrate" ? "关联未完成，请稍后重试或联系管理员" : mode === "register" ? "注册失败，请稍后重试" : "登录失败，请稍后重试"); }
    finally { setBusy(false); }
  }
  const heading = mode === "login" ? "登录 Drop & Share" : mode === "register" ? "注册 Drop & Share" : mode === "reset" ? "找回密码" : "关联旧账号";
  return <section className="auth-page">
    {registered && registered.id === location.state.nicknameFor && <NicknamePrompt user={registered} finish={() => {
      navigate(getLoginDestination(params.get("next")), { replace: true });
    }} />}
    <aside className="auth-intro">
      <div className="auth-brand"><img src="/logo.svg" alt="" /><span>Drop & Share</span></div>
      <h1>让作品，<br />有一个去处。</h1>
      <p>把想法做成作品，把作品分享出去。<br />管理你的作品与空间，从这里继续。</p>
      <div className="auth-illustration" aria-hidden="true">
        <div className="auth-preview-back"><span /><span /><span /></div>
        <div className="auth-preview-front"><div className="auth-preview-bar"><i /><i /><i /></div><div className="auth-preview-art"><svg viewBox="0 0 100 70"><path d="m16 49 22-28 18 18 15-22 17 32" /><circle cx="75" cy="16" r="5" /></svg></div><div className="auth-preview-caption"><span>我的作品</span><svg viewBox="0 0 24 24"><path d="M7 17 17 7M7 7h10v10" /></svg></div></div>
        <span className="auth-share-note">创作 · 分享 · 连接</span>
      </div>
    </aside>
    <div className="auth-card">
      <header className="auth-card-heading"><h2>{heading}</h2><p>{mode === "login" ? "使用用户名或邮箱和密码，继续你的创作。" : mode === "reset" ? "通过注册邮箱的验证码，设置新的登录密码。" : mode === "register" ? "验证邮箱并设置密码。已有 Gradient 账号可直接登录。" : "为原来的手机号账号设置新的登录方式，保留作品与空间。"}</p></header>
      <div className="auth-method-switch" role="group" aria-label="登录或注册">
        {([["login", "密码登录"], ["register", "邮箱注册"], ["migrate", "关联旧账号"]] as const).map(([value, text]) => <button key={value} type="button" aria-pressed={mode === value || value === "login" && mode === "reset"} disabled={busy} onClick={() => changeMode(value)}>{text}</button>)}
      </div>
      <form className="auth-form" onSubmit={submit}>
        {mode === "login" ? <label>用户名/邮箱<input autoComplete="username" required maxLength={254} value={loginAccount} disabled={busy} onChange={event => setLoginAccount(event.target.value)} placeholder="用户名或邮箱" /></label> : <>
          {mode === "migrate" && <>
            <p className="hint" id="migration-proof-help">填写迁移码，再验证新邮箱，即可为原账号设置新的登录方式。</p>
            <label>原手机号<input type="tel" autoComplete="tel" required value={phone} disabled={busy} onChange={event => { setPhone(event.target.value); invalidate(); }} placeholder="原账号使用的中国大陆手机号" /></label>
            <label>原账号验证方式<select value={proofMethod} disabled={busy} onChange={event => { setProofMethod(event.target.value as "session" | "recovery"); invalidate(); }}>
              <option value="recovery">输入迁移码</option><option value="session">原账号仍处于登录状态</option>
            </select></label>
            {proofMethod === "recovery" ? <><label>迁移码<input type="password" required autoComplete="off" aria-describedby="migration-proof-help migration-code-help" value={recoveryToken} disabled={busy} onChange={event => { setRecoveryToken(event.target.value); invalidate(); }} /></label><p className="hint" id="migration-code-help">输入已有的迁移码，区分大小写，无需单独生成。新邮箱仍需验证码验证。</p></> : <p className="hint">请在原来已登录的浏览器中操作。登录已失效时，请改用迁移码。</p>}
          </>}
          <label>{mode === "migrate" ? "新邮箱" : mode === "reset" ? "注册邮箱" : "邮箱"}<input type="email" autoComplete="email" required maxLength={254} value={email} disabled={busy} onChange={event => { setEmail(event.target.value); invalidate(); }} aria-describedby={email.includes("+") ? "email-plus-hint" : undefined} /></label>
          {email.includes("+") && <p className="hint" id="email-plus-hint">{plusEmailHint}</p>}
          {mode === "migrate" && <><label>新用户名<input required autoComplete="username" autoCapitalize="none" pattern={usernamePattern} title={usernameHint} minLength={6} maxLength={25} value={username} disabled={busy} onChange={event => setUsername(event.target.value.replace(/[A-Z]/g, c => c.toLowerCase()))} /></label>
          <p className="hint">{usernameHint}注册后可单独设置中文昵称。</p></>}
        </>}
        {mode === "reset" && <div className="auth-code-field"><label>邮箱验证码<input required pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" inputMode="numeric" value={code} disabled={busy} onChange={event => setCode(event.target.value)} /></label><button type="button" disabled={busy || remaining > 0} onClick={() => void sendCode()}>{remaining > 0 ? `${remaining} 秒后重发` : "获取验证码"}</button></div>}
        <label>{mode === "login" ? "登录密码" : mode === "reset" ? "新密码" : "设置密码"}<input type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} required minLength={mode === "login" ? 1 : 8} maxLength={mode === "login" ? 100 : 64} pattern={mode === "login" ? undefined : passwordPattern} value={password} disabled={busy} onChange={event => setPassword(event.target.value)} /></label>
        {mode === "login" && <div className="auth-forgot"><button type="button" className="auth-link" disabled={busy} onClick={() => { if (loginAccount.includes("@") && !email) setEmail(loginAccount.trim()); changeMode("reset"); }}>忘记密码</button></div>}
        {mode !== "login" && <><p className="hint">密码为 8–64 位，包含大小写字母、数字和特殊字符。</p>{mode !== "register" && <label>{mode === "reset" ? "确认新密码" : "确认密码"}<input type="password" autoComplete="new-password" required value={confirmPassword} disabled={busy} onChange={event => setConfirmPassword(event.target.value)} /></label>}</>}
        {captcha && <div className="auth-captcha"><img src={captcha.data} alt="请识别图中的验证码" /><label>图形验证码<input autoComplete="off" maxLength={32} value={captchaAnswer} disabled={busy} onChange={event => setCaptchaAnswer(event.target.value)} /></label></div>}
        {mode !== "login" && mode !== "reset" && <div className="auth-code-field"><label>邮箱验证码<input required pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" inputMode="numeric" value={code} disabled={busy} onChange={event => setCode(event.target.value)} /></label><button type="button" disabled={busy || remaining > 0} onClick={() => void sendCode()}>{remaining > 0 ? `${remaining} 秒后重发` : "获取验证码"}</button></div>}
        <button className="auth-submit" type="submit" disabled={busy || mode !== "login" && !challenge || mode === "login" && (!loginAccount || !password || !!captcha && !captchaAnswer)}>{busy ? "请稍候…" : mode === "login" ? "登录" : mode === "register" ? "注册并登录" : mode === "reset" ? "重置密码" : "关联并登录"}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m-5-5 5 5-5 5" /></svg></button>
      </form>
      {mode === "reset" && <div className="auth-forgot"><button type="button" className="auth-link" disabled={busy} onClick={() => changeMode("login")}>返回登录</button></div>}
      <p className="message" role="status">{message}</p>
    </div>
  </section>;
}

function NicknamePrompt({ user, finish }: { user: CurrentUser; finish: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [nickname, setNickname] = useState(user.username);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    input.current?.select();
    return () => node.close();
  }, []);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    const value = nickname.trim();
    if (value.length < 2 || value.length > 32 || /[\p{Cc}\p{Cf}]/u.test(value)) {
      setError("请填写 2–32 个可见字符");
      return;
    }
    if (value === user.username) return finish();
    if (getCurrentUser()?.id !== user.id) return setError("登录账号已变化，请稍后在账号设置中修改。");
    setSaving(true);
    try {
      const { data } = await api.post<{ username: string }>("/auth/account/nickname", { nickname: value }, { timeout: 15000 });
      const current = getCurrentUser();
      if (current?.id === user.id) {
        localStorage.setItem("user", JSON.stringify({ ...current, username: data.username }));
        notifyAuthChanged();
      }
      finish();
    } catch (err: any) {
      setSaving(false);
      setError(err.response?.status === 409 ? "该昵称已被使用，请换一个" : "未能保存，请重试或稍后设置");
      input.current?.focus();
    }
  }
  return <dialog className="signup-nickname" ref={dialog} aria-labelledby="nickname-heading" aria-describedby="nickname-info"
    onCancel={event => { event.preventDefault(); if (!saving) finish(); }}>
    <form onSubmit={save}>
      <strong>✓ 注册成功</strong>
      <h2 id="nickname-heading">给自己起个昵称吧</h2>
      <p id="nickname-info">昵称会显示在你的作品上，之后可在账号设置中修改。</p>
      <label>昵称<input ref={input} autoComplete="nickname" required maxLength={32} value={nickname} readOnly={saving}
        onChange={event => { setNickname(event.target.value); setError(""); }} /></label>
      {error && <p role="alert">{error}</p>}
      <div><button type="button" disabled={saving} onClick={finish}>稍后设置</button>
      <button type="submit" disabled={saving}>{saving ? "正在保存…" : "保存昵称"}</button></div>
    </form>
  </dialog>;
}
