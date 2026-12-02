import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildStaffOverview, formatHours } from "@/lib/attendance";
import {
  buildAttendanceOverviewTitle,
  scopeAttendanceSummaryForManager,
} from "@/lib/manager-scope";
import {
  getGrantedTargetRolesUnion,
  permKey,
  type GroupPermissions,
  type GroupPermissionType,
} from "@/lib/permissions";
import {
  canApproveLeaveFor,
  canApproveShiftRequestFor,
  canApproveSwapRequestFor,
  canCreateShiftFor,
  canManageAttendanceFor,
  canViewAttendanceSummaryFor,
} from "@/lib/roles";
import { groupPermissionUpdateSchema } from "@/lib/validations/group-permissions";
import type { Attendance, Role } from "@/types";

// Mirrors migrations 0047 + 0089 + 0096 + 0097 (default seeded group_permissions).
function buildSeededPermissions(): Set<string> {
  const perms = new Set<string>();
  const add = (manager: Role, target: Role, permission: GroupPermissionType) => {
    perms.add(permKey(manager, target, permission));
  };

  const basePermissions: GroupPermissionType[] = [
    "create_shift",
    "approve_shift_request",
    "approve_swap",
    "approve_leave",
    "manage_attendance",
    "view_calendar",
  ];

  // 0047 seed (+ production view_calendar for student_affairs)
  for (const target of ["hr", "customer_care", "operations_staff"] as const) {
    for (const p of basePermissions) add("coo", target, p);
  }
  for (const target of ["teacher", "collaborator"] as const) {
    for (const p of basePermissions) add("training_director", target, p);
  }
  add("training_director", "student_affairs", "view_calendar");
  add("training_director", "teaching_assistant", "view_calendar");
  for (const target of ["student_affairs", "teaching_assistant"] as const) {
    for (const p of basePermissions) add("hr", target, p);
  }

  // 0089 seed (manager self-shift)
  add("coo", "coo", "create_shift");
  add("training_director", "training_director", "create_shift");

  // 0096 seed: view_attendance copied from existing (manager, target) pairs +
  // explicit coo grants for student_affairs and teaching_assistant.
  for (const existing of [...perms]) {
    const [manager, target] = existing.split(":") as [Role, Role, GroupPermissionType];
    add(manager, target, "view_attendance");
  }
  add("coo", "student_affairs", "view_attendance");
  add("coo", "teaching_assistant", "view_attendance");

  // 0097: revoke view_attendance copied from view_calendar-only pairs for training_director
  // while preserving view_calendar.
  perms.delete(permKey("training_director", "student_affairs", "view_attendance"));
  perms.delete(permKey("training_director", "teaching_assistant", "view_attendance"));

  return perms;
}

const ALL_STAFF = [
  { id: "u-ceo", full_name: "Tổng Giám Đốc", role: "ceo" as Role, secondary_role: null },
  { id: "u-coo", full_name: "Phạm Hồng Cúc", role: "coo" as Role, secondary_role: null },
  { id: "u-td", full_name: "GĐ Đào Tạo", role: "training_director" as Role, secondary_role: null },
  { id: "u-hr", full_name: "Nhân sự HR", role: "hr" as Role, secondary_role: null },
  { id: "u-tech", full_name: "Kỹ thuật", role: "technical" as Role, secondary_role: null },
  { id: "u-teacher", full_name: "Giáo viên An", role: "teacher" as Role, secondary_role: null },
  { id: "u-sa", full_name: "Quản sinh Bình", role: "student_affairs" as Role, secondary_role: null },
  { id: "u-ta", full_name: "Trợ giảng Chi", role: "teaching_assistant" as Role, secondary_role: null },
  { id: "u-collab", full_name: "CTV Dũng", role: "collaborator" as Role, secondary_role: null },
  { id: "u-cskh", full_name: "CSKH Em", role: "customer_care" as Role, secondary_role: null },
  { id: "u-ops", full_name: "Vận hành Phát", role: "operations_staff" as Role, secondary_role: null },
];

const SAMPLE_ATTENDANCE: Attendance[] = [
  {
    id: "att-sa-1",
    profile_id: "u-sa",
    branch_id: "b-1",
    shift_id: "sh-sa-1",
    check_in_at: "2026-12-02T01:00:00.000Z",
    check_out_at: "2026-12-02T05:30:00.000Z", // 4g 30p
    created_at: "2026-12-02T01:00:00.000Z",
  },
  {
    id: "att-ta-1",
    profile_id: "u-ta",
    branch_id: "b-1",
    shift_id: null,
    check_in_at: "2026-12-02T06:00:00.000Z",
    check_out_at: "2026-12-02T09:15:00.000Z", // 3g 15p
    created_at: "2026-12-02T06:00:00.000Z",
  },
  {
    id: "att-ops-1",
    profile_id: "u-ops",
    branch_id: "b-1",
    shift_id: "sh-ops-1",
    check_in_at: "2026-12-02T01:00:00.000Z",
    check_out_at: "2026-12-02T03:00:00.000Z", // 2g
    created_at: "2026-12-02T01:00:00.000Z",
  },
  {
    id: "att-teacher-1",
    profile_id: "u-teacher",
    branch_id: "b-1",
    shift_id: "sh-teacher-1",
    check_in_at: "2026-12-02T02:00:00.000Z",
    check_out_at: "2026-12-02T04:00:00.000Z", // 2g
    created_at: "2026-12-02T02:00:00.000Z",
  },
];

const SAMPLE_SHIFTS = [
  {
    id: "sh-sa-1",
    start_at: "2026-12-02T01:00:00.000Z",
    end_at: "2026-12-02T05:30:00.000Z",
    assignee: { id: "u-sa" },
  },
  {
    id: "sh-ta-1",
    start_at: "2026-12-02T06:00:00.000Z",
    end_at: "2026-12-02T09:00:00.000Z",
    assignee: { id: "u-ta" },
  },
  {
    id: "sh-ops-1",
    start_at: "2026-12-02T01:00:00.000Z",
    end_at: "2026-12-02T03:00:00.000Z",
    assignee: { id: "u-ops" },
  },
  {
    id: "sh-teacher-1",
    start_at: "2026-12-02T02:00:00.000Z",
    end_at: "2026-12-02T04:00:00.000Z",
    assignee: { id: "u-teacher" },
  },
];

describe("canViewAttendanceSummaryFor", () => {
  const permissions: GroupPermissions = buildSeededPermissions();

  it("allows Giám Đốc Vận Hành (coo) to view Quản sinh, Trợ giảng, and Nhóm vận hành only", () => {
    assert.equal(canViewAttendanceSummaryFor("coo", "student_affairs", permissions), true);
    assert.equal(canViewAttendanceSummaryFor("coo", "teaching_assistant", permissions), true);
    assert.equal(canViewAttendanceSummaryFor("coo", "hr", permissions), true);
    assert.equal(canViewAttendanceSummaryFor("coo", "customer_care", permissions), true);
    assert.equal(canViewAttendanceSummaryFor("coo", "operations_staff", permissions), true);
    assert.equal(canViewAttendanceSummaryFor("coo", "coo", permissions), true);

    // Must remain blocked for outside groups
    assert.equal(canViewAttendanceSummaryFor("coo", "teacher", permissions), false);
    assert.equal(canViewAttendanceSummaryFor("coo", "collaborator", permissions), false);
    assert.equal(canViewAttendanceSummaryFor("coo", "ceo", permissions), false);
    assert.equal(canViewAttendanceSummaryFor("coo", "training_director", permissions), false);
    assert.equal(canViewAttendanceSummaryFor("coo", "technical", permissions), false);
  });

  it("keeps CEO and Kỹ thuật org-wide", () => {
    for (const target of ["student_affairs", "teaching_assistant", "teacher", "operations_staff"] as const) {
      assert.equal(canViewAttendanceSummaryFor("ceo", target, permissions), true);
      assert.equal(canViewAttendanceSummaryFor("technical", target, permissions), true);
    }
  });

  it("preserves HR access to its own Nhóm quản sinh without widening to other groups", () => {
    assert.equal(canViewAttendanceSummaryFor("hr", "student_affairs", permissions), true);
    assert.equal(canViewAttendanceSummaryFor("hr", "teaching_assistant", permissions), true);
    assert.equal(canViewAttendanceSummaryFor("hr", "teacher", permissions), false);
    assert.equal(canViewAttendanceSummaryFor("hr", "operations_staff", permissions), false);
    assert.equal(canViewAttendanceSummaryFor("hr", "customer_care", permissions), false);
  });

  it("blocks Giám Đốc Đào Tạo from Quản sinh, Trợ giảng, and Nhóm vận hành attendance summaries (while keeping view_calendar)", () => {
    assert.equal(canViewAttendanceSummaryFor("training_director", "student_affairs", permissions), false);
    assert.equal(canViewAttendanceSummaryFor("training_director", "teaching_assistant", permissions), false);
    assert.equal(permissions.has(permKey("training_director", "student_affairs", "view_calendar")), true);
    assert.equal(permissions.has(permKey("training_director", "teaching_assistant", "view_calendar")), true);
    assert.equal(canViewAttendanceSummaryFor("training_director", "hr", permissions), false);
    assert.equal(canViewAttendanceSummaryFor("training_director", "customer_care", permissions), false);
    assert.equal(canViewAttendanceSummaryFor("training_director", "operations_staff", permissions), false);
    assert.equal(canViewAttendanceSummaryFor("training_director", "teacher", permissions), true);
    assert.equal(canViewAttendanceSummaryFor("training_director", "collaborator", permissions), true);
  });

  it("blocks all non-manager roles from viewing anyone's attendance summary", () => {
    const blockedRoles: Role[] = [
      "teacher",
      "student_affairs",
      "teaching_assistant",
      "collaborator",
      "customer_care",
      "operations_staff",
      "receptionist",
    ];
    for (const viewer of blockedRoles) {
      assert.equal(canViewAttendanceSummaryFor(viewer, "student_affairs", permissions), false);
      assert.equal(canViewAttendanceSummaryFor(viewer, "teaching_assistant", permissions), false);
      assert.equal(canViewAttendanceSummaryFor(viewer, "operations_staff", permissions), false);
    }
  });
});

describe("least-privilege isolation for view_attendance", () => {
  const permissions: GroupPermissions = buildSeededPermissions();

  it("does NOT leak student_affairs or teaching_assistant into COO's management roster or write/approval predicates", () => {
    const cooRoster = getGrantedTargetRolesUnion(permissions, "coo");
    assert.equal(cooRoster.has("student_affairs"), false);
    assert.equal(cooRoster.has("teaching_assistant"), false);
    assert.equal(cooRoster.has("hr"), true);
    assert.equal(cooRoster.has("customer_care"), true);
    assert.equal(cooRoster.has("operations_staff"), true);

    for (const target of ["student_affairs", "teaching_assistant"] as const) {
      assert.equal(canCreateShiftFor("coo", target, permissions), false);
      assert.equal(canApproveShiftRequestFor("coo", target, permissions), false);
      assert.equal(canApproveLeaveFor("coo", target, permissions), false);
      assert.equal(canManageAttendanceFor("coo", target, permissions), false);
    }
    assert.equal(
      canApproveSwapRequestFor("coo", "student_affairs", "teaching_assistant", permissions),
      false
    );
  });
});

describe("server-side scopeAttendanceSummaryForManager", () => {
  const permissions: GroupPermissions = buildSeededPermissions();

  it("includes Quản sinh and Trợ giảng staff, attendance, and shifts for COO while stripping Teacher/Collaborator", () => {
    const scoped = scopeAttendanceSummaryForManager({
      viewerRole: "coo",
      permissions,
      staff: ALL_STAFF,
      attendance: SAMPLE_ATTENDANCE,
      shifts: SAMPLE_SHIFTS,
    });

    const staffRoles = new Set(scoped.staff.map((s) => s.role));
    assert.equal(staffRoles.has("student_affairs"), true);
    assert.equal(staffRoles.has("teaching_assistant"), true);
    assert.equal(staffRoles.has("operations_staff"), true);
    assert.equal(staffRoles.has("customer_care"), true);
    assert.equal(staffRoles.has("hr"), true);
    assert.equal(staffRoles.has("teacher"), false);
    assert.equal(staffRoles.has("collaborator"), false);
    assert.equal(staffRoles.has("ceo"), false);

    assert.deepEqual(
      scoped.attendance.map((a) => a.id).sort(),
      ["att-ops-1", "att-sa-1", "att-ta-1"]
    );
    assert.deepEqual(
      scoped.shifts.map((s) => s.id).sort(),
      ["sh-ops-1", "sh-sa-1", "sh-ta-1"]
    );

    const overview = buildStaffOverview(
      scoped.staff,
      scoped.attendance,
      [],
      {
        start: new Date("2026-12-01T00:00:00.000Z"),
        end: new Date("2026-12-31T23:59:59.999Z"),
      },
      new Date("2026-12-02T10:00:00.000Z")
    );
    const saRow = overview.find((r) => r.id === "u-sa");
    const taRow = overview.find((r) => r.id === "u-ta");
    const teacherRow = overview.find((r) => r.id === "u-teacher");
    assert.equal(saRow && formatHours(saRow.totalMinutes), "4g 30p");
    assert.equal(taRow && formatHours(taRow.totalMinutes), "3g 15p");
    assert.equal(teacherRow, undefined);
  });

  it("strips Quản sinh and Trợ giảng data from Giám Đốc Đào Tạo on the server", () => {
    const scoped = scopeAttendanceSummaryForManager({
      viewerRole: "training_director",
      permissions,
      staff: ALL_STAFF,
      attendance: SAMPLE_ATTENDANCE,
      shifts: SAMPLE_SHIFTS,
    });

    assert.equal(scoped.staff.some((s) => s.role === "student_affairs"), false);
    assert.equal(scoped.staff.some((s) => s.role === "teaching_assistant"), false);
    assert.equal(scoped.attendance.some((a) => a.profile_id === "u-sa" || a.profile_id === "u-ta"), false);
    assert.equal(scoped.shifts.some((s) => s.assignee.id === "u-sa" || s.assignee.id === "u-ta"), false);
    assert.equal(scoped.staff.some((s) => s.role === "teacher"), true);
    assert.equal(scoped.staff.some((s) => s.role === "collaborator"), true);
  });

  it("returns empty arrays for any non-manager role even if invoked directly", () => {
    const nonManagers: Role[] = [
      "teacher",
      "student_affairs",
      "teaching_assistant",
      "collaborator",
      "customer_care",
      "operations_staff",
    ];
    for (const viewerRole of nonManagers) {
      const scoped = scopeAttendanceSummaryForManager({
        viewerRole,
        permissions,
        staff: ALL_STAFF,
        attendance: SAMPLE_ATTENDANCE,
        shifts: SAMPLE_SHIFTS,
      });
      assert.deepEqual(scoped, { staff: [], attendance: [], shifts: [] });
    }
  });

  it("immediately hides Quản sinh and Trợ giảng for COO when view_attendance is revoked", () => {
    const revoked = buildSeededPermissions();
    revoked.delete(permKey("coo", "student_affairs", "view_attendance"));
    revoked.delete(permKey("coo", "teaching_assistant", "view_attendance"));

    const scoped = scopeAttendanceSummaryForManager({
      viewerRole: "coo",
      permissions: revoked,
      staff: ALL_STAFF,
      attendance: SAMPLE_ATTENDANCE,
      shifts: SAMPLE_SHIFTS,
    });

    assert.equal(scoped.staff.some((s) => s.role === "student_affairs"), false);
    assert.equal(scoped.staff.some((s) => s.role === "teaching_assistant"), false);
    assert.equal(scoped.attendance.some((a) => a.profile_id === "u-sa" || a.profile_id === "u-ta"), false);
  });
});

describe("buildAttendanceOverviewTitle & schema validation", () => {
  const permissions: GroupPermissions = buildSeededPermissions();

  it("appends extra view_attendance roles to COO title while keeping other managers unchanged", () => {
    assert.equal(
      buildAttendanceOverviewTitle("coo", permissions),
      "Tổng hợp chấm công — Nhóm vận hành, Quản sinh, Trợ giảng"
    );
    assert.equal(buildAttendanceOverviewTitle("hr", permissions), "Tổng hợp chấm công — Nhóm quản sinh");
    assert.equal(
      buildAttendanceOverviewTitle("training_director", permissions),
      "Tổng hợp chấm công — Nhóm đào tạo"
    );
    assert.equal(buildAttendanceOverviewTitle("ceo", permissions), undefined);
    assert.equal(buildAttendanceOverviewTitle("technical", permissions), undefined);
  });

  it("accepts view_attendance in groupPermissionUpdateSchema for group managers only", () => {
    assert.equal(
      groupPermissionUpdateSchema.safeParse({
        manager_role: "coo",
        target_role: "student_affairs",
        permission: "view_attendance",
        granted: true,
      }).success,
      true
    );
    assert.equal(
      groupPermissionUpdateSchema.safeParse({
        manager_role: "coo",
        target_role: "teaching_assistant",
        permission: "view_attendance",
        granted: false,
      }).success,
      true
    );
    assert.equal(
      groupPermissionUpdateSchema.safeParse({
        manager_role: "teacher",
        target_role: "student_affairs",
        permission: "view_attendance",
        granted: true,
      }).success,
      false
    );
  });
});
