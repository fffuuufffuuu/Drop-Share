// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "../api";
import { FeedbackInbox, SiteFeedback } from "./SiteFeedback";
vi.mock("../api", () => ({api:{post:vi.fn(),get:vi.fn(),patch:vi.fn()}}));
afterEach(cleanup);

it("keeps the draft after closing or failure and thanks the user inside the same panel", async () => {
  render(<MemoryRouter initialEntries={["/login?mode=register&next=private"]}><SiteFeedback /></MemoryRouter>);
  const open = () => fireEvent.click(screen.getByLabelText("反馈网站问题"));
  open();
  fireEvent.change(screen.getByRole("textbox"), {target:{value:"未收到邮件"}});
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("dialog")).toBeNull();
  open();
  const panel = screen.getByRole("dialog");
  vi.mocked(api.post).mockRejectedValueOnce(Error()).mockResolvedValueOnce({data:{ok:true}});
  fireEvent.click(screen.getByText("提交反馈"));
  await screen.findByText(/提交未确认/);
  expect(screen.getByRole("textbox")).toHaveValue("未收到邮件");
  fireEvent.click(screen.getByText("提交反馈"));
  await screen.findByText("网站会尽快解决这个问题");
  expect(screen.getByRole("dialog")).toBe(panel);
  expect(api.post).toHaveBeenCalledWith("/feedback",{message:"未收到邮件",page:"邮箱注册"},expect.anything());
  fireEvent.keyDown(panel,{key:"Escape"});
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("renders plain text and marks a report handled", async () => {
  vi.mocked(api.get).mockResolvedValueOnce({data:{items:[{id:"item",message:"<b>测试</b>",guest:true,done:false}],nextBefore:null}});
  vi.mocked(api.patch).mockResolvedValueOnce({});
  render(<FeedbackInbox />);
  await screen.findByText("<b>测试</b>");
  fireEvent.click(screen.getByText("标为已处理"));
  await waitFor(()=>expect(api.patch).toHaveBeenCalledWith("/admin/feedback/item",{done:true}));
  expect(screen.getByText("已处理 · 重新打开")).toBeVisible();
});
