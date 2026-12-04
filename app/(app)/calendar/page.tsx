import { headers, cookies } from "next/headers";
import { parse, isValid, format } from "date-fns";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/auth";
import {
  getVisibleRange,
  type CalendarView,
  type LeaveRequestWithRole,
  type AttendanceWithProfileRole,
} from "@/lib/calendar";
import { canAccessManagerPage, canCreateShiftDirectly, canSeeAllCalendars } from "@/lib/roles";
import { scopePermissionsForRole } from "@/lib/permissions";
import { getGroupPermissions } from "@/lib/permissions-server";
import { getBranches } from "@/lib/branches";
import { getHolidays } from "@/lib/holidays";
import {
  getBranchMembers,
  getPendingAttendanceCorrections,
  getPendingShiftRequests,
  getPendingShiftSwaps,
  getSharedCustomCalendarsMeta,
} from "@/lib/calendar-data";
import ShiftCalendarLoader from "@/components/calendar/ShiftCalendarLoader";
import type {
  CustomCalendar,
  CustomEvent,
  SharedCustomCalendar,
  ShiftSlotDetailed,
  ShiftWithAssignee,
} from "@/types";

// Explicit column lists — omit unused audit/cron columns (`created_at`,
// `updated_at`, `shift_request_id`, `late_checkin_notified_at`,
// `stale_checkout_notified_at`, `auto_closed_at`) to shrink PostgREST JSON
// transfer and RSC Flight payload.
const SHIFTS_SELECT =
  "id, branch_id, assignee_id, start_at, end_at, note, created_by, shift_type, covering_role, series_id, assignee:profiles!assignee_id(id, full_name, color, role)";

const ATTENDANCE_SELECT =
  "id, profile_id, branch_id, shift_id, check_in_at, check_out_at, created_at, profile:profiles!profile_id(id, full_name, role)";

const LEAVE_SELECT =
  "id, profile_id, branch_id, start_date, end_date, reason, status, request_type, start_time, end_time, responder_id, resolved_at, created_at, profile:profiles!profile_id(id, full_name, role)";

const SHIFT_SLOTS_SELECT =
  "id, branch_id, series_id, shift_type, note, start_at, end_at, created_by, created_at, branch:branches!branch_id(id, name)";

// Collapses 4 per-user preference tables (`calendar_follows`,
// `branch_color_overrides`, `custom_calendars`, `custom_calendar_subscriptions`)
// into a single PostgREST request via explicit FK hints, cutting 3 HTTPS/TLS
// round-trips on every calendar load while keeping RLS active on every table.
const USER_CALENDAR_PREFS_SELECT =
  "id, calendar_follows!calendar_follows_follower_id_fkey(followee_id, color, followed), branch_color_overrides!branch_color_overrides_profile_id_fkey(branch_key, color), custom_calendars!custom_calendars_owner_id_fkey(id, owner_id, name, color, is_shared, created_at), custom_calendar_subscriptions!custom_calendar_subscriptions_subscriber_id_fkey(calendar_id)";

type UserCalendarPrefsRow = {
  id: string;
  calendar_follows: { followee_id: string; color: string | null; followed: boolean }[] | null;
  branch_color_overrides: { branch_key: string; color: string }[] | null;
  custom_calendars: CustomCalendar[] | null;
  custom_calendar_subscriptions: { calendar_id: string }[] | null;
};

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; view?: string }>;
}) {
  const [profile, params, headerStore, cookieStore, supabase] = await Promise.all([
    requireProfile(),
    searchParams,
    headers(),
    cookies(),
    createClient(),
  ]);

  // parse(), not new Date(params.date) — the latter reads "yyyy-MM-dd" as
  // UTC midnight, which the client's useCalendarNav no longer does (see
  // that hook for why). Keeping both sides on the same parsing rule avoids
  // the server fetching a different date range than the client displays.
  const parsedDate = params.date ? parse(params.date, "yyyy-MM-dd", new Date()) : new Date();
  const date = isValid(parsedDate) ? parsedDate : new Date();

  // Phones default to the single-day view. Deciding that HERE rather than in a
  // client effect is what removes the visible week→day jump: the effect could
  // only run after hydration, so the browser had already painted a full week
  // grid before navigating away from it.
  //
  // It also stops the phone paying for data it throws away — the server used
  // to fetch a whole week's shifts, then the client immediately re-fetched a
  // single day. On a 3G connection that was the slowest part of opening the
  // calendar.
  //
  // UA sniffing is imprecise, and deliberately so here: the cost of guessing
  // wrong is one tap on the view switcher, and an explicit ?view= in the URL
  // always wins.
  //
  // It's also blind to tablets by design — iPadOS reports itself as a Mac in
  // its User-Agent (Apple's own choice, so sites serve it desktop content),
  // so a real iPad always fails this regex. ShiftCalendar writes the actual
  // matchMedia result into the cal_compact cookie after its first client
  // render, so every visit after the very first one (the overwhelming
  // majority, for a tool staff open daily) gets the correct default with no
  // flash — including tablets, which the UA string alone can never tell us.
  const userAgent = headerStore.get("user-agent") ?? "";
  const isMobileUa = /Android|iPhone|iPod|Windows Phone|webOS|BlackBerry/i.test(userAgent);
  const isCompactHint = cookieStore.get("cal_compact")?.value === "1";
  const view = (params.view as CalendarView) || (isMobileUa || isCompactHint ? "day" : "week");
  const { start, end } = getVisibleRange(date, view);

  const canFollowAll = canSeeAllCalendars();
  const canManageShifts = canCreateShiftDirectly(profile.role);

  let leaveQuery = supabase
    .from("leave_requests")
    .select(LEAVE_SELECT)
    .in("status", ["pending", "approved"])
    .lte("start_date", format(end, "yyyy-MM-dd"))
    .gte("end_date", format(start, "yyyy-MM-dd"));
  // Front-line roles can only see their own leave rows under
  // `leave_select_own_or_manager`; naming `profile_id` explicitly lets
  // Postgres use `leave_profile_idx` and short-circuit RLS.
  if (!canAccessManagerPage(profile.role)) {
    leaveQuery = leaveQuery.eq("profile_id", profile.id);
  }

  const [
    { data: shifts },
    pendingSwaps,
    branchMembers,
    { data: userPrefsData },
    { data: attendance },
    { data: leaveRequests },
    branches,
    sharedCalendarsMeta,
    shiftRequests,
    attendanceCorrections,
    holidays,
    { data: shiftSlots },
    permissions,
  ] = await Promise.all([
    supabase
      .from("shifts")
      .select(SHIFTS_SELECT)
      .gte("start_at", start.toISOString())
      .lte("start_at", end.toISOString())
      .order("start_at"),
    // Shared per-request with `app/(app)/layout.tsx` via React `cache()`.
    getPendingShiftSwaps(),
    // Org-wide reference data cached across requests (60s–3600s) + `updateTag`
    // on mutations; always called behind `requireProfile()`.
    getBranchMembers(),
    supabase
      .from("profiles")
      .select(USER_CALENDAR_PREFS_SELECT)
      .eq("id", profile.id)
      .single(),
    // RLS (can_view_profile) already limits this to what the viewer can
    // see — own records, or their group/all for the manager-tier roles.
    // profile.role added so AttendanceDetailDialog can gate edit/delete
    // buttons with canManageAttendanceFor (see AttendanceWithProfileRole).
    supabase
      .from("attendance")
      .select(ATTENDANCE_SELECT)
      .gte("check_in_at", start.toISOString())
      .lte("check_in_at", end.toISOString()),
    leaveQuery,
    getBranches(),
    getSharedCustomCalendarsMeta(),
    // Shared per-request with `app/(app)/layout.tsx` + `profile_id`-scoped
    // for non-approvers so RLS short-circuits without scanning `profiles`.
    getPendingShiftRequests(profile.id, profile.role),
    // Shared per-request with `app/(app)/layout.tsx` + `profile_id`-scoped
    // for front-line roles so RLS short-circuits without per-row calls.
    getPendingAttendanceCorrections(profile.id, profile.role),
    getHolidays(),
    // Ô ca trống chưa gán người (0079). Skipped entirely for anyone who cannot
    // act on them: shift_slots_select_manager would return an empty set for
    // staff anyway, so this saves the round trip rather than adding a security
    // check — the RLS policy remains the boundary.
    canManageShifts
      ? supabase
          .from("shift_slots")
          .select(SHIFT_SLOTS_SELECT)
          .gte("start_at", start.toISOString())
          .lte("start_at", end.toISOString())
          .order("start_at")
      : Promise.resolve({ data: [] }),
    getGroupPermissions(),
  ]);

  const userPrefs = userPrefsData as UserCalendarPrefsRow | null;
  const followRows = canFollowAll ? (userPrefs?.calendar_follows ?? []) : [];
  // Color is kept even for someone the viewer has since unfollowed — only
  // "followed" rows count toward what's actually shown/ticked.
  const followColors = Object.fromEntries(
    followRows.filter((f) => f.color).map((f) => [f.followee_id, f.color as string])
  );

  // A subscribed calendar sits in the same "Lịch khác" list as an owned one
  // and honours the same show/hide checkbox; CustomCalendarRow tells the two
  // apart by owner_id to decide which affordances to render.
  const subscribedSet = new Set(
    (userPrefs?.custom_calendar_subscriptions ?? []).map((s) => s.calendar_id)
  );
  const sharedRows: SharedCustomCalendar[] = sharedCalendarsMeta.map((c) => ({
    ...c,
    is_subscribed: subscribedSet.has(c.id),
  }));
  const ownedCalendars = userPrefs?.custom_calendars ?? [];
  const subscribedCalendars: CustomCalendar[] = sharedRows
    .filter((c) => c.is_subscribed && c.owner_id !== profile.id)
    .map((c) => ({
      id: c.id,
      owner_id: c.owner_id,
      name: c.name,
      color: c.color,
      is_shared: true,
      created_at: c.created_at,
    }));
  const visibleCalendars = [...ownedCalendars, ...subscribedCalendars];
  const visibleCalendarIds = visibleCalendars.map((c) => c.id);

  // Only query `custom_events` when the viewer actually owns or subscribes to
  // at least one custom calendar — avoids an empty round-trip on every load.
  const visibleCustomEvents: CustomEvent[] =
    visibleCalendarIds.length > 0
      ? (((
          await supabase
            .from("custom_events")
            .select("id, calendar_id, title, start_at, end_at, all_day, created_at")
            .in("calendar_id", visibleCalendarIds)
            .lte("start_at", end.toISOString())
            .gte("end_at", start.toISOString())
        ).data as CustomEvent[] | null) ?? [])
      : [];

  const branchColors = Object.fromEntries(
    (userPrefs?.branch_color_overrides ?? []).map((r) => [r.branch_key, r.color])
  );

  return (
    <ShiftCalendarLoader
      defaultView={view}
      shifts={(shifts as unknown as ShiftWithAssignee[]) ?? []}
      pendingSwaps={pendingSwaps}
      attendance={(attendance as unknown as AttendanceWithProfileRole[]) ?? []}
      leaveRequests={(leaveRequests as unknown as LeaveRequestWithRole[]) ?? []}
      shiftRequests={shiftRequests}
      attendanceCorrections={attendanceCorrections}
      holidays={holidays}
      shiftSlots={(shiftSlots as unknown as ShiftSlotDetailed[]) ?? []}
      branches={branches}
      customCalendars={visibleCalendars}
      sharedCalendars={sharedRows}
      customEvents={visibleCustomEvents}
      currentUserId={profile.id}
      currentUserName={profile.full_name}
      currentUserRole={profile.role}
      currentUserCoversReception={profile.covers_reception}
      canManageShifts={canManageShifts}
      branchMembers={branchMembers}
      canFollowAll={canFollowAll}
      followedIds={followRows.filter((f) => f.followed).map((f) => f.followee_id)}
      followColors={followColors}
      branchColors={branchColors}
      permissions={scopePermissionsForRole(permissions, profile.role)}
    />
  );
}
