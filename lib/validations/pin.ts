import { z } from "zod";
import { emailField, passwordField } from "@/lib/validations/auth";

// PIN đúng 6 chữ số; chặn các mã quá dễ đoán (000000, 123456...) vì PIN chỉ
// có 1 triệu khả năng.
const WEAK_PINS = new Set(["123456", "654321", "012345", "123123", "121212"]);

export const pinField = z
  .string()
  .regex(/^\d{6}$/, "PIN gồm đúng 6 chữ số")
  .refine((v) => !/^(\d)\1{5}$/.test(v) && !WEAK_PINS.has(v), "PIN quá dễ đoán, hãy chọn mã khác");

// Khi nhập PIN đang có thì chỉ kiểm định dạng, không chê "dễ đoán" (người ta
// đang gõ lại mã cũ của mình).
const existingPinField = z.string().regex(/^\d{6}$/, "PIN gồm đúng 6 chữ số");

export const pinStepSchema = z.object({ email: emailField });
export type PinStepInput = z.infer<typeof pinStepSchema>;

export const pinResetSchema = z
  .object({
    email: emailField,
    pin: existingPinField,
    confirm_pin: z.string().optional(),
    password: passwordField,
    confirm_password: z.string(),
  })
  .refine((v) => v.password === v.confirm_password, {
    message: "Mật khẩu xác nhận không khớp",
    path: ["confirm_password"],
  });
export type PinResetInput = z.infer<typeof pinResetSchema>;

export const changePinSchema = z
  .object({
    current_password: z.string().min(1, "Vui lòng nhập mật khẩu hiện tại"),
    pin: pinField,
    confirm_pin: z.string(),
  })
  .refine((v) => v.pin === v.confirm_pin, {
    message: "PIN xác nhận không khớp",
    path: ["confirm_pin"],
  });
export type ChangePinInput = z.infer<typeof changePinSchema>;

export const staffPasswordSchema = z.object({
  profile_id: z.uuid(),
  password: passwordField,
});
