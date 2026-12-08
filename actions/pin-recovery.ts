"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { requireManager, requireProfile } from "@/lib/auth";
import { credentialRole } from "@/lib/ceo-grants";
import {
  changeOwnPin,
  getRecoveryStep,
  resetPasswordWithPin,
  resetStaffPassword,
  resetStaffPin,
} from "@/lib/pin-recovery/flow";
import { supabaseRecoveryStore } from "@/lib/pin-recovery/store-supabase";
import {
  changePinSchema,
  pinResetSchema,
  pinStepSchema,
  staffPasswordSchema,
} from "@/lib/validations/pin";
import type { ActionResult } from "@/types";

const deps = { store: supabaseRecoveryStore };
const GENERIC_ERROR = "Có lỗi xảy ra. Vui lòng thử lại sau.";

// IP người gọi cho bộ giới hạn thử. CHỈ tin x-real-ip: Caddy trên VPS ghi đè
// header này bằng địa chỉ kết nối thật (`header_up X-Real-IP {remote_host}`)
// nên client không giả được. Không đọc x-forwarded-for (client tự thêm được).
// Thiếu header thì dùng MỘT khoá cố định: mọi request như vậy dùng chung bộ
// đếm, không bao giờ được bỏ qua giới hạn.
const NO_IP_KEY = "no-ip";
async function clientIp(): Promise<string> {
  const h = await headers();
  return h.get("x-real-ip")?.trim() || NO_IP_KEY;
}

// Bước 1: email → hiện ô nhập PIN hay ô đặt PIN mới. Không bao giờ trả PIN
// hay mã băm; email lạ nhận đáp án giả ổn định (không lộ email có thật không).
export async function getRecoveryStepAction(
  input: unknown
): Promise<ActionResult<{ step: "enter_pin" | "set_pin" }>> {
  const parsed = pinStepSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Dữ liệu không hợp lệ" };
  }
  try {
    const result = await getRecoveryStep(deps, { email: parsed.data.email, ip: await clientIp() });
    return result.ok ? { ok: true, data: result.data } : { ok: false, error: result.error };
  } catch (error) {
    console.error("getRecoveryStepAction failed", error);
    return { ok: false, error: GENERIC_ERROR };
  }
}

// Bước 2: PIN (hoặc đặt PIN mới) + mật khẩu mới, một request duy nhất — không
// có trạng thái "đã qua bước PIN" nằm ở client để bị giả mạo.
export async function resetPasswordWithPinAction(input: unknown): Promise<ActionResult> {
  const parsed = pinResetSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Dữ liệu không hợp lệ" };
  }
  try {
    const result = await resetPasswordWithPin(deps, {
      email: parsed.data.email,
      ip: await clientIp(),
      pin: parsed.data.pin,
      confirmPin: parsed.data.confirm_pin,
      password: parsed.data.password,
    });
    return result.ok ? { ok: true, data: undefined } : { ok: false, error: result.error };
  } catch (error) {
    console.error("resetPasswordWithPinAction failed", error);
    return { ok: false, error: GENERIC_ERROR };
  }
}

// Đã đăng nhập: tự đặt/đổi PIN, phải nhập lại mật khẩu hiện tại.
export async function changePinAction(input: unknown): Promise<ActionResult> {
  const parsed = changePinSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Dữ liệu không hợp lệ" };
  }
  const profile = await requireProfile();
  try {
    const result = await changeOwnPin(deps, {
      userId: profile.id,
      email: profile.email,
      ip: await clientIp(),
      newPin: parsed.data.pin,
      // Client riêng, không gắn cookie: kiểm mật khẩu không được làm đổi phiên
      // đăng nhập hiện tại.
      verifyPassword: async () => {
        const client = createClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL!,
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
          { auth: { persistSession: false, autoRefreshToken: false } }
        );
        const { error } = await client.auth.signInWithPassword({
          email: profile.email,
          password: parsed.data.current_password,
        });
        return !error;
      },
    });
    return result.ok ? { ok: true, data: undefined } : { ok: false, error: result.error };
  } catch (error) {
    console.error("changePinAction failed", error);
    return { ok: false, error: GENERIC_ERROR };
  }
}

// Quản lý (cùng nhóm quyền với tạo liên kết đặt lại mật khẩu) xoá PIN của
// nhân viên; lần quên kế tiếp nhân viên tự đặt PIN mới.
export async function resetStaffPinAction(profileId: string): Promise<ActionResult> {
  if (!z.uuid().safeParse(profileId).success) {
    return { ok: false, error: "Dữ liệu không hợp lệ" };
  }
  const manager = await requireManager();
  try {
    const result = await resetStaffPin(deps, {
      actorId: manager.id,
      actorRole: credentialRole(manager),
      targetId: profileId,
      ip: await clientIp(),
    });
    return result.ok ? { ok: true, data: undefined } : { ok: false, error: result.error };
  } catch (error) {
    console.error("resetStaffPinAction failed", error);
    return { ok: false, error: GENERIC_ERROR };
  }
}

// Quản lý đặt mật khẩu tạm cho nhân viên (qua Admin API), nhân viên đăng nhập
// rồi tự đổi ở trang cá nhân.
export async function resetStaffPasswordAction(input: unknown): Promise<ActionResult> {
  const parsed = staffPasswordSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Dữ liệu không hợp lệ" };
  }
  const manager = await requireManager();
  try {
    const result = await resetStaffPassword(deps, {
      actorId: manager.id,
      actorRole: credentialRole(manager),
      targetId: parsed.data.profile_id,
      password: parsed.data.password,
      ip: await clientIp(),
    });
    return result.ok ? { ok: true, data: undefined } : { ok: false, error: result.error };
  } catch (error) {
    console.error("resetStaffPasswordAction failed", error);
    return { ok: false, error: GENERIC_ERROR };
  }
}
