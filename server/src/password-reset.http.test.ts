import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { config } from "./config";
import { cloudbaseAuthRouter } from "./routes.auth.cloudbase";
vi.mock("./db", () => ({ prisma: { user: { findUnique: vi.fn(async () => null) } } }));
vi.mock("./cloudbase-accounts", () => ({ resolveCloudbaseAccount: vi.fn() }));
const app = express(); app.use(express.json()); app.use(cloudbaseAuthRouter);
beforeEach(() => { config.authProvider = "cloudbase"; config.cloudbaseEnvId = "test-env"; vi.clearAllMocks(); });
afterEach(() => vi.unstubAllGlobals());
type Reply = { status?: number; body: object };
function stub(...replies: Reply[]) {
  const fetchMock = vi.fn(async () => { const r = replies.shift()!; return new Response(JSON.stringify(r.body), { status: r.status ?? 200 }); });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
const calls = (m: ReturnType<typeof stub>) => (m.mock.calls as unknown as [string, RequestInit][]).map(([url, o]) => [url.replace(/^.*\/auth\/v1/, ""), o.body ? JSON.parse(o.body as string) : undefined]);
async function challengeFor(email = "teacher@example.com") {
  stub({ body: { verification_id: "reset-challenge", expires_in: 600, is_user: true } });
  const sent = await request(app).post("/password/reset/code").send({ email });
  expect(sent.status).toBe(200);
  return sent.body.challenge as string;
}

it("sends a recovery code with target USER and returns a signed challenge without the verification id", async () => {
  const fetchMock = stub({ body: { verification_id: "reset-challenge", expires_in: 600, is_user: true } });
  const res = await request(app).post("/password/reset/code").send({ email: " Teacher@Example.com " });
  expect(res.status).toBe(200);
  expect(res.headers["cache-control"]).toBe("no-store");
  expect(res.body.challenge).not.toContain("reset-challenge");
  expect(jwt.decode(res.body.challenge)).toMatchObject({ email: "teacher@example.com", verificationId: "reset-challenge", aud: "cloudbase-password-reset" });
  expect(calls(fetchMock)).toEqual([["/verification", { email: "teacher@example.com", target: "USER", usage: "recovery" }]]);
});

it("tells an unregistered email to register, whether CloudBase reports is_user or not found", async () => {
  stub({ body: { verification_id: "x", expires_in: 600, is_user: false } });
  const a = await request(app).post("/password/reset/code").send({ email: "nobody@example.com" });
  expect(a.status).toBe(404);
  expect(a.body.message).toBe("该邮箱尚未注册，请先注册");
  stub({ status: 404, body: { error: "not_found", error_description: "User does not exist" } });
  const b = await request(app).post("/password/reset/code").send({ email: "nobody@example.com" });
  expect(b.body.message).toBe("该邮箱尚未注册，请先注册");
});

it("rejects emails containing + before calling CloudBase", async () => {
  const fetchMock = stub();
  const res = await request(app).post("/password/reset/code").send({ email: "teacher+tag@example.com" });
  expect(res.status).toBe(400);
  expect(res.body.message).toBe("本站无法向含有“+”号的邮箱发送验证码，请改用不含“+”号的邮箱。");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("passes through rate limits and captcha requirements when sending", async () => {
  stub({ status: 429, body: { error: "rate_limit_exceeded" } });
  const limited = await request(app).post("/password/reset/code").send({ email: "teacher@example.com" });
  expect(limited.status).toBe(429);
  expect(limited.body.message).toBe("发送过于频繁，请稍后重试");
  stub({ status: 400, body: { error: "captcha_required" } });
  const captcha = await request(app).post("/password/reset/code").send({ email: "teacher@example.com" });
  expect(captcha.body).toMatchObject({ captchaRequired: true, message: "请完成图形验证后重新获取验证码" });
});

it("verifies the code and resets the password through CloudBase /reset", async () => {
  const challenge = await challengeFor();
  const fetchMock = stub({ body: { verification_token: "verified" } }, { body: {} });
  const res = await request(app).post("/password/reset").send({ challenge, code: "123456", password: "Secret!123" });
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ ok: true });
  expect(calls(fetchMock)).toEqual([
    ["/verification/verify", { verification_id: "reset-challenge", verification_code: "123456" }],
    ["/reset", { email: "teacher@example.com", new_password: "Secret!123", verification_token: "verified" }],
  ]);
});

it.each([["invalid_verification_code", "验证码错误或已过期，请重新获取"], ["verification_not_found", "验证码已过期，请重新获取"]])("reports a wrong or expired code (%s) and does not reset", async (error, message) => {
  const challenge = await challengeFor();
  const fetchMock = stub({ status: 400, body: { error } });
  const res = await request(app).post("/password/reset").send({ challenge, code: "000000", password: "Secret!123" });
  expect(res.status).toBe(400);
  expect(res.body.message).toBe(message);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("keeps the existing password rule and reports CloudBase weak_password", async () => {
  const challenge = await challengeFor();
  const fetchMock = stub();
  const weak = await request(app).post("/password/reset").send({ challenge, code: "123456", password: "weakpass" });
  expect(weak.status).toBe(400);
  expect(weak.body.message).toBe("密码须为 8–64 位，包含大小写字母、数字和特殊字符");
  expect(fetchMock).not.toHaveBeenCalled();
  stub({ body: { verification_token: "verified" } }, { status: 400, body: { error: "weak_password" } });
  const upstream = await request(app).post("/password/reset").send({ challenge, code: "123456", password: "Secret!123" });
  expect(upstream.body.message).toBe("密码强度不足，请使用 8–64 位大小写字母、数字和特殊字符的组合");
});

it("refuses a registration challenge, a tampered challenge, or a malformed code", async () => {
  const fetchMock = stub();
  const registration = jwt.sign({ email: "teacher@example.com", verificationId: "v", envId: "test-env" }, config.jwtSecret, { audience: "cloudbase-email-registration", expiresIn: 600 });
  for (const challenge of [registration, "not-a-jwt"]) {
    const res = await request(app).post("/password/reset").send({ challenge, code: "123456", password: "Secret!123" });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("验证码请求已失效，请重新获取");
  }
  const challenge = await challengeFor();
  const bad = await request(app).post("/password/reset").send({ challenge, code: "12ab", password: "Secret!123" });
  expect(bad.body.message).toBe("验证码须为 6 位数字");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("is unavailable when CloudBase auth is disabled", async () => {
  config.authProvider = "local";
  expect((await request(app).post("/password/reset/code").send({ email: "teacher@example.com" })).status).toBe(404);
});
