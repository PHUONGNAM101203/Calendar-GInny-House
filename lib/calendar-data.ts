import { cache } from "react";
import { unstable_cache } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { canAccessManagerPage, isShiftRequestApprover } from "@/lib/roles";
import type {
  AttendanceCorrectionDetailed,
  LeaveRequestDetailed,
  Profile,
  Role,
  ShiftRequestDetailed,
  SwapRequestDetailed,
} from "@/types";

export const BRANCH_MEMBERS_CACHE_TAG = "branch-members";
export const SHARED_CUSTOM_CALENDARS_CACHE_TAG = "shared-custom-calendars";

export type CalendarBranchMember = Pick<
  Profile,
  "id" | "full_name" | "role" | "secondary_role" | "covers_reception" | "branch_ids"
>;

export type SharedCustomCalendarMeta = {
  id: string;
  owner_id: string;
  owner_name: string;
  name: string;
  color: string;
  created_at: string;
};

type RawBranchMemberRow = {
  id: string;
  full_name: string;
  role: Role;
  secondary_role: Role | null;
  covers_reception: boolean;
  profile_branches: { branch_id: string }[] | null;
};

// Every active authenticated user sees the exact same non-monitoring staff
// directory on `/calendar` (`can_view_shift_calendar()` returns `true` for all
// roles). Carries no PII (no email/phone/PIN) and is only called after
// `requireProfile()`. Short 60s TTL keeps all replicas in sync while
// `updateTag(BRANCH_MEMBERS_CACHE_TAG)` invalidates immediately on staff edits.
export const getBranchMembers = unstable_cache(
  async (): Promise<CalendarBranchMember[]> => {
    const { data } = await supabaseAdmin
      .from("profiles")
      .select("id, full_name, role, secondary_role, covers_reception, profile_branches(branch_id)")
      .eq("is_monitoring_account", false)
      .order("full_name");

    return ((data as RawBranchMemberRow[] | null) ?? []).map((m) => ({
      id: m.id,
      full_name: m.full_name,
      role: m.role,
      secondary_role: m.secondary_role,
      covers_reception: m.covers_reception,
      branch_ids: (m.profile_branches ?? []).map((pb) => pb.branch_id),
    }));
  },
  ["branch-members"],
  { revalidate: 60, tags: [BRANCH_MEMBERS_CACHE_TAG] }
);

type RawSharedCalendarRow = {
  id: string;
  owner_id: string;
  name: string;
  color: string;
  created_at: string;
  owner: { full_name: string } | { full_name: string }[] | null;
};

// Company-wide shared custom calendars (`is_shared = true`) + owner display
// name. Matches `list_shared_custom_calendars()` (which is already SECURITY
// DEFINER so every viewer sees the owner's name); `is_subscribed` is joined
// per-user from the viewer's own `custom_calendar_subscriptions` rows.
export const getSharedCustomCalendarsMeta = unstable_cache(
  async (): Promise<SharedCustomCalendarMeta[]> => {
    const { data } = await supabaseAdmin
      .from("custom_calendars")
      .select("id, owner_id, name, color, created_at, owner:profiles!custom_calendars_owner_id_fkey(full_name)")
      .eq("is_shared", true);

    return ((data as RawSharedCalendarRow[] | null) ?? [])
      .map((row) => {
        const ownerObj = Array.isArray(row.owner) ? row.owner[0] : row.owner;
        return {
          id: row.id,
          owner_id: row.owner_id,
          owner_name: ownerObj?.full_name ?? "",
          name: row.name,
          color: row.color,
          created_at: row.created_at,
        };
      })
      .sort(
        (a, b) =>
          a.owner_name.localeCompare(b.owner_name, "vi") || a.name.localeCompare(b.name, "vi")
      );
  },
  ["shared-custom-calendars"],
  { revalidate: 60, tags: [SHARED_CUSTOM_CALENDARS_CACHE_TAG] }
);

// Explicit column lists — omit `updated_at` and resolved-only columns while
// keeping every field required by `SwapRequestDetailed`, `ShiftRequestDetailed`,
// `AttendanceCorrectionDetailed`, and `buildNotifications()`.
const PENDING_SWAP_SELECT = `
  id, branch_id, requester_id, requester_shift_id, target_id, target_shift_id, status, message, responder_id, resolved_at, created_at,
  requester:profiles!requester_id(id, full_name, role),
  target:profiles!target_id(id, full_name, role),
  requester_shift:shifts!requester_shift_id(id, start_at, end_at),
  target_shift:shifts!target_shift_id(id, start_at, end_at)
`;

const PENDING_SHIFT_REQUEST_SELECT = `
  id, profile_id, branch_id, start_at, end_at, note, status, responder_id, resolved_at, created_at, shift_type, covering_role, replaces_shift_id, prev_start_at, prev_end_at, prev_branch_id,
  profile:profiles!profile_id(id, full_name, role),
  branch:branches!branch_id(id, name),
  replaced_shift:shifts!replaces_shift_id(start_at, end_at)
`;

const PENDING_ATTENDANCE_CORRECTION_SELECT = `
  id, profile_id, shift_id, attendance_id, issue_type, kind, actual_check_in_at, requested_check_in_at, actual_check_out_at, requested_check_out_at, reason, status, responder_id, resolved_at, created_at,
  profile:profiles!profile_id(id, full_name, role),
  shift:shifts!shift_id(id, start_at, end_at),
  attendance:attendance!attendance_id(id, check_in_at, check_out_at)
`;

// Per-request React `cache()` helpers shared between `app/(app)/layout.tsx`
// (notification bell) and `app/(app)/calendar/page.tsx` (grid + sidebar).
// Previously both ran separate queries on the same tables — and layout omitted
// `.eq("status", "pending")`, forcing full-table RLS scans on resolved rows.
// All queries below still execute with the viewer's JWT so RLS remains the
// real security boundary.

export const getPendingShiftSwaps = cache(async (): Promise<SwapRequestDetailed[]> => {
  const supabase = await createClient();
  const { data } = await supabase
    .from("shift_swap_requests")
    .select(PENDING_SWAP_SELECT)
    .eq("status", "pending")
    .order("created_at", { ascending: false });
  return (data as unknown as SwapRequestDetailed[]) ?? [];
});

export const getPendingShiftRequests = cache(
  async (profileId: string, role: Role): Promise<ShiftRequestDetailed[]> => {
    const supabase = await createClient();
    let query = supabase
      .from("shift_requests")
      .select(PENDING_SHIFT_REQUEST_SELECT)
      .eq("status", "pending")
      .order("created_at", { ascending: false });

    // Non-approvers (everyone outside ceo/coo/training_director/hr/technical)
    // can only ever see their own rows under `shift_requests_select`. Naming
    // `profile_id` explicitly lets Postgres use `shift_requests_profile_idx`
    // and short-circuit RLS before evaluating `can_approve_shift_request()`
    // across every profile (19ms → ~0.2ms).
    if (!isShiftRequestApprover(role) && role !== "technical") {
      query = query.eq("profile_id", profileId);
    }

    const { data } = await query;
    return (data as unknown as ShiftRequestDetailed[]) ?? [];
  }
);

export const getPendingAttendanceCorrections = cache(
  async (profileId: string, role: Role): Promise<AttendanceCorrectionDetailed[]> => {
    const supabase = await createClient();
    let query = supabase
      .from("attendance_corrections")
      .select(PENDING_ATTENDANCE_CORRECTION_SELECT)
      .eq("status", "pending")
      .order("created_at", { ascending: false });

    // Front-line roles can only ever see their own rows under
    // `attendance_corrections_select` (`can_view_profile` only grants access
    // to ceo/technical/coo/training_director/hr). Explicit `profile_id` lets
    // Postgres short-circuit RLS without per-row `can_view_profile()` calls.
    if (!canAccessManagerPage(role)) {
      query = query.eq("profile_id", profileId);
    }

    const { data } = await query;
    return (data as unknown as AttendanceCorrectionDetailed[]) ?? [];
  }
);

export const getPendingLeaveRequestsForBell = cache(async (): Promise<LeaveRequestDetailed[]> => {
  const supabase = await createClient();
  const { data } = await supabase
    .from("leave_requests")
    .select(
      "id, profile_id, branch_id, start_date, end_date, reason, status, request_type, start_time, end_time, responder_id, resolved_at, created_at, profile:profiles!profile_id(id, full_name)"
    )
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(15);
  return (data as unknown as LeaveRequestDetailed[]) ?? [];
});
