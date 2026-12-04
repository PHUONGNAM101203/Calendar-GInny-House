import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// Băm / so PIN 6 số cho luồng quên mật khẩu.
//
// PIN chỉ có 1 triệu khả năng nên một mã băm tự thân thì brute-force offline
// được ngay nếu lộ DB. Hai lớp chống lại: (1) pepper nằm ở biến môi trường
// của server, KHÔNG nằm trong DB — kẻ chỉ đọc được bảng không thử được;
// (2) scrypt (memory-hard) kèm salt riêng cho mỗi PIN làm mỗi lần thử đắt.

const SCRYPT_COST = 16384;
const KEY_LENGTH = 32;
const HASH_PREFIX = "s1";

function getPepper(): string {
  const pepper = process.env.PIN_PEPPER;
  if (pepper && pepper.length >= 16) return pepper;
  // Production mà thiếu pepper thì thà dừng hẳn: băm PIN không pepper là
  // thứ không ai muốn phát hiện ra sau khi DB đã lộ.
  if (process.env.NODE_ENV === "production") {
    throw new Error("PIN_PEPPER chưa được cấu hình (cần >= 16 ký tự)");
  }
  return "dev-only-pin-pepper-not-for-production";
}

function derive(pin: string, salt: Buffer): Promise<Buffer> {
  const peppered = createHmac("sha256", getPepper()).update(pin).digest();
  return new Promise((resolve, reject) => {
    scrypt(peppered, salt, KEY_LENGTH, { N: SCRYPT_COST }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(pin, salt);
  return `${HASH_PREFIX}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  const [prefix, saltB64, keyB64] = stored.split("$");
  if (prefix !== HASH_PREFIX || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, "base64");
  const actual = await derive(pin, Buffer.from(saltB64, "base64"));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// So sánh giả cho email không tồn tại / tài khoản bị khoá, để thời gian phản
// hồi không tiết lộ "email này có thật hay không".
const DUMMY_SALT = Buffer.alloc(16, 7);
export async function burnVerifyCost(pin: string): Promise<void> {
  await derive(pin, DUMMY_SALT);
}

export function emailKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

// Bước gợi ý cho email KHÔNG tồn tại: ổn định theo email (gõ lại vẫn cùng
// kết quả) nhưng ngẫu nhiên theo pepper, để câu trả lời "đã có PIN / chưa có
// PIN" không xác nhận được email có thật hay không.
export function fakeStepFor(email: string): "enter_pin" | "set_pin" {
  const digest = createHmac("sha256", getPepper()).update(`step:${email.trim().toLowerCase()}`).digest();
  return digest[0] % 2 === 0 ? "enter_pin" : "set_pin";
}
