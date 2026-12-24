import express from "express";
import request from "supertest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { config } from "./config";
import { resolveCloudbaseAccount } from "./cloudbase-accounts";
import { cloudbaseAuthRouter } from "./routes.auth.cloudbase";
vi.mock("./db", () => ({ prisma: { user: { findUnique: vi.fn(async () => null) } } }));
vi.mock("./cloudbase-accounts", () => ({ resolveCloudbaseAccount: vi.fn() }));
const app = express(); app.use(express.json()); app.use(cloudbaseAuthRouter);
beforeEach(() => { config.authProvider = "cloudbase"; config.cloudbaseEnvId = "test-env"; vi.clearAllMocks(); });
afterEach(() => vi.unstubAllGlobals());
it("registers verified email and credentials through the actual HTTP adapter, then logs in by username and email", async () => {
  const session = { access_token: "access", refresh_token: "refresh", expires_in: 7200, sub: "subject" };
  const profile = { sub: "subject", email: "teacher@example.com", username: "teacher" };
  const replies = [{ verification_id: "provider-challenge", expires_in: 600, is_user: false }, { verification_token: "verified" }, session, profile, session, profile, session, profile];
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(replies.shift())));
  vi.stubGlobal("fetch", fetchMock);
  vi.mocked(resolveCloudbaseAccount).mockResolvedValue({ id: "local", username: "teacher", role: "USER", createdAt: new Date() } as any);
  const sent = await request(app).post("/email/code").send({ username: "teacher", email: "Teacher@example.com" });
  const registered = await request(app).post("/email/verify").send({ challenge: sent.body.challenge, code: "123456", username: "Teacher", password: "Secret!123" });
  expect(registered.status).toBe(200);
  expect(registered.body.user.id).toBe("local");
  expect(registered.body.user.avatarUrl).toBeNull();
  for (const username of ["teacher", "teacher@example.com"]) expect((await request(app).post("/password/login").send({ username, password: "Secret!123" })).status).toBe(200);
  const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
  expect(JSON.parse(calls[0][1].body as string)).toEqual({ email: "teacher@example.com", target: "ANY" });
  expect(calls[2][0]).toMatch(/\/signup$/);
  expect(JSON.parse(calls[2][1].body as string)).toMatchObject({ username: "teacher", password: "Secret!123", verification_token: "verified" });
  expect(calls[3][1].headers).toHaveProperty("Authorization", "Bearer access");
  expect(calls.every(([, options]) => !String(options.body).includes("phone_number"))).toBe(true);
});
it("refuses registration codes for emails containing + with a clear message, without calling CloudBase", async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ verification_id: "provider-challenge", expires_in: 600, is_user: false })));
  vi.stubGlobal("fetch", fetchMock);
  const refused = await request(app).post("/email/code").send({ username: "teacher", email: "Teacher+test@example.com" });
  expect(refused.status).toBe(400);
  expect(refused.body.message).toBe("本站无法向含有“+”号的邮箱发送验证码，请改用不含“+”号的邮箱。");
  expect(fetchMock).not.toHaveBeenCalled();
  const sent = await request(app).post("/email/code").send({ username: "teacher", email: "teacher@example.com" });
  expect(sent.status).toBe(200);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("rejects invalid registration names before requesting a code", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  for (const username of ["Eden0", "1teacher", "abc.def", "a".repeat(26)]) {
    const response = await request(app).post("/email/code").send({ username, email: "teacher@example.com" });
    expect(response.status).toBe(400);
  }
  expect(fetchMock).not.toHaveBeenCalled();
});
