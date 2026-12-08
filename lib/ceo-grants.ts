import type { Role } from "@/types";

// Quyền "như Tổng Giám Đốc" cấp theo TÀI KHOẢN (bảng ceo_power_grants,
// 0099_ceo_power_grants.sql), không theo role. Người được cấp vẫn giữ nguyên
// profiles.role — chức danh hiển thị không đổi — nhưng mọi kiểm tra quyền
// phía app coi họ là "ceo".
//
// Phía DB, mỗi hàm quyền có nhánh ceo đã thêm `public.has_ceo_grant()`, nên
// app và RLS đồng ý với nhau. Giữ hai bên khớp nhau nếu đổi một trong hai.
//
// File này không import gì phía server: lib/auth.ts dùng nó, và nó phải an
// toàn khi bị bundle vào client (xem cảnh báo đầu lib/permissions.ts).
export function resolveAuthRole(role: Role, hasCeoGrant: boolean): Role {
  return hasCeoGrant ? "ceo" : role;
}

// Gắn vai trò dùng để phân quyền vào hồ sơ phiên đăng nhập.
//   role          — vai trò dùng cho MỌI kiểm tra quyền (can*For, isCeo...).
//   display_role  — vai trò thật trong profiles, chỉ để hiển thị chức danh.
//   has_ceo_grant — true khi quyền ceo đến từ bảng cấp, không phải role thật.
export function withAuthRole<T extends { role: Role }>(
  profile: T,
  hasCeoGrant: boolean
): T & { display_role: Role; has_ceo_grant: boolean } {
  const granted = hasCeoGrant && profile.role !== "ceo";
  return {
    ...profile,
    role: resolveAuthRole(profile.role, granted),
    display_role: profile.role,
    has_ceo_grant: granted,
  };
}
