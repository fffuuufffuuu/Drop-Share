import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { optionalAuth, requireAuth, requireAdmin } from "./middleware";

const idPattern = /^\d{13}-[a-f0-9-]{36}$/;
const sources = new Set(["首页", "登录", "邮箱注册", "关联旧账号", "忘记密码", "上传", "工作台", "空间", "管理后台"]);
type Issue = { id: string; createdAt: string; author: string; guest: boolean; page: string; message: string; done: boolean };

export function feedbackRouter(root = path.resolve(".feedback")) {
  const router = Router();
  const folder = path.join(root, "items");
  const file = (id: string) => path.join(folder, id + ".json");
  const read = async (id: string): Promise<Issue> => JSON.parse(await fs.readFile(file(id), "utf8"));
  async function save(item: Issue) {
    const tmp = file(item.id) + "." + randomUUID() + ".tmp";
    await fs.writeFile(tmp, JSON.stringify(item), { mode: 0o600, flag: "wx", flush: true });
    await fs.rename(tmp, file(item.id));
  }
  async function list(before: string, limit: number) {
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    const ids = (await fs.readdir(folder)).filter(n => n.endsWith(".json")).map(n => n.slice(0, -5))
      .filter(id => idPattern.test(id) && (!before || id < before)).sort().reverse();
    const items = await Promise.all(ids.slice(0, limit).map(read));
    return { items, nextBefore: ids.length > limit ? items.at(-1)!.id : null };
  }

  router.use((req, res, next) => {
    if (req.get("X-Drop-Feedback-Key") !== undefined && req.path !== "/v1/feedback") {
      res.sendStatus(403); return;
    }
    next();
  });
  router.all("/v1/feedback", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (req.method !== "GET") { res.sendStatus(405); return; }
    const key = req.get("X-Drop-Feedback-Key") || "";
    const hash = await fs.readFile(path.join(root, "read.sha256"), "utf8").catch(() => "");
    if (!/^dfb_[\w-]{43}$/.test(key) || !/^[a-f0-9]{64}$/.test(hash.trim()) ||
        !timingSafeEqual(createHash("sha256").update(key).digest(), Buffer.from(hash.trim(), "hex"))) {
      res.sendStatus(401); return;
    }
    const { before = "", limit = "30" } = req.query;
    if (Object.keys(req.query).some(k => !["before", "limit"].includes(k)) ||
        typeof before !== "string" || (before && !idPattern.test(before)) ||
        typeof limit !== "string" || !/^(?:[1-9][0-9]?|100)$/.test(limit)) { res.sendStatus(400); return; }
    const { items, nextBefore } = await list(before, Number(limit));
    res.json({ items: items.map(({ id, createdAt, message, page, guest, done }) =>
      ({ id, createdAt, message, page, guest, done })), nextBefore });
  });

  const message = { message: "反馈过于频繁，请稍后再试。" };
  router.post("/feedback",
    rateLimit({ windowMs: 600000, limit: 120, keyGenerator: () => "all", message }),
    rateLimit({ windowMs: 600000, limit: 10, message }), optionalAuth, async (req, res) => {
      const text = typeof req.body?.message === "string" ? req.body.message.trim() : "";
      if (!text || text.length > 1500) { res.status(400).json({ message: "请填写 1–1500 字的问题描述。" }); return; }
      const now = new Date();
      await fs.mkdir(folder, { recursive: true, mode: 0o700 });
      await save({ id: now.getTime() + "-" + randomUUID(), createdAt: now.toISOString(), message: text,
        page: sources.has(req.body.page) ? req.body.page : "其他页面",
        guest: !req.authUser, author: req.authUser?.username || "未登录访客", done: false });
      res.status(201).json({ ok: true });
    });
  router.get("/admin/feedback", requireAuth, requireAdmin, async (req, res) => {
    const before = req.query.before ?? "";
    if (typeof before !== "string" || (before && !idPattern.test(before))) { res.sendStatus(400); return; }
    res.set("Cache-Control", "no-store").json(await list(before, 30));
  });
  router.patch("/admin/feedback/:id", requireAuth, requireAdmin, async (req, res) => {
    const id = req.params.id;
    if (typeof id !== "string" || !idPattern.test(id) || typeof req.body?.done !== "boolean") {
      res.sendStatus(400); return;
    }
    const item = await read(id).catch(err => { if (err.code !== "ENOENT") throw err; });
    if (!item) { res.sendStatus(404); return; }
    await save({ ...item, done: req.body.done });
    res.json({ ok: true });
  });
  return router;
}
