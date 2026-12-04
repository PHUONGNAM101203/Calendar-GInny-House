import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { canAccessManagerPage, isShiftRequestApprover } from "@/lib/roles";
import type {
  AttendanceCorrectionDetailed,
  LeaveRequestDetailed,
  Role,
  ShiftRequestDetailed,
  SwapRequestDetailed,
} from "@/types";

// Explicit column lists — omit `updated_at` while keeping every field required
// by `SwapRequestDetailed`, `ShiftRequestDetailed`,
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
// All queries below execute live with the viewer's JWT (no cross-request cache)
// so RLS remains the security boundary and multi-replica writes are immediate.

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
