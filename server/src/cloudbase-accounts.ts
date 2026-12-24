import { randomBytes } from "node:crypto";
import { profileAvatar, syncAvatar } from "./avatar-profile";
import { z } from "zod";
import { config } from "./config";
import { prisma } from "./db";
import { AuthError } from "./cloudbase";

export type AccountOptions = { username?: string; legacyUsername?: string; legacyPassword?: string };
export async function resolveCloudbaseAccount(profile: { sub: string; email?: string; picture?: string | null }, options: AccountOptions = {}) {
  const identity = { cloudbaseEnvId: config.cloudbaseEnvId, cloudbaseSubject: profile.sub };
  const existing = await prisma.user.findUnique({ where: { cloudbaseEnvId_cloudbaseSubject: identity } });
  if(existing && (existing.cloudbaseSubject!==profile.sub || existing.cloudbaseEnvId!==config.cloudbaseEnvId)) throw new AuthError("认证身份不匹配",401);
  if (options.legacyUsername) {
    const legacy = await prisma.user.findUnique({ where: { username: options.legacyUsername } });
    const { compare } = await import("bcryptjs");
    // Compare against a fixed valid hash even when the user is missing, to avoid a fast lookup oracle.
    const hash = legacy?.passwordHash ?? "$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy";
    const valid = await compare(options.legacyPassword ?? "", hash);
    if (!legacy?.passwordHash || !valid) throw new AuthError("原用户名或密码错误");
    if (existing) {
      if (existing.id !== legacy.id) throw new AuthError("该登录身份已关联其他账号", 409);
      return syncAvatar(existing, profile);
    }
    if (legacy.cloudbaseSubject || legacy.cloudbaseEnvId) throw new AuthError("原账号已绑定登录身份", 409);
    const updated = await prisma.user.updateMany({ where: { id: legacy.id, cloudbaseSubject: null, cloudbaseEnvId: null }, data: identity });
    if (updated.count !== 1) throw new AuthError("账号绑定状态已变化，请重新登录", 409);
    const bound = await prisma.user.findUnique({ where: { id: legacy.id } });
    if (!bound) throw new AuthError("账号不存在", 401);
    return syncAvatar(bound, profile);
  }
  if (existing) return syncAvatar(existing, profile);
  if (options.username === undefined && profile.email) {
    // Only the provider subject identifies an account. A duplicate nickname never links accounts.
    const prefix = profile.email.split("@")[0].trim().toLowerCase().slice(0, 32);
    const base = prefix.length >= 2 ? prefix : prefix + "_1";
    for (let attempt = 0; attempt < 5; attempt++) {
      const username = attempt === 0 ? base : base.slice(0, 25) + "_" + randomBytes(3).toString("hex");
      try {
        return await prisma.user.create({ data: { username, passwordHash: null, role: "USER", avatarUrl: profileAvatar(profile), ...identity } });
      } catch (error) {
        if ((error as { code?: string })?.code !== "P2002") throw error;
        const concurrent = await prisma.user.findUnique({ where: { cloudbaseEnvId_cloudbaseSubject: identity } });
        if (concurrent) return syncAvatar(concurrent, profile);
      }
    }
    throw new AuthError("暂时无法设置默认昵称，请稍后再试", 409);
  }
  const parsedUsername = z.string().trim().min(2).max(32).regex(/^[^\p{Cc}]+$/u).safeParse(options.username);
  if (!parsedUsername.success) throw new AuthError("账号缺少邮箱，请关联旧账号或联系管理员", 400, "username_required");
  const username = parsedUsername.data;
  if (await prisma.user.findUnique({ where: { username } })) throw new AuthError("昵称已被使用，请换一个", 409);
  return prisma.user.create({ data: { username, passwordHash: null, role: "USER", avatarUrl: profileAvatar(profile), ...identity } });
}
