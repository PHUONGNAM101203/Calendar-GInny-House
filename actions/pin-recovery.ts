"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { requireManager, requireProfile } from "@/lib/auth";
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

// IP người gọi cho bộ giới hạn thử. Ưu tiên x-real-ip (nginx đặt bằng
// `proxy_set_header X-Real-IP $remote_addr` nên client không giả được); chỉ khi
// không có mới lấy phần tử đầu của x-forwarded-for — header này giả được nếu
// proxy chỉ NỐI THÊM vào. Vì thế còn có trần riêng theo email
// (lib/pin-recovery/rate-limit.ts). Cần kiểm cấu hình proxy khi deploy.
async function clientIp(): Promise<string> {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return h.get("x-real-ip")?.trim() || forwarded || "unknown";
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
      actorRole: manager.role,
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
      actorRole: manager.role,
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
