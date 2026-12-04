import { burnVerifyCost, emailKey, fakeStepFor, hashPin, verifyPin } from "@/lib/pin-recovery/pin";
import {
  EMAIL_LOCK_MS,
  EMAIL_WINDOW_MS,
  MAX_FAILURES_PER_EMAIL,
  MAX_FAILURES_PER_EMAIL_IP,
  WINDOW_MS,
  evaluateLock,
} from "@/lib/pin-recovery/rate-limit";
import { pinField } from "@/lib/validations/pin";
import { canResetStaffTarget } from "@/lib/roles";
import type { Role } from "@/types";

// recover: thử PIN SAI ở luồng quên mật khẩu. step: mỗi lần nhập email ở bước 1.
// set_pin: mỗi lần thử đặt PIN lần đầu. change_pin: thử mật khẩu khi ĐÃ đăng
// nhập và đổi PIN. Bốn nhóm đếm riêng: người ngoài chỉ chạm được ba nhóm đầu
// nên không bao giờ làm khoá được việc đổi PIN của chủ tài khoản đang đăng nhập.
export type AttemptScope = "recover" | "change_pin" | "step" | "set_pin";
const PIN_SCOPES: readonly AttemptScope[] = ["recover"];
const CHANGE_PIN_SCOPES: readonly AttemptScope[] = ["change_pin"];
const STEP_SCOPES: readonly AttemptScope[] = ["step"];
const SET_PIN_SCOPES: readonly AttemptScope[] = ["set_pin"];

export type RecoveryEvent =
  | "pin_set"
  | "pin_changed"
  | "pin_reset_by_manager"
  | "password_reset"
  | "password_reset_by_manager"
  | "locked";

// Mọi thứ chạm DB/Auth đi qua giao diện này: bản thật dùng service role
// (store-supabase.ts), test đơn vị dùng bản trong bộ nhớ.
export interface RecoveryStore {
  findUserByEmail(email: string): Promise<{ id: string; deactivated: boolean } | null>;
  getPinHash(userId: string): Promise<string | null>;
  /** Vai trò chính của người bị đặt lại (null nếu không có hồ sơ). */
  getUserRole(userId: string): Promise<Role | null>;
  /** true nếu đã tạo; false nếu user đã có PIN (không ghi đè). */
  insertPinIfAbsent(userId: string, hash: string): Promise<boolean>;
  upsertPin(userId: string, hash: string): Promise<void>;
  deletePin(userId: string): Promise<void>;
  recordFailure(input: { emailKey: string; ip: string; scope: AttemptScope }): Promise<void>;
  listFailures(input: {
    emailKey: string;
    ip: string | null;
    since: Date;
    scopes: readonly AttemptScope[];
  }): Promise<Date[]>;
  clearFailures(emailKey: string, scopes: readonly AttemptScope[]): Promise<void>;
  logEvent(input: { event: RecoveryEvent; userId: string | null; actorId: string | null; ip: string }): Promise<void>;
  updatePassword(userId: string, password: string): Promise<void>;
}

export type FlowResult<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; code: "invalid" | "locked" | "forbidden" | "server"; error: string };

const DUMMY_USER_ID = "00000000-0000-0000-0000-000000000000";
const GENERIC_FAIL = "Email hoặc mã PIN không đúng.";
const LOCKED_MSG = "Bạn đã thử sai quá nhiều lần. Vui lòng thử lại sau 15 phút.";

const fail = (code: "invalid" | "locked" | "forbidden" | "server", error: string): FlowResult<never> => ({
  ok: false,
  code,
  error,
});

type Deps = { store: RecoveryStore; now?: () => Date };
const nowOf = (d: Deps) => (d.now ? d.now() : new Date());

// Theo email+IP: cửa sổ 15 phút. Theo email: cửa sổ ngắn hơn (EMAIL_WINDOW_MS).
function listBoth(
  store: RecoveryStore,
  key: string,
  ip: string,
  now: Date,
  scopes: readonly AttemptScope[]
): Promise<[Date[], Date[]]> {
  return Promise.all([
    store.listFailures({ emailKey: key, ip, since: new Date(now.getTime() - WINDOW_MS), scopes }),
    store.listFailures({ emailKey: key, ip: null, since: new Date(now.getTime() - EMAIL_WINDOW_MS), scopes }),
  ]);
}

async function isLocked(
  store: RecoveryStore,
  key: string,
  ip: string,
  now: Date,
  extra: number,
  scopes: readonly AttemptScope[] = PIN_SCOPES
): Promise<boolean> {
  const [byPair, byEmail] = await listBoth(store, key, ip, now, scopes);
  // extra = số lần sai VỪA ghi (kiểm sau khi ghi): chỉ cho phép đúng ngưỡng,
  // không cho vượt kể cả khi nhiều request chạy song song.
  const pair = evaluateLock(byPair, now, MAX_FAILURES_PER_EMAIL_IP + extra);
  const email = evaluateLock(byEmail, now, MAX_FAILURES_PER_EMAIL + extra, EMAIL_WINDOW_MS, EMAIL_LOCK_MS);
  return pair.locked || email.locked;
}

// Ghi "locked" đúng lúc một trong hai trần vừa chạm (email+IP hoặc cả email).
async function logLockIfTripped(
  store: RecoveryStore,
  key: string,
  ip: string,
  now: Date,
  userId: string | null,
  actorId: string | null,
  scopes: readonly AttemptScope[] = PIN_SCOPES
): Promise<void> {
  const [byPair, byEmail] = await listBoth(store, key, ip, now, scopes);
  if (byPair.length === MAX_FAILURES_PER_EMAIL_IP || byEmail.length === MAX_FAILURES_PER_EMAIL) {
    await store.logEvent({ event: "locked", userId, actorId, ip });
  }
}

// Ghi lần thử TRƯỚC rồi đếm lại: tối đa 5 lần/15 phút theo email+IP (và 20 theo
// email) lọt qua cổng, kể cả khi nhiều request chạy song song. Trả true nếu
// bị khoá. Dùng cho các bước mà "thử" tự nó đã là thứ cần giới hạn (nhập
// email, đặt PIN lần đầu) chứ không chỉ lần sai.
async function throttled(
  deps: Deps,
  key: string,
  ip: string,
  scope: "step" | "set_pin",
  userId: string | null
): Promise<boolean> {
  const { store } = deps;
  const now = nowOf(deps);
  const scopes = scope === "step" ? STEP_SCOPES : SET_PIN_SCOPES;
  if (await isLocked(store, key, ip, now, 0, scopes)) return true;
  await store.recordFailure({ emailKey: key, ip, scope });
  if (await isLocked(store, key, ip, now, 1, scopes)) return true;
  // Lần thứ 5 vẫn được xử lý nhưng là lần cuối: ghi nhật ký khoá ngay.
  await logLockIfTripped(store, key, ip, now, userId, null, scopes);
  return false;
}

// Bước 1 của "Quên mật khẩu": cho giao diện biết hiện ô nhập PIN hay ô đặt PIN
// mới. Email không tồn tại / bị vô hiệu hoá trả về một đáp án giả ổn định để
// không dùng được làm công cụ dò email. Mỗi lần gọi bị giới hạn 5/15 phút theo
// email+IP, vì đây là chỗ dễ bị dùng để dò email nhất.
export async function getRecoveryStep(
  deps: Deps,
  input: { email: string; ip: string }
): Promise<FlowResult<{ step: "enter_pin" | "set_pin" }>> {
  const key = emailKey(input.email);
  if (await throttled(deps, key, input.ip, "step", null)) return fail("locked", LOCKED_MSG);
  const user = await deps.store.findUserByEmail(input.email);
  if (!user || user.deactivated) {
    // Cùng số lần gọi DB như nhánh user thật để thời gian không phân biệt được.
    await deps.store.getPinHash(DUMMY_USER_ID);
    return { ok: true, data: { step: fakeStepFor(input.email) } };
  }
  const hash = await deps.store.getPinHash(user.id);
  return { ok: true, data: { step: hash ? "enter_pin" : "set_pin" } };
}

export async function resetPasswordWithPin(
  deps: Deps,
  input: { email: string; ip: string; pin: string; confirmPin?: string; password: string }
): Promise<FlowResult> {
  const { store } = deps;
  const now = nowOf(deps);
  const key = emailKey(input.email);

  // Khoá trước khi chạm vào PIN. Trả đúng một thông báo khoá cho mọi email.
  if (await isLocked(store, key, input.ip, now, 0)) return fail("locked", LOCKED_MSG);

  const user = await store.findUserByEmail(input.email);
  const usable = user && !user.deactivated ? user : null;
  const storedHash = await store.getPinHash(usable ? usable.id : DUMMY_USER_ID).then((h) => (usable ? h : null));

  // Chế độ "đặt PIN mới" áp cho cả email giả (cùng đáp án với getRecoveryStep),
  // để lỗi "PIN quá dễ đoán / không khớp" hiện giống hệt nhau dù email có thật
  // hay không.
  const settingNewPin = usable ? !storedHash : fakeStepFor(input.email) === "set_pin";
  if (settingNewPin) {
    // Đặt PIN lần đầu cũng giới hạn 5/15 phút theo email+IP — kể cả với email
    // giả, để không phân biệt được.
    if (await throttled(deps, key, input.ip, "set_pin", usable?.id ?? null)) {
      return fail("locked", LOCKED_MSG);
    }
    const pinCheck = pinField.safeParse(input.pin);
    if (!pinCheck.success) return fail("invalid", pinCheck.error.issues[0]?.message ?? "PIN không hợp lệ");
    if (input.pin !== input.confirmPin) return fail("invalid", "PIN xác nhận không khớp");
  }

  // Chưa có PIN (Q242 B): chỉ cần đúng email → đặt PIN mới (nhập 2 lần).
  if (usable && !storedHash) {
    const created = await store.insertPinIfAbsent(usable.id, await hashPin(input.pin));
    if (created) {
      try {
        await store.updatePassword(usable.id, input.password);
      } catch {
        // Đặt mật khẩu lỗi thì rút lại PIN vừa tạo: không để lại một PIN mà
        // chủ tài khoản chưa hề biết là đã được đặt.
        await store.deletePin(usable.id);
        return fail("server", "Không đặt lại được mật khẩu. Vui lòng thử lại.");
      }
      await store.logEvent({ event: "pin_set", userId: usable.id, actorId: null, ip: input.ip });
      await store.logEvent({ event: "password_reset", userId: usable.id, actorId: null, ip: input.ip });
      await store.clearFailures(key, PIN_SCOPES);
      return { ok: true, data: undefined };
    }
    // Có người vừa đặt PIN trước trong lúc ta chạy → rơi xuống nhánh kiểm PIN.
    return verifyAndReset(deps, key, input, usable.id, await store.getPinHash(usable.id), now);
  }

  return verifyAndReset(deps, key, input, usable?.id ?? null, storedHash, now);
}

async function verifyAndReset(
  deps: Deps,
  key: string,
  input: { email: string; ip: string; pin: string; password: string },
  userId: string | null,
  storedHash: string | null,
  now: Date
): Promise<FlowResult> {
  const { store } = deps;

  // Ghi lần thử TRƯỚC khi so, rồi đếm lại: chỉ tối đa 5 lần so được qua cửa,
  // dù có gửi hàng loạt request cùng lúc.
  await store.recordFailure({ emailKey: key, ip: input.ip, scope: "recover" });
  if (await isLocked(store, key, input.ip, now, 1)) {
    return fail("locked", LOCKED_MSG);
  }

  const valid = userId && storedHash ? await verifyPin(input.pin, storedHash) : false;
  if (!userId || !storedHash) await burnVerifyCost(input.pin);

  if (!valid || !userId) {
    await logLockIfTripped(store, key, input.ip, now, userId, null);
    return fail("invalid", GENERIC_FAIL);
  }

  try {
    await store.updatePassword(userId, input.password);
  } catch {
    return fail("server", "Không đặt lại được mật khẩu. Vui lòng thử lại.");
  }
  await store.logEvent({ event: "password_reset", userId, actorId: null, ip: input.ip });
  await store.clearFailures(key, PIN_SCOPES);
  return { ok: true, data: undefined };
}

// Đã đăng nhập: tự đặt/đổi PIN, bắt buộc nhập lại mật khẩu hiện tại. Sai mật
// khẩu cũng đếm vào cùng bộ giới hạn để không ai dùng form này dò mật khẩu.
export async function changeOwnPin(
  deps: Deps,
  input: {
    userId: string;
    email: string;
    ip: string;
    newPin: string;
    verifyPassword: () => Promise<boolean>;
  }
): Promise<FlowResult> {
  const { store } = deps;
  const now = nowOf(deps);
  const key = emailKey(input.email);

  // Chỉ đếm nhóm change_pin: lần sai của người ngoài ở luồng quên mật khẩu
  // không được khoá việc đổi PIN của chủ tài khoản đang đăng nhập.
  if (await isLocked(store, key, input.ip, now, 0, CHANGE_PIN_SCOPES)) return fail("locked", LOCKED_MSG);

  await store.recordFailure({ emailKey: key, ip: input.ip, scope: "change_pin" });
  if (await isLocked(store, key, input.ip, now, 1, CHANGE_PIN_SCOPES)) return fail("locked", LOCKED_MSG);

  if (!(await input.verifyPassword())) {
    await logLockIfTripped(store, key, input.ip, now, input.userId, input.userId, CHANGE_PIN_SCOPES);
    return fail("invalid", "Mật khẩu hiện tại không đúng.");
  }

  const hadPin = Boolean(await store.getPinHash(input.userId));
  await store.upsertPin(input.userId, await hashPin(input.newPin));
  await store.logEvent({
    event: hadPin ? "pin_changed" : "pin_set",
    userId: input.userId,
    actorId: input.userId,
    ip: input.ip,
  });
  await store.clearFailures(key, CHANGE_PIN_SCOPES);
  return { ok: true, data: undefined };
}

// Quản lý chỉ đặt lại cho người có vai THẤP HƠN mình (canResetStaffTarget);
// kiểm ở đây chứ không chỉ ở giao diện. Không có hồ sơ thì từ chối.
async function checkTarget(
  store: RecoveryStore,
  actorId: string,
  actorRole: Role,
  targetId: string
): Promise<FlowResult | null> {
  const targetRole = await store.getUserRole(targetId);
  if (!targetRole || !canResetStaffTarget(actorRole, actorId, targetRole, targetId)) {
    return fail("forbidden", "Bạn không có quyền đặt lại tài khoản này.");
  }
  return null;
}

// Quản lý đặt lại PIN = XOÁ PIN; lần quên kế tiếp người đó tự đặt PIN mới.
export async function resetStaffPin(
  deps: Deps,
  input: { actorId: string; actorRole: Role; targetId: string; ip: string }
): Promise<FlowResult> {
  const denied = await checkTarget(deps.store, input.actorId, input.actorRole, input.targetId);
  if (denied) return denied;
  await deps.store.deletePin(input.targetId);
  await deps.store.logEvent({
    event: "pin_reset_by_manager",
    userId: input.targetId,
    actorId: input.actorId,
    ip: input.ip,
  });
  return { ok: true, data: undefined };
}

export async function resetStaffPassword(
  deps: Deps,
  input: { actorId: string; actorRole: Role; targetId: string; password: string; ip: string }
): Promise<FlowResult> {
  const denied = await checkTarget(deps.store, input.actorId, input.actorRole, input.targetId);
  if (denied) return denied;
  try {
    await deps.store.updatePassword(input.targetId, input.password);
  } catch {
    return fail("server", "Không đặt lại được mật khẩu. Vui lòng thử lại.");
  }
  await deps.store.logEvent({
    event: "password_reset_by_manager",
    userId: input.targetId,
    actorId: input.actorId,
    ip: input.ip,
  });
  return { ok: true, data: undefined };
}
