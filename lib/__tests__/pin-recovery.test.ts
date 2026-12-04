import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  changeOwnPin,
  getRecoveryStep,
  resetPasswordWithPin,
  resetStaffPassword,
  resetStaffPin,
  type RecoveryEvent,
  type RecoveryStore,
} from "@/lib/pin-recovery/flow";
import { emailKey, fakeStepFor, hashPin, verifyPin } from "@/lib/pin-recovery/pin";
import { evaluateLock } from "@/lib/pin-recovery/rate-limit";
import { pinField } from "@/lib/validations/pin";

type Fail = { emailKey: string; ip: string; scope: string; at: Date };

function makeStore(users: Record<string, { id: string; deactivated?: boolean }>) {
  const pins = new Map<string, string>();
  const failures: Fail[] = [];
  const events: { event: RecoveryEvent; userId: string | null; actorId: string | null }[] = [];
  const passwords = new Map<string, string>();
  let clock = new Date("2026-12-04T10:00:00Z");
  const store: RecoveryStore = {
    async findUserByEmail(email) {
      const u = users[email];
      return u ? { id: u.id, deactivated: Boolean(u.deactivated) } : null;
    },
    async getPinHash(id) {
      return pins.get(id) ?? null;
    },
    async insertPinIfAbsent(id, hash) {
      if (pins.has(id)) return false;
      pins.set(id, hash);
      return true;
    },
    async upsertPin(id, hash) {
      pins.set(id, hash);
    },
    async deletePin(id) {
      pins.delete(id);
    },
    async recordFailure({ emailKey: k, ip, scope }) {
      failures.push({ emailKey: k, ip, scope, at: new Date(clock) });
    },
    async listFailures({ emailKey: k, ip, since, scopes }) {
      return failures
        .filter((f) => f.emailKey === k && scopes.includes(f.scope as never) && (ip === null || f.ip === ip) && f.at >= since)
        .map((f) => f.at);
    },
    async clearFailures(k, scopes) {
      for (let i = failures.length - 1; i >= 0; i--) {
        if (failures[i].emailKey === k && scopes.includes(failures[i].scope as never)) failures.splice(i, 1);
      }
    },
    async logEvent({ event, userId, actorId }) {
      events.push({ event, userId, actorId });
    },
    async updatePassword(id, pw) {
      passwords.set(id, pw);
    },
  };
  return {
    store,
    pins,
    failures,
    events,
    passwords,
    deps: { store, now: () => clock },
    advance(ms: number) {
      clock = new Date(clock.getTime() + ms);
    },
  };
}

async function step(t: ReturnType<typeof makeStore>, email: string, ip = IP) {
  const r = await getRecoveryStep(t.deps, { email, ip });
  assert.equal(r.ok, true);
  return r.ok ? r.data.step : undefined;
}

const IP = "1.2.3.4";
const USERS = { "a@x.vn": { id: "u1" }, "off@x.vn": { id: "u2", deactivated: true } };

describe("băm / so PIN", () => {
  it("băm khác nhau mỗi lần (salt) và không chứa PIN rõ", async () => {
    const h1 = await hashPin("482913");
    const h2 = await hashPin("482913");
    assert.notEqual(h1, h2);
    assert.ok(!h1.includes("482913"));
  });
  it("so đúng/sai", async () => {
    const h = await hashPin("482913");
    assert.equal(await verifyPin("482913", h), true);
    assert.equal(await verifyPin("482914", h), false);
    assert.equal(await verifyPin("482913", "rac"), false);
  });
  it("pinField: đúng 6 số, chặn PIN dễ đoán", () => {
    assert.equal(pinField.safeParse("482913").success, true);
    for (const bad of ["12345", "1234567", "abcdef", "111111", "123456", "000000"]) {
      assert.equal(pinField.safeParse(bad).success, false, bad);
    }
  });
  it("emailKey chuẩn hoá và không lộ email", () => {
    assert.equal(emailKey(" A@X.vn "), emailKey("a@x.vn"));
    assert.ok(!emailKey("a@x.vn").includes("x.vn"));
  });
});

describe("giới hạn thử", () => {
  const now = new Date("2026-12-04T10:00:00Z");
  const ago = (min: number) => new Date(now.getTime() - min * 60_000);
  it("dưới ngưỡng thì không khoá", () => {
    assert.equal(evaluateLock([ago(1), ago(2), ago(3), ago(4)], now, 5).locked, false);
  });
  it("đủ 5 lần trong 15 phút thì khoá, còn lại tới 15 phút sau lần sai cuối", () => {
    const s = evaluateLock([ago(10), ago(9), ago(8), ago(7), ago(5)], now, 5);
    assert.equal(s.locked, true);
    if (s.locked) assert.equal(s.retryAfterMs, 10 * 60_000);
  });
  it("lần sai ngoài cửa sổ 15 phút không tính", () => {
    assert.equal(evaluateLock([ago(30), ago(29), ago(28), ago(20), ago(16)], now, 5).locked, false);
  });
});

describe("quên mật khẩu bằng PIN", () => {
  it("chưa có PIN → set_pin; có PIN → enter_pin; email lạ → đáp án giả ổn định", async () => {
    const t = makeStore(USERS);
    assert.equal(await step(t, "a@x.vn"), "set_pin");
    t.pins.set("u1", await hashPin("482913"));
    assert.equal(await step(t, "a@x.vn"), "enter_pin");
    const ghost = await step(t, "nobody@x.vn");
    assert.equal(ghost, fakeStepFor("nobody@x.vn"));
    assert.equal(await step(t, "nobody@x.vn"), ghost);
  });

  it("chưa có PIN: đặt PIN mới (2 lần) rồi đặt mật khẩu", async () => {
    const t = makeStore(USERS);
    const r = await resetPasswordWithPin(t.deps, {
      email: "a@x.vn", ip: IP, pin: "482913", confirmPin: "482913", password: "Matkhau1",
    });
    assert.equal(r.ok, true);
    assert.equal(t.passwords.get("u1"), "Matkhau1");
    assert.equal(await verifyPin("482913", t.pins.get("u1")!), true);
    assert.deepEqual(t.events.map((e) => e.event), ["pin_set", "password_reset"]);
  });

  it("chưa có PIN: PIN xác nhận lệch hoặc quá dễ đoán thì không đổi gì", async () => {
    const t = makeStore(USERS);
    const mismatch = await resetPasswordWithPin(t.deps, {
      email: "a@x.vn", ip: IP, pin: "482913", confirmPin: "482914", password: "Matkhau1",
    });
    const weak = await resetPasswordWithPin(t.deps, {
      email: "a@x.vn", ip: IP, pin: "111111", confirmPin: "111111", password: "Matkhau1",
    });
    assert.equal(mismatch.ok, false);
    assert.equal(weak.ok, false);
    assert.equal(t.pins.size, 0);
    assert.equal(t.passwords.size, 0);
  });

  it("đã có PIN: đúng PIN thì đặt được mật khẩu, PIN giữ nguyên", async () => {
    const t = makeStore(USERS);
    t.pins.set("u1", await hashPin("482913"));
    const before = t.pins.get("u1");
    const r = await resetPasswordWithPin(t.deps, {
      email: "a@x.vn", ip: IP, pin: "482913", password: "Matkhau2",
    });
    assert.equal(r.ok, true);
    assert.equal(t.passwords.get("u1"), "Matkhau2");
    assert.equal(t.pins.get("u1"), before);
  });

  it("đã có PIN: sai PIN không đổi mật khẩu và không nhận PIN mới ghi đè", async () => {
    const t = makeStore(USERS);
    t.pins.set("u1", await hashPin("482913"));
    const before = t.pins.get("u1");
    const r = await resetPasswordWithPin(t.deps, {
      email: "a@x.vn", ip: IP, pin: "999888", confirmPin: "999888", password: "Matkhau2",
    });
    assert.equal(r.ok, false);
    assert.equal(t.passwords.size, 0);
    assert.equal(t.pins.get("u1"), before);
  });

  it("5 lần sai thì khoá; lần thứ 6 dù đúng PIN vẫn bị chặn; hết 15 phút mở lại", async () => {
    const t = makeStore(USERS);
    t.pins.set("u1", await hashPin("482913"));
    const attempt = (pin: string) =>
      resetPasswordWithPin(t.deps, { email: "a@x.vn", ip: IP, pin, password: "Matkhau2" });
    for (let i = 0; i < 5; i++) {
      const r = await attempt("000001");
      assert.equal(r.ok, false);
    }
    assert.ok(t.events.some((e) => e.event === "locked"));
    const locked = await attempt("482913");
    assert.equal(locked.ok, false);
    if (!locked.ok) assert.equal(locked.code, "locked");
    assert.equal(t.passwords.size, 0);
    t.advance(15 * 60_000 + 1000);
    assert.equal((await attempt("482913")).ok, true);
  });

  it("đổi IP vẫn dính trần theo email", async () => {
    const t = makeStore(USERS);
    t.pins.set("u1", await hashPin("482913"));
    for (let i = 0; i < 20; i++) {
      await resetPasswordWithPin(t.deps, {
        email: "a@x.vn", ip: `9.9.9.${i}`, pin: "000001", password: "Matkhau2",
      });
    }
    const r = await resetPasswordWithPin(t.deps, {
      email: "a@x.vn", ip: "8.8.8.8", pin: "482913", password: "Matkhau2",
    });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.code, "locked");
    assert.ok(t.events.some((e) => e.event === "locked"), "trần theo email phải được ghi nhật ký");
  });

  it("email lạ và tài khoản vô hiệu hoá nhận đúng thông báo chung như sai PIN", async () => {
    const t = makeStore(USERS);
    t.pins.set("u1", await hashPin("482913"));
    const wrongPin = await resetPasswordWithPin(t.deps, {
      email: "a@x.vn", ip: IP, pin: "000001", confirmPin: "000001", password: "Matkhau2",
    });
    const ghost = await resetPasswordWithPin(t.deps, {
      email: "nobody@x.vn", ip: IP, pin: "000001", confirmPin: "000001", password: "Matkhau2",
    });
    const off = await resetPasswordWithPin(t.deps, {
      email: "off@x.vn", ip: IP, pin: "482913", confirmPin: "482913", password: "Matkhau2",
    });
    for (const r of [ghost, off]) {
      assert.equal(r.ok, false);
      if (!r.ok && !wrongPin.ok) assert.equal(r.error, wrongPin.error);
    }
    assert.equal(t.passwords.size, 0);
    assert.equal(t.pins.has("u2"), false);
  });

  it("đặt mật khẩu lỗi thì rút lại PIN vừa tạo", async () => {
    const t = makeStore(USERS);
    t.store.updatePassword = async () => {
      throw new Error("boom");
    };
    const r = await resetPasswordWithPin(t.deps, {
      email: "a@x.vn", ip: IP, pin: "482913", confirmPin: "482913", password: "Matkhau1",
    });
    assert.equal(r.ok, false);
    assert.equal(t.pins.size, 0);
  });

  it("nhật ký không chứa PIN hay mã băm", async () => {
    const t = makeStore(USERS);
    await resetPasswordWithPin(t.deps, {
      email: "a@x.vn", ip: IP, pin: "482913", confirmPin: "482913", password: "Matkhau1",
    });
    const dump = JSON.stringify([t.events, t.failures]);
    assert.ok(!dump.includes("482913"));
    assert.ok(!dump.includes(t.pins.get("u1")!));
  });
});

describe("đổi PIN khi đã đăng nhập", () => {
  it("đúng mật khẩu hiện tại thì đặt PIN (lần đầu = pin_set, sau đó = pin_changed)", async () => {
    const t = makeStore(USERS);
    const base = { userId: "u1", email: "a@x.vn", ip: IP, verifyPassword: async () => true };
    assert.equal((await changeOwnPin(t.deps, { ...base, newPin: "482913" })).ok, true);
    assert.equal((await changeOwnPin(t.deps, { ...base, newPin: "593024" })).ok, true);
    assert.equal(await verifyPin("593024", t.pins.get("u1")!), true);
    assert.deepEqual(t.events.map((e) => e.event), ["pin_set", "pin_changed"]);
  });
  it("sai mật khẩu hiện tại thì không đổi và bị đếm vào giới hạn", async () => {
    const t = makeStore(USERS);
    t.pins.set("u1", await hashPin("482913"));
    const before = t.pins.get("u1");
    const base = { userId: "u1", email: "a@x.vn", ip: IP, verifyPassword: async () => false };
    for (let i = 0; i < 5; i++) {
      assert.equal((await changeOwnPin(t.deps, { ...base, newPin: "593024" })).ok, false);
    }
    const r = await changeOwnPin(t.deps, { ...base, verifyPassword: async () => true, newPin: "593024" });
    assert.equal(r.ok, false);
    assert.equal(t.pins.get("u1"), before);
  });
});

describe("quản lý đặt lại", () => {
  it("TGĐ/Kỹ thuật xoá được PIN; lần quên kế tiếp quay về đặt PIN mới", async () => {
    const t = makeStore(USERS);
    t.pins.set("u1", await hashPin("482913"));
    const r = await resetStaffPin(t.deps, { actorId: "m1", actorRole: "technical", targetId: "u1", ip: IP });
    assert.equal(r.ok, true);
    assert.equal(t.pins.has("u1"), false);
    assert.equal(await step(t, "a@x.vn"), "set_pin");
    assert.deepEqual(t.events.at(-1), { event: "pin_reset_by_manager", userId: "u1", actorId: "m1" });
  });
  it("vai trò khác không được xoá PIN hay đặt mật khẩu", async () => {
    const t = makeStore(USERS);
    t.pins.set("u1", await hashPin("482913"));
    const pin = await resetStaffPin(t.deps, { actorId: "m2", actorRole: "hr", targetId: "u1", ip: IP });
    const pw = await resetStaffPassword(t.deps, {
      actorId: "m2", actorRole: "teaching_assistant", targetId: "u1", password: "Matkhau3", ip: IP,
    });
    assert.equal(pin.ok, false);
    assert.equal(pw.ok, false);
    assert.equal(t.pins.has("u1"), true);
    assert.equal(t.passwords.size, 0);
  });
  it("quản lý đặt mật khẩu tạm và ghi nhật ký", async () => {
    const t = makeStore(USERS);
    const r = await resetStaffPassword(t.deps, {
      actorId: "m1", actorRole: "ceo", targetId: "u1", password: "Matkhau3", ip: IP,
    });
    assert.equal(r.ok, true);
    assert.equal(t.passwords.get("u1"), "Matkhau3");
    assert.equal(t.events.at(-1)?.event, "password_reset_by_manager");
  });
});

describe("giới hạn bước 1 (nhập email) và đặt PIN lần đầu", () => {
  it("nhập email: 5 lần/15 phút theo email+IP, lần 6 bị khoá, hết 15 phút mở lại", async () => {
    const t = makeStore(USERS);
    for (let i = 0; i < 5; i++) assert.ok(await step(t, "a@x.vn"));
    const blocked = await getRecoveryStep(t.deps, { email: "a@x.vn", ip: IP });
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.code, "locked");
    assert.ok(t.events.some((e) => e.event === "locked"));
    // IP khác vẫn được (còn trong trần theo email)
    assert.ok(await step(t, "a@x.vn", "5.5.5.5"));
    t.advance(15 * 60_000 + 1000);
    assert.ok(await step(t, "a@x.vn"));
  });
  it("nhập email: áp cả cho email lạ (không phân biệt được)", async () => {
    const t = makeStore(USERS);
    for (let i = 0; i < 5; i++) await step(t, "nobody@x.vn");
    const r = await getRecoveryStep(t.deps, { email: "nobody@x.vn", ip: IP });
    assert.equal(r.ok === false && r.code, "locked");
  });
  it("nhập email: trần 20 lần/15 phút theo email dù đổi IP", async () => {
    const t = makeStore(USERS);
    for (let i = 0; i < 20; i++) await getRecoveryStep(t.deps, { email: "a@x.vn", ip: `7.7.7.${i}` });
    const r = await getRecoveryStep(t.deps, { email: "a@x.vn", ip: "8.8.8.8" });
    assert.equal(r.ok === false && r.code, "locked");
  });
  it("đặt PIN lần đầu: thử quá 5 lần/15 phút bị khoá (kể cả PIN hợp lệ)", async () => {
    const t = makeStore(USERS);
    for (let i = 0; i < 5; i++) {
      const r = await resetPasswordWithPin(t.deps, {
        email: "a@x.vn", ip: IP, pin: "482913", confirmPin: "000001", password: "Matkhau1",
      });
      assert.equal(r.ok, false); // PIN xác nhận lệch
    }
    const r = await resetPasswordWithPin(t.deps, {
      email: "a@x.vn", ip: IP, pin: "482913", confirmPin: "482913", password: "Matkhau1",
    });
    assert.equal(r.ok === false && r.code, "locked");
    assert.equal(t.pins.size, 0);
    assert.equal(t.passwords.size, 0);
    t.advance(15 * 60_000 + 1000);
    const again = await resetPasswordWithPin(t.deps, {
      email: "a@x.vn", ip: IP, pin: "482913", confirmPin: "482913", password: "Matkhau1",
    });
    assert.equal(again.ok, true);
  });
  it("đặt PIN lần đầu: email lạ ở chế độ set_pin cũng bị khoá như nhau", async () => {
    const t = makeStore(USERS);
    // chọn email lạ mà đáp án giả là set_pin
    let ghost = "g0@x.vn";
    for (let i = 0; fakeStepFor(ghost) !== "set_pin"; i++) ghost = `g${i}@x.vn`;
    for (let i = 0; i < 5; i++) {
      await resetPasswordWithPin(t.deps, { email: ghost, ip: IP, pin: "482913", confirmPin: "482913", password: "Matkhau1" });
    }
    const r = await resetPasswordWithPin(t.deps, { email: ghost, ip: IP, pin: "482913", confirmPin: "482913", password: "Matkhau1" });
    assert.equal(r.ok === false && r.code, "locked");
  });
});
