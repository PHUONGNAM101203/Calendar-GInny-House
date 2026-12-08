import { hasGroupPermission, type GroupPermissions } from "@/lib/permissions";
import type { Role } from "@/types";

// Order here is the organizational hierarchy, highest first — reused
// anywhere a role list is rendered (staff table dropdown) so it always
// reads top-down instead of alphabetically.
export const ROLE_HIERARCHY: Role[] = [
  "ceo",
  "coo",
  "training_director",
  "hr",
  "technical",
  "teacher",
  "student_affairs",
  "teaching_assistant",
  "collaborator",
  "customer_care",
  "operations_staff",
];

export const ROLE_LABELS: Record<Role, string> = {
  ceo: "Tổng Giám Đốc",
  coo: "Giám Đốc Vận Hành",
  training_director: "Giám Đốc Đào Tạo",
  hr: "HR",
  technical: "Kỹ thuật",
  teacher: "Giáo viên",
  student_affairs: "Quản sinh",
  teaching_assistant: "Trợ giảng",
  collaborator: "CTV",
  customer_care: "CSKH",
  operations_staff: "Nhân viên vận hành",
  receptionist: "Lễ tân",
};

// Display copy for the manager dashboard's group-scoped view — keyed by
// the viewer's own role, not the group members' roles. Mirrors
// getViewableGroupRoles() below 1:1; if that mapping changes, update this
// too. ceo/technical intentionally have no entry (they see the org-wide
// dashboard, no group label needed).
export const MANAGER_GROUP_META: Partial<Record<Role, { label: string; description: string }>> = {
  coo: { label: "Nhóm vận hành", description: "HR, CSKH và Nhân viên vận hành" },
  training_director: { label: "Nhóm đào tạo", description: "Giáo viên và CTV" },
  hr: { label: "Nhóm quản sinh", description: "Quản sinh và Trợ giảng" },
};

// Which primary role maps to which secondary ("kiêm nhiệm") role — each
// primary role has exactly one valid secondary value, never a free choice.
// Mirrors the profiles_secondary_role_valid_pair CHECK constraint in
// supabase/migrations/0051_staff_secondary_role.sql (teacher/student_affairs
// → teaching_assistant) and 0068_receptionist_secondary_role.sql
// (customer_care/hr → receptionist) — keep all three in sync.
export const SECONDARY_ROLE_BY_PRIMARY: Partial<Record<Role, Role>> = {
  teacher: "teaching_assistant",
  student_affairs: "teaching_assistant",
};

// "Kiêm lễ tân" là năng lực RIÊNG, không phải một giá trị của secondary_role.
// Tách ra vì một quản sinh có thể vừa kiêm trợ giảng vừa kiêm lễ tân — ba vai
// trò — mà secondary_role chỉ giữ được một. Mirrors the
// profiles_covers_reception_valid CHECK in 0085; keep both in sync.
export const RECEPTION_ELIGIBLE_ROLES: ReadonlySet<Role> = new Set<Role>([
  "student_affairs",
  "customer_care",
  "hr",
]);

export function canCoverReception(role: Role): boolean {
  return RECEPTION_ELIGIBLE_ROLES.has(role);
}
export const SECONDARY_ROLE_ELIGIBLE_ROLES: ReadonlySet<Role> = new Set(
  Object.keys(SECONDARY_ROLE_BY_PRIMARY) as Role[]
);

// Display-only combined label, e.g. "Giáo viên · Trợ giảng" — never used
// for authorization. Approval authority stays keyed to profiles.role
// (primary) alone; secondary_role has no effect on any can*For predicate
// in this file.
export function getRoleLabel(profile: {
  role: Role;
  secondary_role: Role | null;
  covers_reception?: boolean;
}): string {
  // Ghép tối đa ba phần: "Quản sinh · Trợ giảng · Lễ tân".
  const parts = [ROLE_LABELS[profile.role]];
  if (profile.secondary_role) parts.push(ROLE_LABELS[profile.secondary_role]);
  if (profile.covers_reception) parts.push(ROLE_LABELS.receptionist);
  return parts.join(" · ");
}

// "Kiêm lễ tân" (customer_care/hr covering front-desk reception) is exempt
// from attendance reminders entirely, at all times — not per-shift. A
// per-shift duty model was tried for teaching_assistant (0052) and reverted
// (0055) for being too fragile around swaps; this mirrors that decision by
// staying person-level. Used by both the "Chưa chấm công" cron exclusion
// (find_late_checkin_shifts/find_stale_checkout_sessions,
// 0068_receptionist_secondary_role.sql) and the shift attendance tag
// (lib/shift-attendance-tag.ts).
export function isReceptionistExempt(profile: {
  role: Role;
  covers_reception: boolean;
}): boolean {
  // Quản sinh kiêm lễ tân KHÔNG được miễn: chủ app yêu cầu họ vẫn chấm công
  // theo ca đã đăng ký, còn lễ tân gắn với role khác thì miễn như cũ. Mirrors
  // the same condition in find_late_checkin_shifts / find_stale_checkout_sessions
  // (0085) — keep both in sync.
  return profile.covers_reception && profile.role !== "student_affairs";
}

// Mirrors is_manager() in supabase/migrations/0005_role_hierarchy.sql —
// keep both in sync if the manager-tier set ever changes. These 4 roles run
// every cơ sở at once, so they never pick a branch for themselves (see
// migration 0006_global_manager_scope.sql).
const MANAGER_ROLES: ReadonlySet<Role> = new Set([
  "ceo",
  "coo",
  "training_director",
  "technical",
]);

export function isManagerRole(role: Role): boolean {
  return MANAGER_ROLES.has(role);
}

// Who can see/follow whose calendar (2026-08: collapsed to one universal
// tier — every role now sees/follows everyone, org-wide, matching what
// ceo/technical always had. This ONLY covers the calendar-viewing feature
// (shift blocks, attendance/clock dots, the people list) — approval/
// management authority (create/approve shift, approve leave/swap, manage
// attendance) is untouched, still gated per-role by the can*For predicates
// below. Mirrors can_view_shift_calendar() in
// supabase/migrations/0069_calendar_view_all_roles.sql — a function
// deliberately separate from can_view_profile_calendar() (0048), which
// still gates shift_swap_requests/leave_requests visibility and stays
// unchanged — keep both in sync if this ever needs to change again.
export type CalendarScope = "all" | "group" | "none";

export function getCalendarScope(): CalendarScope {
  return "all";
}

// Always true now that getCalendarScope() is universal — kept as its own
// predicate (rather than inlining `true` at call sites) since it still
// reads as "can this role follow/tick other people's calendars" at every
// call site (calendar/page.tsx, actions/calendar-follows.ts).
export function canSeeAllCalendars(): boolean {
  return getCalendarScope() !== "none";
}

// Leave-request approval — ceo approves anyone; coo/training_director/hr
// only their own group's people (dynamically, via group_permissions — see
// lib/permissions.ts); everyone else (including technical, which only
// gets the read-only analytics dashboard) approves no one. Also governs
// giải trình công (attendance correction) approval — respond_to_leave_
// request() and respond_to_attendance_correction() share the same
// can_view_profile() SQL check, so this one predicate covers both request
// kinds on purpose. Mirrors can_view_profile() in
// 0048_group_permissions_sql_functions.sql (permission literal
// 'approve_leave') — keep in sync.
const LEAVE_APPROVER_ROLES: ReadonlySet<Role> = new Set(["ceo", "coo", "training_director", "hr"]);

export function isLeaveApprover(role: Role): boolean {
  return LEAVE_APPROVER_ROLES.has(role);
}

export function canApproveLeaveFor(approverRole: Role, targetRole: Role, permissions: GroupPermissions): boolean {
  if (approverRole === "ceo") return true;
  return hasGroupPermission(permissions, approverRole, targetRole, "approve_leave");
}

// Who can open the direct-create-shift UI at all (coarse gate — doesn't say
// WHO they can create a shift for, see canCreateShiftFor below for that).
// ceo/technical: unrestricted. coo/training_director/hr: scoped to their own
// group (canCreateShiftFor enforces the actual scoping). Everyone else still
// submits a "Đăng ký ca làm" request instead (0010_shift_requests.sql).
export const DIRECT_SHIFT_ROLES: ReadonlySet<Role> = new Set([
  "ceo",
  "coo",
  "training_director",
  "hr",
  "technical",
]);

export function canCreateShiftDirectly(role: Role): boolean {
  return DIRECT_SHIFT_ROLES.has(role);
}

// Per-assignee shift create/edit/delete scoping. ceo/technical: anyone.
// coo/training_director/hr: only their own group's people (dynamically,
// via group_permissions). Mirrors can_manage_shift_for() in
// 0048_group_permissions_sql_functions.sql (permission literal
// 'create_shift') — keep both in sync.
export function canCreateShiftFor(viewerRole: Role, targetRole: Role, permissions: GroupPermissions): boolean {
  if (viewerRole === "ceo" || viewerRole === "technical") return true;
  return hasGroupPermission(permissions, viewerRole, targetRole, "create_shift");
}

// Only the CEO approves shift registrations.
export function isCeo(role: Role): boolean {
  return role === "ceo";
}

// Ai được đổi vai trò (profiles.role) của một người: chỉ Tổng Giám Đốc, và
// không ai tự đổi vai trò của chính mình. Trước đây mọi quản lý (coo, giám
// đốc đào tạo, kỹ thuật) đổi được role của bất kỳ ai kể cả chính mình — tức
// tự nâng lên ceo được. Đây chỉ là lớp giao diện/thông báo; ranh giới thật là
// trigger profiles_role_change_ceo_only (0100_role_change_ceo_only.sql), dùng
// is_ceo() — giữ hai bên khớp nhau. Người được cấp quyền CEO theo tài khoản
// (0099) có role phân quyền "ceo" nên được đổi role NÓI CHUNG, giống phía DB;
// riêng role "ceo" xem canTouchCeoRole / canChangeStaffRoleTo.
export function canChangeStaffRole(actorRole: Role, actorId: string, targetId: string): boolean {
  return actorRole === "ceo" && actorId !== targetId;
}

// Gán hoặc gỡ role "ceo": chỉ CEO THẬT, không tính quyền CEO được cấp (0099).
// Nếu không, người có grant đặt một tài khoản phụ thành CEO thật rồi để tài
// khoản đó nâng ngược mình — thu hồi grant cũng không lấy lại được. Khớp nhánh
// role_change_real_ceo_only trong trigger 0100.
export function canTouchCeoRole(actorRole: Role, actorHasCeoGrant: boolean): boolean {
  return actorRole === "ceo" && !actorHasCeoGrant;
}

// Đổi role của targetId từ fromRole sang toRole.
export function canChangeStaffRoleTo(
  actor: { role: Role; id: string; hasCeoGrant: boolean },
  targetId: string,
  fromRole: Role,
  toRole: Role
): boolean {
  if (!canChangeStaffRole(actor.role, actor.id, targetId)) return false;
  if (fromRole === "ceo" || toRole === "ceo") return canTouchCeoRole(actor.role, actor.hasCeoGrant);
  return true;
}

// Shift-request approval: CEO approves anyone; coo/training_director/hr only
// their own group (dynamically, via group_permissions). Mirrors
// can_approve_shift_request() in 0048_group_permissions_sql_functions.sql
// (permission literal 'approve_shift_request') — keep in sync.
export function canApproveShiftRequestFor(approverRole: Role, targetRole: Role, permissions: GroupPermissions): boolean {
  if (approverRole === "ceo") return true;
  return hasGroupPermission(permissions, approverRole, targetRole, "approve_shift_request");
}

const SHIFT_REQUEST_APPROVER_ROLES: ReadonlySet<Role> = new Set([
  "ceo",
  "coo",
  "training_director",
  "hr",
]);

export function isShiftRequestApprover(role: Role): boolean {
  return SHIFT_REQUEST_APPROVER_ROLES.has(role);
}

// Swap approval — ONLY applies to targeted swaps (target_id set); "open"
// swaps stay pure peer-claim, no manager gate. ceo approves any; coo/
// training_director/hr require BOTH the requester and the chosen target to
// be in their own group (safer than requester-only — avoids a manager
// reassigning a shift belonging to someone entirely outside their group),
// checked dynamically via group_permissions. technical never approves
// swaps (view-only everywhere, consistent with its role elsewhere in this
// app). Mirrors can_approve_swap_request() in
// 0048_group_permissions_sql_functions.sql (permission literal
// 'approve_swap') — keep both in sync.
export function canApproveSwapRequestFor(
  approverRole: Role,
  requesterRole: Role,
  targetRole: Role,
  permissions: GroupPermissions
): boolean {
  if (approverRole === "ceo") return true;
  return (
    hasGroupPermission(permissions, approverRole, requesterRole, "approve_swap") &&
    hasGroupPermission(permissions, approverRole, targetRole, "approve_swap")
  );
}

// Front-line roles a new user can self-select at signup (RegisterForm) —
// everything else (management/approver roles: ceo, coo, training_director,
// hr, technical) must be granted by an existing manager via Staff Table,
// never self-chosen. Order matches how they're listed in the dropdown.
// Mirrors the whitelist in handle_new_user() —
// 0020_self_signup_role.sql — keep both in sync: that SQL function is the
// actual security boundary (never trust this TS list alone, since signup
// metadata is client-controlled).
export const SELF_SIGNUP_ROLES = [
  "teacher",
  "operations_staff",
  "student_affairs",
  "teaching_assistant",
  "collaborator",
  "customer_care",
] as const;

export type SelfSignupRole = (typeof SELF_SIGNUP_ROLES)[number];

// Calendar-follow-sidebar grouping (2026-08: universal). Every role now
// sees the same fixed tile breakdown that only ceo/technical used to get —
// a pure display taxonomy, not an access boundary (calendar view is
// unrestricted for everyone now, see getCalendarScope above). "Kỹ thuật"
// stays merged inside "Quản lý" rather than its own tile (confirmed
// design choice, not an oversight). This no longer reads from
// group_permissions at all — the old coo/training_director/hr dynamic
// single-tile branch (keyed off the 'view_calendar' permission type) and
// the "no group feature" null fallback for everyone else are both gone.
export type CalendarFollowGroup = { key: string; label: string; roles: ReadonlySet<Role> };

const CALENDAR_TEACHER_ONLY: ReadonlySet<Role> = new Set(["teacher"]);
const CALENDAR_COLLABORATOR_ONLY: ReadonlySet<Role> = new Set(["collaborator"]);
const CALENDAR_TEACHING_ASSISTANT_ONLY: ReadonlySet<Role> = new Set(["teaching_assistant"]);
const CALENDAR_STUDENT_AFFAIRS_ONLY: ReadonlySet<Role> = new Set(["student_affairs"]);
const CALENDAR_OPERATIONS_ONLY: ReadonlySet<Role> = new Set(["hr", "customer_care", "operations_staff"]);
const CALENDAR_MANAGEMENT_ROLES: ReadonlySet<Role> = new Set([
  "ceo",
  "coo",
  "training_director",
  "hr",
  "technical",
]);

export function getCalendarFollowGroups(): CalendarFollowGroup[] {
  return [
    { key: "management", label: "Quản lý", roles: CALENDAR_MANAGEMENT_ROLES },
    { key: "operations", label: "Vận hành", roles: CALENDAR_OPERATIONS_ONLY },
    { key: "training", label: "Đào tạo", roles: CALENDAR_TEACHER_ONLY },
    { key: "student_affairs", label: "Quản sinh", roles: CALENDAR_STUDENT_AFFAIRS_ONLY },
    { key: "teaching_assistant", label: "Trợ giảng", roles: CALENDAR_TEACHING_ASSISTANT_ONLY },
    { key: "collaborators", label: "CTV", roles: CALENDAR_COLLABORATOR_ONLY },
  ];
}

// Attendance edit/delete: ceo/technical manage everyone's records (incl.
// old ones, to clean up erroneous check-ins); coo/training_director/hr only
// their own group's people (dynamically, via group_permissions).
// Deliberately NOT reusing isLeaveApprover — this is a net-new capability
// for technical, which approves no leave today. Mirrors
// can_manage_attendance_for() in 0048_group_permissions_sql_functions.sql
// (permission literal 'manage_attendance') — keep both in sync.
export function canManageAttendanceFor(viewerRole: Role, targetRole: Role, permissions: GroupPermissions): boolean {
  if (viewerRole === "ceo" || viewerRole === "technical") return true;
  return hasGroupPermission(permissions, viewerRole, targetRole, "manage_attendance");
}

// Attendance summary visibility (/manager's "Tổng hợp chấm công" table and
// its per-person detail popup): ceo/technical see everyone; coo/
// training_director/hr see target roles granted `view_attendance` in
// group_permissions (e.g. coo gains read-only visibility of student_affairs
// and teaching_assistant without widening StaffTable, shift creation, or
// request approvals). Everyone else is always denied. Mirrors
// can_view_attendance_summary() in 0096_view_attendance_permission.sql —
// keep both in sync.
export function canViewAttendanceSummaryFor(
  viewerRole: Role,
  targetRole: Role,
  permissions: GroupPermissions
): boolean {
  if (viewerRole === "ceo" || viewerRole === "technical") return true;
  return hasGroupPermission(permissions, viewerRole, targetRole, "view_attendance");
}

// Who can open the /manager page at all: manager-tier roles, plus HR for
// its own scoped "Nhóm HR" section (HR itself isn't manager-tier — no
// MANAGER_ROLES/is_manager() access — it just gets a narrow view+approve
// slice of this page, same shape as COO's "Nhóm vận hành" section).
export function canAccessManagerPage(role: Role): boolean {
  return isManagerRole(role) || role === "hr";
}

// Ai được thấy đơn CHỜ DUYỆT của người khác ngay trên lưới lịch.
//
// Hẹp hơn quyền duyệt một cách có chủ ý. HR / COO / Giám Đốc Đào Tạo vẫn
// duyệt đơn của nhóm mình như cũ — qua danh sách "Cần xét duyệt" ở sidebar và
// trang /manager. Nhưng lưới lịch là nơi cả trung tâm nhìn chung, không phải
// chỗ phơi đơn nghỉ phép hay giải trình công của đồng nghiệp. Người gửi thì
// luôn thấy đơn của chính mình, bất kể vai trò.
export function canSeeOthersPendingOnCalendar(role: Role): boolean {
  return role === "ceo" || role === "technical";
}

// Ai được tạo liên kết đặt lại mật khẩu cho người khác.
//
// Hẹp nhất trong app, hẹp hơn cả isManagerRole: liên kết này mở đường vào
// TÀI KHOẢN của một người — lịch làm, chấm công, đơn từ của họ. Kể cả khi
// người tạo không bao giờ thấy mật khẩu, việc phát ra được một đường vào là
// đủ để giới hạn ở đúng hai vai trò chịu trách nhiệm hệ thống.
export function canResetStaffPassword(role: Role): boolean {
  return role === "ceo" || role === "technical";
}

// Tạo LIÊN KẾT đặt lại mật khẩu cho một người cụ thể (createPasswordResetLinkAction).
// Như canResetStaffPassword, cộng thêm: tài khoản CEO chỉ CEO mới tạo được
// liên kết. Trước đây luồng liên kết không kiểm đối tượng nên Kỹ thuật tạo
// được liên kết vào tài khoản CEO — tức chiếm được tài khoản cao nhất. Luồng
// PIN/mật khẩu tạm đã chặn việc này sẵn qua canResetStaffTarget.
// actorRole là credentialRole (lib/ceo-grants.ts). Người được cấp quyền CEO
// (0099) không bao giờ tạo được liên kết cho tài khoản CEO thật, kể cả khi đã
// bật can_reset_credentials (lúc đó credentialRole = "ceo").
export function canCreateResetLinkFor(actorRole: Role, targetRole: Role, actorHasCeoGrant = false): boolean {
  if (!canResetStaffPassword(actorRole)) return false;
  if (targetRole !== "ceo") return true;
  return actorRole === "ceo" && !actorHasCeoGrant;
}

// Đặt lại mật khẩu/PIN cho một người cụ thể: người làm phải có quyền chung
// (canResetStaffPassword) VÀ đối tượng phải có vai thấp hơn hẳn trong
// ROLE_HIERARCHY. Không ai đặt lại được cho CEO, ngoại trừ chính CEO — nếu
// không, một tài khoản Kỹ thuật bị lộ sẽ chiếm được mọi tài khoản. Vai không
// nằm trong ROLE_HIERARCHY (vd. lễ tân) coi như thấp nhất.
export function canResetStaffTarget(
  actorRole: Role,
  actorId: string,
  targetRole: Role,
  targetId: string
): boolean {
  if (!canResetStaffPassword(actorRole)) return false;
  if (actorRole === "ceo" && (targetRole === "ceo" ? actorId === targetId : true)) return true;
  if (targetRole === "ceo") return false;
  const rank = (r: Role) => {
    const i = ROLE_HIERARCHY.indexOf(r);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  return rank(targetRole) > rank(actorRole);
}

// Who edits the national-holiday list (table `holidays`, 0080). Deliberately
// narrower than isManagerRole(): a holiday is a company-wide, calendar-wide
// fact, not a per-group one, so COO/Giám Đốc Đào Tạo/HR get no say. Mirrors
// the holidays_write_ceo_technical RLS policy in 0080_holidays.sql — keep
// both in sync.
export function canManageHolidays(role: Role): boolean {
  return role === "ceo" || role === "technical";
}
