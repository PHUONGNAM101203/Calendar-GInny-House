import { supabaseAdmin } from "@/lib/supabase/admin";
import type { RecoveryStore } from "@/lib/pin-recovery/flow";
import type { Role } from "@/types";

// Bản thật của RecoveryStore: chỉ chạy ở server với service role. Các bảng
// password_recovery_* bị chặn hoàn toàn với anon/authenticated (migration 0098).
function must<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
}

export const supabaseRecoveryStore: RecoveryStore = {
  async findUserByEmail(email) {
    const rows = must(
      await supabaseAdmin.rpc("pin_recovery_find_user", { p_email: email }),
      "find user"
    ) as { user_id: string; deactivated: boolean }[] | null;
    const row = rows?.[0];
    return row ? { id: row.user_id, deactivated: row.deactivated } : null;
  },

  async getPinHash(userId) {
    const row = must(
      await supabaseAdmin.from("password_recovery_pins").select("pin_hash").eq("user_id", userId).maybeSingle(),
      "get pin"
    );
    return row?.pin_hash ?? null;
  },

  async getUserRole(userId) {
    const row = must(
      await supabaseAdmin.from("profiles").select("role").eq("id", userId).maybeSingle(),
      "get role"
    );
    return (row?.role as Role | undefined) ?? null;
  },

  async insertPinIfAbsent(userId, hash) {
    const { error } = await supabaseAdmin.from("password_recovery_pins").insert({ user_id: userId, pin_hash: hash });
    if (!error) return true;
    if (error.code === "23505") return false;
    throw new Error(`insert pin: ${error.message}`);
  },

  async upsertPin(userId, hash) {
    must(
      await supabaseAdmin
        .from("password_recovery_pins")
        .upsert({ user_id: userId, pin_hash: hash, updated_at: new Date().toISOString() }, { onConflict: "user_id" }),
      "upsert pin"
    );
  },

  async deletePin(userId) {
    must(await supabaseAdmin.from("password_recovery_pins").delete().eq("user_id", userId), "delete pin");
  },

  async recordFailure({ emailKey, ip, scope }) {
    must(
      await supabaseAdmin.from("password_recovery_attempts").insert({ email_key: emailKey, ip, scope }),
      "record attempt"
    );
  },

  async listFailures({ emailKey, ip, since, scopes }) {
    let query = supabaseAdmin
      .from("password_recovery_attempts")
      .select("created_at")
      .eq("email_key", emailKey)
      .in("scope", [...scopes])
      .gte("created_at", since.toISOString());
    if (ip !== null) query = query.eq("ip", ip);
    const rows = must(await query, "list attempts");
    return (rows ?? []).map((r) => new Date(r.created_at));
  },

  async clearFailures(emailKey, scopes) {
    must(
      await supabaseAdmin
        .from("password_recovery_attempts")
        .delete()
        .eq("email_key", emailKey)
        .in("scope", [...scopes]),
      "clear attempts"
    );
  },

  async logEvent({ event, userId, actorId, ip }) {
    must(
      await supabaseAdmin
        .from("password_recovery_events")
        .insert({ event, user_id: userId, actor_id: actorId, ip }),
      "log event"
    );
  },

  async updatePassword(userId, password) {
    const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, { password });
    if (error) throw new Error(`update password: ${error.message}`);
    // Đăng xuất mọi phiên cũ: kẻ đang giữ phiên bị lộ không còn làm mới được
    // token. (Access token đang sống hết hạn theo thời hạn JWT.) Lỗi ở bước
    // này không được làm hỏng việc đặt lại mật khẩu đã thành công.
    const revoke = await supabaseAdmin.rpc("pin_recovery_revoke_sessions", { p_user_id: userId });
    if (revoke.error) console.error("revoke sessions failed", revoke.error.message);
  },
};
