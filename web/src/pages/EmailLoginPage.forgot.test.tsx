// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { EmailLoginPage } from "./EmailLoginPage";
vi.mock("../api", () => ({ api: { post: vi.fn() }, setAuthToken: vi.fn() }));
vi.mock("../cloudbase-session", () => ({ hasCloudbaseSession: vi.fn(() => false), storeCloudbaseSession: vi.fn() }));
beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });
afterEach(cleanup);
function Location() { const location = useLocation(); return <output data-testid="location">{location.pathname}{location.search}</output>; }
function page(mode = "login") { return render(<MemoryRouter initialEntries={[`/login?mode=${mode}&next=%2Fdashboard`]}><EmailLoginPage /><Location /></MemoryRouter>); }
function openReset() { page(); fireEvent.click(screen.getByRole("button", { name: "忘记密码" })); }
async function sendResetCode(email = "teacher@example.com") {
  fireEvent.change(screen.getByLabelText("注册邮箱"), { target: { value: email } });
  vi.mocked(api.post).mockResolvedValueOnce({ data: { challenge: "reset-challenge" } });
  fireEvent.click(screen.getByRole("button", { name: "获取验证码" }));
  await screen.findByText("验证码已发送，请检查邮箱和垃圾邮件文件夹");
}
function fillNew(password = "Secret!123", confirm = password) {
  fireEvent.change(screen.getByLabelText("邮箱验证码"), { target: { value: "123456" } });
  fireEvent.change(screen.getByLabelText("新密码"), { target: { value: password } });
  fireEvent.change(screen.getByLabelText("确认新密码"), { target: { value: confirm } });
}

it("offers 忘记密码 on the password login form only", () => {
  page();
  expect(screen.getByRole("button", { name: "忘记密码" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "邮箱注册" }));
  expect(screen.queryByRole("button", { name: "忘记密码" })).not.toBeInTheDocument();
});

it("opens the reset form with email, code and new password fields, and no username field", () => {
  page();
  fireEvent.change(screen.getByLabelText("用户名/邮箱"), { target: { value: "teacher@example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "忘记密码" }));
  expect(screen.getByRole("heading", { name: "找回密码" })).toBeInTheDocument();
  expect(screen.getByTestId("location")).toHaveTextContent("mode=reset");
  expect(screen.getByLabelText("注册邮箱")).toHaveValue("teacher@example.com");
  for (const label of ["注册邮箱", "邮箱验证码", "新密码", "确认新密码"]) expect(screen.getByLabelText(label)).toBeRequired();
  expect(screen.queryByLabelText("用户名")).not.toBeInTheDocument();
  expect(screen.getByText("密码为 8–64 位，包含大小写字母、数字和特殊字符。")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "重置密码" })).toBeDisabled();
});

it("requests a reset code from the reset endpoint", async () => {
  openReset();
  await sendResetCode();
  expect(api.post).toHaveBeenCalledWith("/auth/password/reset/code", { email: "teacher@example.com" });
});

it("shows the + hint and sends nothing for an email containing +", () => {
  openReset();
  fireEvent.change(screen.getByLabelText("注册邮箱"), { target: { value: "teacher+tag@example.com" } });
  expect(screen.getByText("本站无法向含有“+”号的邮箱发送验证码，请改用不含“+”号的邮箱。")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "获取验证码" }));
  expect(api.post).not.toHaveBeenCalled();
});

it.each(["该邮箱尚未注册，请先注册", "发送过于频繁，请稍后重试"])("shows the server message %s when sending fails", async message => {
  openReset();
  fireEvent.change(screen.getByLabelText("注册邮箱"), { target: { value: "teacher@example.com" } });
  vi.mocked(api.post).mockRejectedValueOnce({ response: { data: { message } } });
  fireEvent.click(screen.getByRole("button", { name: "获取验证码" }));
  expect(await screen.findByText(message)).toBeVisible();
  expect(screen.getByRole("button", { name: "重置密码" })).toBeDisabled();
});

it("requires matching passwords before resetting", async () => {
  openReset();
  await sendResetCode();
  fillNew("Secret!123", "Secret!124");
  fireEvent.click(screen.getByRole("button", { name: "重置密码" }));
  expect(await screen.findByText("两次输入的密码不一致")).toBeVisible();
  expect(api.post).toHaveBeenCalledTimes(1);
});

it("resets the password, returns to login with the email filled, and confirms", async () => {
  openReset();
  await sendResetCode();
  fillNew();
  vi.mocked(api.post).mockResolvedValueOnce({ data: { ok: true } });
  fireEvent.click(screen.getByRole("button", { name: "重置密码" }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith("/auth/password/reset", { challenge: "reset-challenge", code: "123456", password: "Secret!123" }));
  expect(await screen.findByText("密码已重置，请使用新密码登录")).toBeVisible();
  expect(screen.getByRole("heading", { name: "登录 Drop & Share" })).toBeInTheDocument();
  expect(screen.getByLabelText("用户名/邮箱")).toHaveValue("teacher@example.com");
  expect(screen.getByLabelText("登录密码")).toHaveValue("");
});

it("shows a wrong-code message and stays on the reset form", async () => {
  openReset();
  await sendResetCode();
  fillNew();
  vi.mocked(api.post).mockRejectedValueOnce({ response: { data: { message: "验证码错误或已过期，请重新获取" } } });
  fireEvent.click(screen.getByRole("button", { name: "重置密码" }));
  expect(await screen.findByText("验证码错误或已过期，请重新获取")).toBeVisible();
  expect(screen.getByRole("heading", { name: "找回密码" })).toBeInTheDocument();
});

it("returns to password login with 返回登录", () => {
  openReset();
  fireEvent.click(screen.getByRole("button", { name: "返回登录" }));
  expect(screen.getByLabelText("用户名/邮箱")).toBeInTheDocument();
});
