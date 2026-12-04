// Giới hạn thử sai: 5 lần trong 15 phút theo (email + IP), khoá 15 phút kể từ
// lần sai cuối. Thêm một trần rộng hơn chỉ theo email để kẻ đổi IP liên tục
// không dò hết 1 triệu PIN của một tài khoản. Trần theo email NGẮN hạn hơn
// (cửa sổ và khoá 5 phút): người ngoài biết email có thể cố tình đẩy nó lên để
// khoá nạn nhân, nên thời gian khoá phải đủ ngắn để không thành vũ khí. Nó chỉ
// áp cho luồng quên mật khẩu (recover/step/set_pin), không áp cho đổi PIN khi
// đã đăng nhập (xem flow.ts).

export const WINDOW_MS = 15 * 60 * 1000;
export const LOCK_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_EMAIL_IP = 5;
export const MAX_FAILURES_PER_EMAIL = 20;
export const EMAIL_WINDOW_MS = 5 * 60 * 1000;
export const EMAIL_LOCK_MS = 5 * 60 * 1000;

export type LockState = { locked: false } | { locked: true; retryAfterMs: number };

// failures: thời điểm các lần sai gần đây (đã lọc trong cửa sổ hoặc chưa — hàm tự lọc).
export function evaluateLock(
  failures: readonly Date[],
  now: Date,
  max: number,
  windowMs: number = WINDOW_MS,
  lockMs: number = LOCK_MS
): LockState {
  const recent = failures.filter((f) => now.getTime() - f.getTime() < windowMs);
  if (recent.length < max) return { locked: false };
  const last = Math.max(...recent.map((f) => f.getTime()));
  const until = last + lockMs;
  return until > now.getTime() ? { locked: true, retryAfterMs: until - now.getTime() } : { locked: false };
}
