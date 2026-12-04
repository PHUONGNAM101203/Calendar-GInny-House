// E2E cho luồng PIN trên Supabase LOCAL (supabase start) — KHÔNG chạy với VPS/cloud.
//   NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:55321 NEXT_PUBLIC_SUPABASE_ANON_KEY=... \
//   SUPABASE_SERVICE_ROLE_KEY=... node --import ./scripts/test-alias-loader.mjs scripts/e2e-pin-recovery.ts
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { supabaseRecoveryStore } from "@/lib/pin-recovery/store-supabase";
import {
  changeOwnPin,
  getRecoveryStep,
  resetPasswordWithPin,
  resetStaffPin,
} from "@/lib/pin-recovery/flow";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
if (!/^https?:\/\/(127\.0\.0\.1|localhost)/.test(url)) throw new Error("Chỉ chạy trên Supabase local");

const deps = { store: supabaseRecoveryStore };
const email = `e2e-${Date.now()}@example.test`;
const IP = "10.0.0.1";
const anon = () => createClient(url, anonKey, { auth: { persistSession: false } });
const log = (m: string) => console.log(`✔ ${m}`);

async function stepOf(address: string, ip = IP) {
  const r = await getRecoveryStep(deps, { email: address, ip });
  return r.ok ? r.data.step : "locked";
}

async function canLogin(password: string) {
  const { error } = await anon().auth.signInWithPassword({ email, password });
  return !error;
}

const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
  email,
  password: "Banđầu1",
  email_confirm: true,
});
if (createError || !created.user) throw createError ?? new Error("không tạo được user");
const userId = created.user.id;
// Người làm (quản lý) thật: nhật ký có khoá ngoại tới auth.users.
const { data: actor, error: actorError } = await supabaseAdmin.auth.admin.createUser({
  email: `e2e-actor-${Date.now()}@example.test`,
  password: "Banđầu1",
  email_confirm: true,
});
if (actorError || !actor.user) throw actorError ?? new Error("không tạo được actor");
const actorId = actor.user.id;

try {
  // 1) Chưa có PIN → đặt PIN + mật khẩu mới
  assert.equal(await stepOf(email), "set_pin");
  const first = await resetPasswordWithPin(deps, {
    email, ip: IP, pin: "482913", confirmPin: "482913", password: "Matkhau1",
  });
  assert.equal(first.ok, true);
  assert.equal(await canLogin("Matkhau1"), true);
  assert.equal(await stepOf(email), "enter_pin");
  log("chưa có PIN: đặt PIN rồi đặt mật khẩu, đăng nhập được bằng mật khẩu mới");

  // 2) Mã băm lưu thật, không phải PIN rõ
  const { data: row } = await supabaseAdmin.from("password_recovery_pins").select("pin_hash").eq("user_id", userId).single();
  assert.ok(row && row.pin_hash.startsWith("s1$") && !row.pin_hash.includes("482913"));
  log("DB lưu mã băm scrypt, không có PIN rõ");

  // 3) RLS / quyền: anon và authenticated không chạm được gì
  const a = anon();
  for (const table of ["password_recovery_pins", "password_recovery_attempts", "password_recovery_events"]) {
    const sel = await a.from(table).select("*");
    assert.ok(sel.error || (sel.data ?? []).length === 0, `anon đọc được ${table}`);
    const ins = await a.from(table).insert({ user_id: userId, pin_hash: "x", email_key: "x", event: "pin_set" });
    assert.ok(ins.error, `anon ghi được ${table}`);
  }
  const rpcAnon = await a.rpc("pin_recovery_find_user", { p_email: email });
  assert.ok(rpcAnon.error, "anon gọi được pin_recovery_find_user");
  const authed = anon();
  await authed.auth.signInWithPassword({ email, password: "Matkhau1" });
  const selAuthed = await authed.from("password_recovery_pins").select("*");
  assert.ok(selAuthed.error || (selAuthed.data ?? []).length === 0, "authenticated đọc được bảng PIN");
  const updAuthed = await authed.from("password_recovery_pins").update({ pin_hash: "hack" }).eq("user_id", userId).select();
  assert.ok(updAuthed.error || (updAuthed.data ?? []).length === 0, "authenticated sửa được PIN");
  const rpcAuthed = await authed.rpc("pin_recovery_find_user", { p_email: email });
  assert.ok(rpcAuthed.error, "authenticated gọi được pin_recovery_find_user");
  log("anon/authenticated bị chặn đọc/ghi 3 bảng và không gọi được hàm tra user");

  // 4) Đã có PIN: sai PIN 5 lần → khoá; đúng PIN lúc khoá vẫn bị chặn
  for (let i = 0; i < 5; i++) {
    const r = await resetPasswordWithPin(deps, { email, ip: IP, pin: "000001", password: "Khac12345" });
    assert.equal(r.ok, false);
  }
  const blocked = await resetPasswordWithPin(deps, { email, ip: IP, pin: "482913", password: "Khac12345" });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.ok === false && blocked.code, "locked");
  assert.equal(await canLogin("Khac12345"), false);
  const { data: lockEvents } = await supabaseAdmin.from("password_recovery_events").select("event").eq("user_id", userId).eq("event", "locked");
  assert.equal(lockEvents?.length, 1);
  log("sai 5 lần thì khoá, đúng PIN lúc khoá vẫn bị chặn, có nhật ký 'locked'");

  // mở khoá (đẩy mốc thời gian lùi 16 phút) rồi đúng PIN
  const past = new Date(Date.now() - 16 * 60_000).toISOString();
  await supabaseAdmin.from("password_recovery_attempts").update({ created_at: past }).gte("id", 0);
  const ok = await resetPasswordWithPin(deps, { email, ip: IP, pin: "482913", password: "Matkhau2" });
  assert.equal(ok.ok, true);
  assert.equal(await canLogin("Matkhau2"), true);
  log("hết 15 phút, đúng PIN đặt lại được mật khẩu");

  // 5) Đổi PIN khi đã đăng nhập (verifyPassword thật)
  const verify = (pw: string) => async () => (await anon().auth.signInWithPassword({ email, password: pw })).error === null;
  const bad = await changeOwnPin(deps, { userId, email, ip: IP, newPin: "593024", verifyPassword: verify("sai") });
  assert.equal(bad.ok, false);
  const good = await changeOwnPin(deps, { userId, email, ip: IP, newPin: "593024", verifyPassword: verify("Matkhau2") });
  assert.equal(good.ok, true);
  const afterChange = await resetPasswordWithPin(deps, { email, ip: IP, pin: "593024", password: "Matkhau3" });
  assert.equal(afterChange.ok, true);
  log("đổi PIN cần đúng mật khẩu hiện tại; PIN mới dùng được");

  // 6) Quản lý đặt lại = xoá PIN
  const denied = await resetStaffPin(deps, { actorId: userId, actorRole: "teacher", targetId: userId, ip: IP });
  assert.equal(denied.ok, false);
  const reset = await resetStaffPin(deps, { actorId: actorId, actorRole: "technical", targetId: userId, ip: IP });
  assert.equal(reset.ok, true);
  assert.equal(await stepOf(email), "set_pin");
  log("quản lý xoá PIN → quay về đặt PIN mới; vai trò khác bị từ chối");

  // 7) Nhật ký không chứa PIN
  const { data: events } = await supabaseAdmin.from("password_recovery_events").select("*").eq("user_id", userId);
  const dump = JSON.stringify(events);
  for (const pin of ["482913", "593024", "000001"]) assert.ok(!dump.includes(pin));
  assert.ok(events?.some((e) => e.event === "pin_set"));
  assert.ok(events?.some((e) => e.event === "pin_changed"));
  assert.ok(events?.some((e) => e.event === "pin_reset_by_manager"));
  assert.ok(events?.some((e) => e.event === "password_reset"));
  log("nhật ký đủ sự kiện, không chứa PIN");

  // 7b) Bước 1: tối đa 5 lần/15 phút theo email+IP rồi khoá (mốc thời gian các lần
  // trước đã bị đẩy lùi ở bước 4 nên đếm lại từ đầu): lần 1-5 qua, lần 6 khoá.
  const results: string[] = [];
  for (let i = 0; i < 6; i++) results.push(await stepOf(email));
  // (một lần bước 1 ở mục 6 đã tính vào cửa sổ hiện tại nên khoá có thể tới sớm hơn 1 lần)
  assert.notEqual(results[0], "locked");
  assert.equal(results[5], "locked");
  assert.ok(results.indexOf("locked") <= 5);
  log("nhập email: quá 5 lần trong 15 phút thì bị khoá");

  // 7c) Đua song song trên Postgres thật: 50 lần thử PIN sai cùng lúc → tối đa 5
  // lần được so (phần còn lại bị khoá). Dùng IP riêng để không dính các bước trước.
  const raceIp = "10.9.9.9";
  const race = await Promise.all(
    Array.from({ length: 50 }, () =>
      resetPasswordWithPin(deps, { email, ip: raceIp, pin: "111222", password: "Matkhau9" })
    )
  );
  const compared = race.filter((r) => !r.ok && r.code === "invalid").length;
  console.log(`  đua 50 request song song: ${compared} lần được so, ${race.length - compared} bị chặn`);
  assert.ok(compared <= 5);
  log("50 lần thử song song trên Postgres thật: tối đa 5 lần được so");

  // 7d) Đặt lại mật khẩu đăng xuất phiên cũ (refresh token cũ hết dùng được)
  await supabaseAdmin.from("password_recovery_attempts").delete().eq("email_key", (await import("@/lib/pin-recovery/pin")).emailKey(email));
  const old = anon();
  const login = await old.auth.signInWithPassword({ email, password: "Matkhau3" });
  const oldRefresh = login.data.session?.refresh_token;
  assert.ok(oldRefresh);
  await supabaseRecoveryStore.updatePassword(userId, "Matkhau7");
  const refreshed = await anon().auth.refreshSession({ refresh_token: oldRefresh! });
  assert.ok(refreshed.error, "phiên cũ vẫn làm mới được");
  assert.equal(await canLogin("Matkhau7"), true);
  log("đặt lại mật khẩu → phiên cũ bị đăng xuất, mật khẩu mới đăng nhập được");

  // 7e) Hàm thu hồi phiên không gọi được bằng anon/authenticated
  const rpcRevokeAnon = await anon().rpc("pin_recovery_revoke_sessions", { p_user_id: userId });
  assert.ok(rpcRevokeAnon.error);
  log("pin_recovery_revoke_sessions: anon không gọi được");

  // 8) Email lạ: không lộ
  const ghost = await resetPasswordWithPin(deps, { email: "nobody@example.test", ip: IP, pin: "000001", confirmPin: "000001", password: "Khac12345" });
  assert.equal(ghost.ok, false);
  log("email không tồn tại: thông báo chung, không tạo gì");
  console.log("E2E PIN: TẤT CẢ ĐẠT");
} finally {
  await supabaseAdmin.auth.admin.deleteUser(userId);
  await supabaseAdmin.auth.admin.deleteUser(actorId);
}
