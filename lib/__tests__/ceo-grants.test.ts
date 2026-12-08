import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { credentialRole, resolveAuthRole, withAuthRole } from "@/lib/ceo-grants";
import { permKey, type GroupPermissionType } from "@/lib/permissions";
import {
  ROLE_LABELS,
  canAccessManagerPage,
  canApproveLeaveFor,
  canApproveShiftRequestFor,
  canApproveSwapRequestFor,
  canCreateShiftFor,
  canManageAttendanceFor,
  canManageHolidays,
  canResetStaffPassword,
  canResetStaffTarget,
  canSeeOthersPendingOnCalendar,
  canViewAttendanceSummaryFor,
  isCeo,
} from "@/lib/roles";
import type { Role } from "@/types";

// Nhóm vận hành của coo như trên DB thật (0047 + 0089 + 0096): coo chỉ quản
// HR / CSKH / NV vận hành và tự xếp ca cho mình. Giáo viên, quản sinh, trợ
// giảng, CTV nằm NGOÀI nhóm coo — đó là chỗ phân biệt "như CEO" với coo thường.
function opsGroupPermissions(): Set<string> {
  const perms = new Set<string>();
  const all: GroupPermissionType[] = [
    "create_shift",
    "approve_shift_request",
    "approve_swap",
    "approve_leave",
    "manage_attendance",
    "view_calendar",
    "view_attendance",
  ];
  for (const target of ["hr", "customer_care", "operations_staff"] as const) {
    for (const p of all) perms.add(permKey("coo", target, p));
  }
  perms.add(permKey("coo", "coo", "create_shift"));
  perms.add(permKey("coo", "coo", "view_attendance"));
  perms.add(permKey("coo", "student_affairs", "view_attendance"));
  perms.add(permKey("coo", "teaching_assistant", "view_attendance"));
  return perms;
}

const PERMS = opsGroupPermissions();
const OUTSIDE_COO_GROUP: Role[] = ["teacher", "student_affairs", "teaching_assistant", "collaborator", "training_director"];

// Mặc định khi cấp: KHÔNG kèm quyền đặt lại mật khẩu/PIN (cột
// can_reset_credentials mặc định false trong 0099).
const cuc = withAuthRole(
  { id: "u-cuc", full_name: "Phạm Hồng Cúc", role: "coo" as Role },
  { can_reset_credentials: false }
);
const cucWithReset = withAuthRole(
  { id: "u-cuc", full_name: "Phạm Hồng Cúc", role: "coo" as Role },
  { can_reset_credentials: true }
);
const otherCoo = withAuthRole({ id: "u-coo-2", full_name: "GĐ Vận Hành khác", role: "coo" as Role }, null);

describe("resolveAuthRole / withAuthRole", () => {
  it("được cấp thì phân quyền như ceo, không cấp thì giữ role thật", () => {
    assert.equal(resolveAuthRole("coo", true), "ceo");
    assert.equal(resolveAuthRole("coo", false), "coo");
    assert.equal(resolveAuthRole("teacher", false), "teacher");
  });

  it("giữ chức danh hiển thị là Giám Đốc Vận Hành", () => {
    assert.equal(cuc.role, "ceo");
    assert.equal(cuc.display_role, "coo");
    assert.equal(ROLE_LABELS[cuc.display_role], "Giám Đốc Vận Hành");
    assert.equal(cuc.has_ceo_grant, true);
  });

  it("không cấp thì role và display_role trùng nhau, has_ceo_grant=false", () => {
    assert.equal(otherCoo.role, "coo");
    assert.equal(otherCoo.display_role, "coo");
    assert.equal(otherCoo.has_ceo_grant, false);
  });

  it("CEO thật có dòng cấp thừa vẫn là CEO thật (has_ceo_grant=false)", () => {
    const gin = withAuthRole({ id: "u-gin", role: "ceo" as Role }, { can_reset_credentials: false });
    assert.equal(gin.role, "ceo");
    assert.equal(gin.has_ceo_grant, false);
  });

  it("không đổi object gốc (immutable)", () => {
    const original = { id: "x", role: "coo" as Role };
    const out = withAuthRole(original, { can_reset_credentials: false });
    assert.equal(original.role, "coo");
    assert.notEqual(out, original);
  });
});

describe("chị Cúc (coo + cấp quyền CEO) làm được như CEO ngoài nhóm vận hành", () => {
  for (const target of OUTSIDE_COO_GROUP) {
    it(`sửa/xếp ca, duyệt đơn, chuyển ca, sửa chấm công cho ${target}`, () => {
      assert.equal(canCreateShiftFor(cuc.role, target, PERMS), true);
      assert.equal(canApproveShiftRequestFor(cuc.role, target, PERMS), true);
      assert.equal(canApproveSwapRequestFor(cuc.role, target, "teacher", PERMS), true);
      assert.equal(canApproveLeaveFor(cuc.role, target, PERMS), true);
      assert.equal(canManageAttendanceFor(cuc.role, target, PERMS), true);
      assert.equal(canViewAttendanceSummaryFor(cuc.role, target, PERMS), true);
    });
  }

  it("các quyền chỉ-CEO: ngày lễ, thấy đơn chờ trên lịch, isCeo, trang quản lý", () => {
    assert.equal(isCeo(cuc.role), true);
    assert.equal(canManageHolidays(cuc.role), true);
    assert.equal(canSeeOthersPendingOnCalendar(cuc.role), true);
    assert.equal(canAccessManagerPage(cuc.role), true);
  });

});

describe("đặt lại mật khẩu/PIN: tắt riêng được trong grant (can_reset_credentials)", () => {
  it("mặc định (false): như coo thường, không đặt lại được cho ai", () => {
    assert.equal(cuc.can_reset_credentials, false);
    assert.equal(credentialRole(cuc), "coo");
    assert.equal(canResetStaffPassword(credentialRole(cuc)), false);
    assert.equal(canResetStaffTarget(credentialRole(cuc), cuc.id, "teacher", "u-teacher"), false);
    assert.equal(canResetStaffTarget(credentialRole(cuc), cuc.id, "technical", "u-tech"), false);
  });

  it("mặc định vẫn giữ quyền ngày lễ như CEO", () => {
    assert.equal(canManageHolidays(cuc.role), true);
  });

  it("bật (true): đặt lại được cho nhân viên, nhưng không bao giờ cho CEO thật", () => {
    assert.equal(credentialRole(cucWithReset), "ceo");
    assert.equal(canResetStaffPassword(credentialRole(cucWithReset)), true);
    assert.equal(canResetStaffTarget(credentialRole(cucWithReset), cuc.id, "teacher", "u-teacher"), true);
    // Anh chọn Q512=B: chị Cúc đặt lại được cả tài khoản Kỹ thuật, như CEO.
    assert.equal(canResetStaffTarget(credentialRole(cucWithReset), cuc.id, "technical", "u-tech"), true);
    assert.equal(canResetStaffTarget(credentialRole(cucWithReset), cuc.id, "training_director", "u-td"), true);
    assert.equal(canResetStaffTarget(credentialRole(cucWithReset), cuc.id, "ceo", "u-gin"), false);
  });

  it("không được cấp hoặc CEO thật: credentialRole = role", () => {
    assert.equal(credentialRole(otherCoo), "coo");
    assert.equal(canResetStaffTarget(credentialRole(otherCoo), otherCoo.id, "teacher", "u-teacher"), false);
    const gin = withAuthRole({ id: "u-gin", role: "ceo" as Role }, null);
    assert.equal(credentialRole(gin), "ceo");
    const tech = withAuthRole({ id: "u-tech", role: "technical" as Role }, null);
    assert.equal(credentialRole(tech), "technical");
  });
});

describe("GĐ Vận Hành khác (không cấp) vẫn bị chặn ngoài nhóm", () => {
  for (const target of OUTSIDE_COO_GROUP) {
    it(`không sửa/xếp ca, không duyệt, không chuyển ca cho ${target}`, () => {
      assert.equal(canCreateShiftFor(otherCoo.role, target, PERMS), false);
      assert.equal(canApproveShiftRequestFor(otherCoo.role, target, PERMS), false);
      assert.equal(canApproveSwapRequestFor(otherCoo.role, target, "teacher", PERMS), false);
      assert.equal(canApproveLeaveFor(otherCoo.role, target, PERMS), false);
      assert.equal(canManageAttendanceFor(otherCoo.role, target, PERMS), false);
    });
  }

  it("không có quyền chỉ-CEO", () => {
    assert.equal(isCeo(otherCoo.role), false);
    assert.equal(canManageHolidays(otherCoo.role), false);
    assert.equal(canSeeOthersPendingOnCalendar(otherCoo.role), false);
  });

  it("vẫn giữ quyền nhóm vận hành sẵn có", () => {
    assert.equal(canCreateShiftFor(otherCoo.role, "customer_care", PERMS), true);
  });
});

describe("các role khác không được cấp thì không đổi gì", () => {
  for (const role of ["training_director", "hr", "teacher", "student_affairs"] as Role[]) {
    it(`${role} không thành ceo khi không có dòng cấp`, () => {
      const p = withAuthRole({ id: `u-${role}`, role }, null);
      assert.equal(p.role, role);
      assert.equal(isCeo(p.role), false);
      assert.equal(canManageHolidays(p.role), false);
    });
  }
});
