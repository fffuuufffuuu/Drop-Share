import { z } from "zod";
import { AuthError, cloudbaseRequest } from "./cloudbase";

export const resetCodeSchema = z.object({ email: z.string().trim().toLowerCase().email().max(254), captchaToken: z.string().min(1).max(8192).optional() });

// CloudBase's documented password-recovery flow (also used by the official SDK's resetPasswordForEmail):
// 1. POST /verification { email, target: "USER", usage: "recovery" } -> verification_id
// 2. POST /verification/verify { verification_id, verification_code } -> verification_token
// 3. POST /reset { email, new_password, verification_token }
export async function sendPasswordResetCode(email: string, captchaToken?: string) {
  // Same CloudBase email-format limit as registration: "+" is not allowed.
  if (email.includes("+")) throw new AuthError("本站无法向含有“+”号的邮箱发送验证码，请改用不含“+”号的邮箱。", 400);
  let result: { verification_id: string; expires_in: number; is_user?: boolean };
  try {
    result = z.object({ verification_id: z.string().min(1), expires_in: z.number().positive(), is_user: z.boolean().optional() }).parse(
      await cloudbaseRequest("/verification", { email, target: "USER", usage: "recovery" }, undefined, captchaToken),
    );
  } catch (error) {
    if (error instanceof AuthError && error.code && /not_found|not_exist/.test(error.code)) throw new AuthError("该邮箱尚未注册，请先注册", 404);
    throw error;
  }
  if (result.is_user === false) throw new AuthError("该邮箱尚未注册，请先注册", 404);
  return { verificationId: result.verification_id, expiresIn: Math.min(result.expires_in, 600) };
}

export async function resetPasswordWithCode(email: string, verificationId: string, code: string, password: string) {
  const verification = z.object({ verification_token: z.string().min(1) }).parse(
    await cloudbaseRequest("/verification/verify", { verification_id: verificationId, verification_code: code }),
  );
  await cloudbaseRequest("/reset", { email, new_password: password, verification_token: verification.verification_token });
}
