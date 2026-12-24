import express from "express";
import request from "supertest";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { it, expect, vi } from "vitest";
import { feedbackRouter } from "./site-feedback";

vi.mock("./db", () => ({ prisma: { user: { findUnique: async ({ where }: any) => ({ role: where.id === "owner" ? "ADMIN" : "USER" }) } } }));
vi.mock("./auth-identity", () => ({ resolveAuthUser: async (userId: string) => ({ userId, username: "测试昵称" }) }));

it("stores public reports, restricts triage to admins and isolates the read-only key", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "drop-feedback-"));
  try {
    const app = express().use(express.json()).use("/api", feedbackRouter(root));
    const api = request(app);
    const route = "/api/v1/feedback", admin = "/api/admin/feedback";
    const key = "dfb_" + randomBytes(32).toString("base64url");
    const header = "X-Drop-Feedback-Key";
    await api.get(route).set(header,key).expect(401);
    await writeFile(path.join(root,"read.sha256"),createHash("sha256").update(key).digest("hex"));
    await api.get(route).expect(401);
    await api.get(route).set(header,"gfb_" + key.slice(4)).expect(401);
    await api.get(route).set(header,"dfb_" + "x".repeat(43)).expect(401);
    await api.post(route).set(header,key).expect(405);
    await api.get(route+"?limit=101").set(header,key).expect(400);
    await api.get(admin).expect(401);
    await api.get(admin).set("Authorization","Bearer teacher").expect(403);
    await api.get(admin).set(header,key).expect(403);
    await api.post("/api/feedback").send({ message: " " }).expect(400);
    await api.post("/api/feedback").send({ message: "hello", author:"forged", done:true, page:"登录" }).expect(201);
    await api.post("/api/feedback").set("Authorization","Bearer teacher").send({message:"<b>text</b>",page:"private"}).expect(201);
    const owner = { Authorization: "Bearer owner" };
    const { items } = (await api.get(admin).set(owner).expect(200)).body;
    expect(items).toHaveLength(2);
    const guest = items.find((x:any)=>x.guest);
    expect(guest).toMatchObject({ author:"未登录访客", done:false, page:"登录" });
    expect(items.find((x:any)=>!x.guest)).toMatchObject({ author:"测试昵称",page:"其他页面" });
    const target = admin + "/" + guest.id;
    await api.patch(target).set(header,key).send({done:true}).expect(403);
    await api.patch(target).set("Authorization","Bearer teacher").send({done:true}).expect(403);
    await api.patch(target).set(owner).send({done:true}).expect(200);
    const first = (await api.get(route+"?limit=1").set(header,key).expect(200)).body;
    const second = (await api.get(route+"?before="+first.nextBefore).set(header,key).expect(200)).body;
    expect(second.nextBefore).toBeNull();
    const rows = [...first.items,...second.items];
    expect(rows.find(x=>x.guest).done).toBe(true);
    for (const item of rows) expect(Object.keys(item).sort()).toEqual(["createdAt","done","guest","id","message","page"]);
    await api.patch(target).set(owner).send({done:false}).expect(200);
  } finally { await rm(root,{ recursive:true,force:true }); }
});
