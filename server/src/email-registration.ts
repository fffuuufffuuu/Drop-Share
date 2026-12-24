import { z } from "zod";
import { AuthError, cloudbaseRequest, cloudbaseSessionSchema, getCloudbaseUser } from "./cloudbase";

export const emailSchema = z.string().trim().toLowerCase().email().max(254);
// A login name is distinct from an existing Chinese display nickname.
export const loginUsernameSchema = z.string().trim().transform(value => value.replace(/[A-Z]/g, c => c.toLowerCase()))
  .pipe(z.string().regex(/^[a-z][0-9a-z_-]{5,24}$/, "用户名须为 6–25 位，以英文字母开头，仅支持小写英文字母、数字、下划线和短横线"));
export const passwordSchema = z.string().min(8).max(64).regex(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).+$/, "密码须为 8–64 位，包含大小写字母、数字和特殊字符");
export const phoneSchema = z.string().trim().transform(value => value.replace(/\s/g, "").replace(/^(1\d{10})$/, "+86$1")).pipe(z.string().regex(/^\+861[3-9]\d{9}$/));
export const registrationSchema = z.object({
  challenge: z.string().min(1).max(16384), code: z.string().regex(/^\d{6}$/),
  password: passwordSchema,
});
export const migrationSchema = registrationSchema.extend({ username: loginUsernameSchema });
export async function sendRegistrationCode(email: string, captchaToken?: string) {
  // CloudBase's email format (^[.0-9A-Za-z_-]{1,40}@[.0-9A-Za-z_-]{1,40}\.[A-Za-z]{1,10}$) does not
  // allow "+"; reject it here with a clear message instead of the generic upstream fallback.
  if (email.includes("+")) throw new AuthError("本站无法向含有“+”号的邮箱发送验证码，请改用不含“+”号的邮箱。", 400);
  // CloudBase now rejects target "NON_USER" (HTTP 400 invalid_argument, error_code 3:
  // "invalid value for enum type"). "ANY" is accepted; an already registered email is
  // still refused below because the response reports is_user.
  const payload = { email, target: "ANY" };
  const result = z.object({ verification_id: z.string().min(1), expires_in: z.number().positive(), is_user: z.boolean().optional() }).parse(
    await cloudbaseRequest("/verification", payload, undefined, captchaToken),
  );
  if (result.is_user) throw new AuthError("该邮箱已注册，请使用密码登录", 409);
  return { verificationId: result.verification_id, expiresIn: Math.min(result.expires_in, 600) };
}
export async function registerVerifiedEmail(email: string, verificationId: string, input: z.infer<typeof registrationSchema> & { username?: string }) {
  const verification = z.object({ verification_token: z.string().min(1) }).parse(await cloudbaseRequest("/verification/verify", { verification_id: verificationId, verification_code: input.code }));
  const session = cloudbaseSessionSchema.parse(await cloudbaseRequest("/signup", { email, ...(input.username ? { username: input.username } : {}), password: input.password, verification_token: verification.verification_token }));
  const profile = await getCloudbaseUser(session.access_token);
  if (profile.sub !== session.sub || profile.email?.toLowerCase() !== email || (input.username && profile.username !== input.username)) throw new AuthError("注册身份未确认，请联系管理员核实", 401);
  return { session, profile };
}
