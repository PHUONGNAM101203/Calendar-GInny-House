import {
  getGrantedTargetRoles,
  getGrantedTargetRolesUnion,
  type GroupPermissions,
} from "@/lib/permissions";
import {
  MANAGER_GROUP_META,
  ROLE_HIERARCHY,
  ROLE_LABELS,
  canAccessManagerPage,
  canViewAttendanceSummaryFor,
} from "@/lib/roles";
import type { Role } from "@/types";

type StaffLike = { id: string; role: Role };
type AttendanceLike = { profile_id: string };
type ShiftLike = { assignee: { id: string } };

// Server-side data scoping for the /manager dashboard's "Tổng hợp chấm công"
// table and its per-person detail dialog. Every row outside the viewer's
// `view_attendance` grant is stripped BEFORE props reach the client — never
// merely hidden in the UI.
export function scopeAttendanceSummaryForManager<
  TStaff extends StaffLike,
  TAttendance extends AttendanceLike,
  TShift extends ShiftLike,
>({
  viewerRole,
  permissions,
  staff,
  attendance,
  shifts,
}: {
  viewerRole: Role;
  permissions: GroupPermissions;
  staff: TStaff[];
  attendance: TAttendance[];
  shifts: TShift[];
}): {
  staff: TStaff[];
  attendance: TAttendance[];
  shifts: TShift[];
} {
  if (!canAccessManagerPage(viewerRole)) {
    return { staff: [], attendance: [], shifts: [] };
  }

  const allowedStaff = staff.filter((member) =>
    canViewAttendanceSummaryFor(viewerRole, member.role, permissions)
  );
  const allowedIds = new Set(allowedStaff.map((member) => member.id));

  return {
    staff: allowedStaff,
    attendance: attendance.filter((record) => allowedIds.has(record.profile_id)),
    shifts: shifts.filter((shift) => allowedIds.has(shift.assignee.id)),
  };
}

// Title for the "Tổng hợp chấm công" card on /manager. Preserves the existing
// group label for group managers and appends any extra read-only roles granted
// via `view_attendance` (e.g. "Tổng hợp chấm công — Nhóm vận hành, Quản sinh,
// Trợ giảng" for Giám Đốc Vận Hành).
export function buildAttendanceOverviewTitle(
  viewerRole: Role,
  permissions: GroupPermissions
): string | undefined {
  const groupMeta = MANAGER_GROUP_META[viewerRole];
  if (!groupMeta) return undefined;

  const rosterRoles = getGrantedTargetRolesUnion(permissions, viewerRole);
  const attendanceRoles = getGrantedTargetRoles(permissions, viewerRole, "view_attendance");
  const extraRoles = ROLE_HIERARCHY.filter(
    (role) => attendanceRoles.has(role) && !rosterRoles.has(role)
  );

  if (extraRoles.length === 0) {
    return `Tổng hợp chấm công — ${groupMeta.label}`;
  }
  return `Tổng hợp chấm công — ${groupMeta.label}, ${extraRoles.map((r) => ROLE_LABELS[r]).join(", ")}`;
}
