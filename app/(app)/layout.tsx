import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { isLeaveApprover, isManagerRole, isShiftRequestApprover } from "@/lib/roles";
import {
  buildNotifications,
  mapStoredNotifications,
  mergeNotifications,
  type StoredNotification,
} from "@/lib/notifications";
import { getGroupPermissions } from "@/lib/permissions-server";
import {
  getPendingAttendanceCorrections,
  getPendingLeaveRequestsForBell,
  getPendingShiftRequests,
  getPendingShiftSwaps,
} from "@/lib/calendar-data";
import AppHeader from "@/components/layout/AppHeader";

export default async function AppShellLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const profile = await requireProfile();
  const isManager = isManagerRole(profile.role);
  // Matches `buildNotifications()` gating exactly: front-line staff can never
  // receive pending leave, attendance-correction, or shift-request approval
  // items in the bell, so skip those queries completely instead of scanning
  // resolved rows and discarding them.
  const seesPendingApprovals = isManager || isLeaveApprover(profile.role);
  const canApproveShiftRequests = isShiftRequestApprover(profile.role);
  const supabase = await createClient();

  const [
    swaps,
    leaves,
    shiftRequests,
    attendanceCorrections,
    { data: storedNotifications },
    // Memoised per request via React `cache()` (never cross-request cached).
    permissions,
  ] = await Promise.all([
    // Shared per request with `/calendar` via React `cache()` and filtered to
    // `status = 'pending'`.
    getPendingShiftSwaps(),
    seesPendingApprovals ? getPendingLeaveRequestsForBell() : Promise.resolve([]),
    canApproveShiftRequests
      ? getPendingShiftRequests(profile.id, profile.role)
      : Promise.resolve([]),
    seesPendingApprovals
      ? getPendingAttendanceCorrections(profile.id, profile.role)
      : Promise.resolve([]),
    // The stored half of the bell (0077) — shift assigned/changed/deleted and
    // the two attendance-cron events, which no request table can express.
    // The .eq is belt-and-braces: policy notifications_select_own already
    // makes it impossible to read anyone else's rows, and that policy is the
    // actual boundary — this only makes the intent obvious at the call site.
    //
    // Read rows are excluded here rather than merely ranked below unread.
    // Ranking would leave them competing for the fixed number of slots
    // forever: the derived half self-expires (a request resolves, or its
    // three-day window passes) but this table has no age cutoff at all, so a
    // row a person has explicitly dismissed would otherwise sit in the bell
    // until something newer pushed it out. Excluding is also the cheaper of
    // the two — `notifications_profile_created_idx` already covers
    // (profile_id, created_at), and this fetches strictly less.
    //
    // The rows themselves are kept, not deleted: read_at is an audit trail of
    // what was sent and when it was acknowledged, which is worth having the
    // first time someone says "I was never told". At ~17 staff the volume
    // does not justify a retention job yet.
    supabase
      .from("notifications")
      .select("id, title, body, url, created_at")
      .eq("profile_id", profile.id)
      .is("read_at", null)
      .order("created_at", { ascending: false })
      .limit(15),
    getGroupPermissions(),
  ]);

  const notifications = mergeNotifications(
    buildNotifications({
      profile,
      swaps,
      leaves,
      shiftRequests,
      attendanceCorrections,
      permissions,
    }),
    mapStoredNotifications((storedNotifications as StoredNotification[]) ?? [])
  );

  return (
    // min-h-0 below is load-bearing, not tidying. A flex item defaults to
    // min-height:auto, meaning it refuses to shrink below its content — so
    // without it this shell grows to fit a tall calendar, body overflows, and
    // the whole page scrolls. That is what made the calendar's day/date header
    // scroll away: nothing was wrong with the header, the internal scroll
    // region simply never engaged, because .rbc-calendar's height:100% had no
    // definite parent height to resolve against.
    // <main> escapes the same trap via overflow-hidden, which already zeroes
    // the automatic minimum size; this div has overflow:visible and needs it
    // spelled out.
    <div className="flex min-h-0 flex-1 flex-col">
      <AppHeader
        fullName={profile.full_name}
        role={profile.role}
        displayRole={profile.display_role}
        notifications={notifications}
        notificationsSeenAt={profile.notifications_seen_at}
      />
      {/* Manager-tier roles (ceo/coo/training_director/technical) never have
          any profile_branches rows by design — they run every cơ sở at once
          (see isManagerRole in lib/roles.ts). Only front-line roles with
          zero branch memberships get the nag; a manager having none isn't a
          data problem. */}
      {profile.branch_ids.length === 0 && !isManager && (
        <div className="border-b bg-destructive/10 px-4 py-2 text-center text-sm text-destructive sm:px-6">
          Bạn chưa được gán cơ sở làm việc. Vui lòng liên hệ quản lý.
        </div>
      )}
      <main className="flex flex-1 flex-col overflow-hidden">{children}</main>
    </div>
  );
}
