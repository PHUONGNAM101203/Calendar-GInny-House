"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { requireManager } from "@/lib/auth";
import { emitNotifications } from "@/lib/notifications-emit";
import { ROLE_LABELS, canChangeStaffRole, canChangeStaffRoleTo, canCreateResetLinkFor, canResetStaffPassword } from "@/lib/roles";
import { credentialRole } from "@/lib/ceo-grants";
import type { ActionResult, Role } from "@/types";

// Every notification in this file is addressed to the staff member whose
// profile changed, never to the manager who changed it — a manager editing
// their own row (all three actions below allow it) would otherwise be told
// about their own click. Each emit site checks profileId !== manager.id.
const STAFF_PROFILE_URL = "/account";

// Branch membership lives in profile_branches, which set_profile_branches
// replaces wholesale — so the previous set has to be read BEFORE the RPC
// runs; afterwards it is gone. Names, not ids, are baked into the body so it
// still reads correctly to a human.
async function readBranchState(
  supabase: Awaited<ReturnType<typeof createClient>>,
  profileId: string
): Promise<{ currentIds: string[]; nameById: Map<string, string> }> {
  const [memberships, branches] = await Promise.all([
    supabase.from("profile_branches").select("branch_id").eq("profile_id", profileId),
    // Queried directly rather than through lib/branches.ts's getBranches(),
    // which filters out the synthetic REMOTE row — this is a name lookup, so
    // it must resolve whatever id is actually on the row.
    supabase.from("branches").select("id, name"),
  ]);

  return {
    currentIds: ((memberships.data as { branch_id: string }[]) ?? []).map((m) => m.branch_id),
    nameById: new Map(
      ((branches.data as { id: string; name: string }[]) ?? []).map((b) => [b.id, b.name])
    ),
  };
}

function listBranchNames(ids: string[], nameById: Map<string, string>): string {
  const names = ids
    .map((id) => nameById.get(id) ?? "cơ sở không xác định")
    .sort((a, b) => a.localeCompare(b, "vi"));
  return names.length ? names.join(", ") : "chưa có cơ sở nào";
}

function sameBranchSet(a: string[], b: string[]): boolean {
  const left = [...new Set(a)].sort();
  const right = [...new Set(b)].sort();
  return left.length === right.length && left.every((id, i) => id === right[i]);
}

export async function updateStaffBranchesAction(
  profileId: string,
  branchIds: string[]
): Promise<ActionResult> {
  const manager = await requireManager();
  const supabase = await createClient();
  const before = await readBranchState(supabase, profileId);

  const { error } = await supabase.rpc("set_profile_branches", {
    p_profile_id: profileId,
    p_branch_ids: branchIds,
  });

  if (error) return { ok: false, error: "Không thể cập nhật cơ sở" };

  revalidatePath("/manager");
  revalidatePath("/calendar");
  // Where someone is expected to show up for work — silent until now.
  // A no-op save (the picker re-submitting the same set) emits nothing.
  if (profileId !== manager.id && !sameBranchSet(before.currentIds, branchIds)) {
    const from = listBranchNames(before.currentIds, before.nameById);
    const to = listBranchNames(branchIds, before.nameById);
    // See actions/leave.ts's requestLeaveAction for why after() is required.
    after(() =>
      emitNotifications([
        {
          profileId,
          kind: "branches_changed",
          title: "Cơ sở làm việc của bạn đã thay đổi",
          body: `${manager.full_name} đã đổi cơ sở làm việc của bạn từ ${from} sang ${to}.`,
          url: STAFF_PROFILE_URL,
          relatedId: profileId,
        },
      ])
    );
  }
  return { ok: true, data: undefined };
}

// Thông báo cho lỗi từ trigger profiles_role_change_ceo_only (0100). Lớp
// chặn sớm bên dưới đã bắt các trường hợp này; đây là lưới cuối khi app và DB
// lệch nhau (vd. quyền CEO vừa bị thu hồi giữa chừng).
function mapStaffRoleError(message: string): string {
  if (message.includes("role_change_self_forbidden")) return "Không thể tự đổi vai trò của chính mình";
  if (message.includes("role_change_ceo_only")) return "Chỉ Tổng Giám Đốc mới được đổi vai trò";
  if (message.includes("role_change_real_ceo_only")) {
    return "Chỉ Tổng Giám Đốc thật mới được gán hoặc gỡ vai trò Tổng Giám Đốc";
  }
  return "Không thể cập nhật vai trò";
}

export async function updateStaffRoleAction(
  profileId: string,
  role: Role
): Promise<ActionResult> {
  const manager = await requireManager();
  if (!canChangeStaffRole(manager.role, manager.id, profileId)) {
    return {
      ok: false,
      error:
        profileId === manager.id
          ? "Không thể tự đổi vai trò của chính mình"
          : "Chỉ Tổng Giám Đốc mới được đổi vai trò",
    };
  }
  const supabase = await createClient();
  // Read before the update: afterwards the old role is gone, and a message
  // that only names the new one tells the person nothing they can act on.
  const { data: before } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", profileId)
    .maybeSingle<{ role: Role }>();
  if (!before) return { ok: false, error: "Không tìm thấy nhân viên" };
  // Gán/gỡ role ceo: chỉ CEO thật (DB chặn thật ở 0100, role_change_real_ceo_only).
  const actor = { role: manager.role, id: manager.id, hasCeoGrant: manager.has_ceo_grant };
  if (!canChangeStaffRoleTo(actor, profileId, before.role, role)) {
    return { ok: false, error: "Chỉ Tổng Giám Đốc thật mới được gán hoặc gỡ vai trò Tổng Giám Đốc" };
  }
  // Same "read the row back" requirement as updateStaffBranchAction above —
  // a manager changing someone else's role also goes through the
  // profiles_update_manager RLS policy, and a bare .update() would silently
  // no-op instead of erroring if that policy were ever missing.
  const { data, error } = await supabase
    .from("profiles")
    .update({ role })
    .eq("id", profileId)
    .select("id, role")
    .maybeSingle();

  if (error) return { ok: false, error: mapStaffRoleError(error.message) };
  if (!data || data.role !== role) {
    return {
      ok: false,
      error: "Không có quyền cập nhật vai trò — hãy chắc chắn đã chạy đủ các migration mới nhất",
    };
  }

  revalidatePath("/manager");
  revalidatePath("/calendar");
  // A role change moves what this person may do, whose leave they approve and
  // which shifts they can be given — they are entitled to hear it named.
  if (profileId !== manager.id && before && before.role !== role) {
    const previousRole = before.role;
    after(() =>
      emitNotifications([
        {
          profileId,
          kind: "role_changed",
          title: "Vai trò của bạn đã thay đổi",
          body: `${manager.full_name} đã đổi vai trò của bạn từ ${ROLE_LABELS[previousRole]} sang ${ROLE_LABELS[role]}.`,
          url: STAFF_PROFILE_URL,
          relatedId: profileId,
        },
      ])
    );
  }
  return { ok: true, data: undefined };
}

// Display/grouping only — never authorization (see lib/roles.ts's
// getRoleLabel comment). The CHECK constraint in migration 0051 is the
// real validation authority; mapStaffSecondaryRoleError translates its
// violation into the one Vietnamese message a manager could actually hit
// through this UI (the checkbox only ever appears for eligible roles, so
// this is a race-condition backstop, not the primary gate).
function mapStaffSecondaryRoleError(message: string): string {
  if (message.includes("profiles_secondary_role_valid_pair")) {
    return "Chỉ Giáo viên hoặc Quản sinh mới có thể kiêm nhiệm Trợ giảng";
  }
  return "Không thể cập nhật vai trò kiêm nhiệm";
}

// Null when nothing changed — the picker re-submitting the same value emits
// nothing. Added/removed/swapped each read differently, so they get their own
// sentence rather than one "X → Y" template with an empty side.
function describeSecondaryRoleChange(
  previous: Role | null,
  next: Role | null,
  actorName: string
): string | null {
  if (previous === next) return null;
  if (!next) {
    return previous ? `${actorName} đã gỡ vai trò kiêm nhiệm ${ROLE_LABELS[previous]} của bạn.` : null;
  }
  if (!previous) return `${actorName} đã thêm vai trò kiêm nhiệm ${ROLE_LABELS[next]} cho bạn.`;
  return `${actorName} đã đổi vai trò kiêm nhiệm của bạn từ ${ROLE_LABELS[previous]} sang ${ROLE_LABELS[next]}.`;
}

export async function updateStaffSecondaryRoleAction(
  profileId: string,
  secondaryRole: Role | null
): Promise<ActionResult> {
  const manager = await requireManager();
  const supabase = await createClient();
  const { data: before } = await supabase
    .from("profiles")
    .select("secondary_role")
    .eq("id", profileId)
    .maybeSingle<{ secondary_role: Role | null }>();

  const { data, error } = await supabase
    .from("profiles")
    .update({ secondary_role: secondaryRole })
    .eq("id", profileId)
    .select("id, secondary_role")
    .maybeSingle();

  if (error) return { ok: false, error: mapStaffSecondaryRoleError(error.message) };
  if (!data || data.secondary_role !== secondaryRole) {
    return {
      ok: false,
      error: "Không có quyền cập nhật vai trò kiêm nhiệm — hãy chắc chắn đã chạy đủ các migration mới nhất",
    };
  }

  revalidatePath("/manager");
  revalidatePath("/calendar");
  // Kiêm nhiệm decides, among other things, whether attendance reminders
  // apply to them (isReceptionistExempt) — worth naming in both directions.
  const body =
    profileId === manager.id || !before
      ? null
      : describeSecondaryRoleChange(before.secondary_role, secondaryRole, manager.full_name);
  if (body) {
    after(() =>
      emitNotifications([
        {
          profileId,
          kind: "secondary_role_changed",
          title: "Vai trò kiêm nhiệm của bạn đã thay đổi",
          body,
          url: STAFF_PROFILE_URL,
          relatedId: profileId,
        },
      ])
    );
  }
  return { ok: true, data: undefined };
}

// "Kiêm lễ tân" — its own action rather than another value of
// updateStaffSecondaryRoleAction, because it is its own column (0085): a quản
// sinh can hold kiêm trợ giảng AND kiêm lễ tân at the same time, which one
// secondary_role column cannot express.
//
// The write is checked by reading the value back, same as the sibling action:
// RLS refusing an update returns success with zero rows affected, so a blind
// update would show "Đã cập nhật" while nothing actually changed.
export async function updateStaffCoversReceptionAction(
  profileId: string,
  coversReception: boolean
): Promise<ActionResult> {
  const manager = await requireManager();
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("profiles")
    .update({ covers_reception: coversReception })
    .eq("id", profileId)
    .select("id, covers_reception")
    .maybeSingle<{ id: string; covers_reception: boolean }>();

  if (error) {
    // The CHECK constraint fires when the primary role cannot cover reception.
    return {
      ok: false,
      error: error.message.includes("profiles_covers_reception_valid")
        ? "Vai trò này không được kiêm lễ tân"
        : "Không thể cập nhật kiêm lễ tân",
    };
  }
  if (!data || data.covers_reception !== coversReception) {
    return {
      ok: false,
      error: "Không có quyền cập nhật kiêm lễ tân — hãy chắc chắn đã chạy đủ các migration mới nhất",
    };
  }

  revalidatePath("/manager");
  revalidatePath("/calendar");

  // Turning this on for a quản sinh also starts holding them to clock-in
  // reminders (isReceptionistExempt), so it is worth telling them either way.
  if (profileId !== manager.id) {
    after(() =>
      emitNotifications([
        {
          profileId,
          kind: "secondary_role_changed",
          title: "Vai trò kiêm nhiệm của bạn đã thay đổi",
          body: coversReception
            ? `${manager.full_name} đã thêm "kiêm lễ tân" cho bạn`
            : `${manager.full_name} đã bỏ "kiêm lễ tân" của bạn`,
          url: STAFF_PROFILE_URL,
          relatedId: profileId,
        },
      ])
    );
  }
  return { ok: true, data: undefined };
}

// Soft-delete only — reversible, keeps every shift/request/attendance row
// intact for history. Login is blocked in requireProfile() (lib/auth.ts),
// not here. Restricted to technical, unlike updateStaffBranchesAction above
// which any manager-tier role can call (role changes are CEO-only, 0100) —
// deactivation is a much larger blast radius than a role/branch edit.
// Tạo liên kết đặt lại mật khẩu dùng một lần, KHÔNG gửi email.
//
// Supabase của dự án đang dùng dịch vụ email mặc định — chính Supabase ghi
// rõ nó có giới hạn gắt và không dành cho production, nên luồng "quên mật
// khẩu" tự phục vụ không đáng tin với hơn 20 nhân viên. Đây là đường thứ hai,
// không phụ thuộc email: quản trị viên tạo liên kết rồi gửi cho nhân viên qua
// Lark.
//
// generateLink chứ không phải đặt thẳng một mật khẩu tạm: người tạo liên kết
// không bao giờ biết mật khẩu của nhân viên. Họ chỉ phát ra một lần vào, còn
// mật khẩu do chính chủ đặt ở /doi-mat-khau.
export async function createPasswordResetLinkAction(
  profileId: string
): Promise<ActionResult<{ link: string; email: string }>> {
  const manager = await requireManager();
  // credentialRole: người được cấp quyền CEO mà chưa bật can_reset_credentials
  // thì xét như role thật (0099).
  if (!canResetStaffPassword(credentialRole(manager))) {
    return { ok: false, error: "Chỉ Tổng Giám Đốc và Kỹ thuật mới tạo được liên kết này" };
  }
  // Đọc role đối tượng bằng admin client để RLS không làm "không thấy dòng"
  // thành "được phép"; không tìm thấy hồ sơ thì từ chối.
  const { data: targetProfile } = await supabaseAdmin
    .from("profiles")
    .select("role")
    .eq("id", profileId)
    .maybeSingle<{ role: Role }>();
  if (!targetProfile) {
    return { ok: false, error: "Không tìm thấy nhân viên" };
  }
  // Quyền CEO được cấp theo tài khoản (0099) không bao giờ phủ tới tài khoản
  // của chính Tổng Giám Đốc: liên kết này là một đường vào tài khoản, nên
  // người được cấp không được dùng nó để chiếm tài khoản CEO thật (kể cả khi
  // đã bật can_reset_credentials, lúc đó credentialRole trả "ceo"). Luồng PIN
  // đã chặn sẵn việc này qua canResetStaffTarget.
  if (manager.has_ceo_grant && targetProfile.role === "ceo") {
    return { ok: false, error: "Bạn không có quyền tạo liên kết cho tài khoản này" };
  }
  // Tài khoản CEO: chỉ CEO mới tạo được liên kết (canCreateResetLinkFor).
  if (!canCreateResetLinkFor(credentialRole(manager), targetProfile.role)) {
    return { ok: false, error: "Chỉ Tổng Giám Đốc mới tạo được liên kết cho tài khoản Tổng Giám Đốc" };
  }

  // Email không nằm ở profiles mà ở auth.users, nên phải hỏi qua admin API.
  const { data: target, error: lookupError } = await supabaseAdmin.auth.admin.getUserById(profileId);
  if (lookupError || !target.user?.email) {
    return { ok: false, error: "Không tìm thấy email của nhân viên này" };
  }

  const origin = (await headers()).get("origin");
  const { data, error } = await supabaseAdmin.auth.admin.generateLink({
    type: "recovery",
    email: target.user.email,
    options: { redirectTo: `${origin}/auth/callback?next=/doi-mat-khau` },
  });

  if (error || !data.properties?.action_link) {
    return { ok: false, error: "Không tạo được liên kết đặt lại mật khẩu" };
  }

  // Kiểm liên kết TRƯỚC khi đưa cho người dùng.
  //
  // GoTrue đối chiếu redirect_to với danh sách URL được phép của project; không
  // khớp thì nó lặng lẽ thay bằng Site URL. Site URL mặc định là
  // http://localhost:3000, nên cấu hình sai sẽ sinh ra một liên kết trông vẫn
  // bình thường nhưng đưa nhân viên tới máy của chính họ — hỏng mà không ai
  // biết vì sao. Thà chặn ở đây kèm câu chỉ đúng chỗ cần sửa.
  const actionLink = data.properties.action_link;
  const redirectTo = new URL(actionLink).searchParams.get("redirect_to") ?? "";
  if (origin && !redirectTo.startsWith(origin)) {
    return {
      ok: false,
      error:
        `Supabase đang trả liên kết về ${new URL(redirectTo || origin).origin} thay vì ${origin}. ` +
        "Vào Supabase → Authentication → URL Configuration, đặt Site URL thành địa chỉ thật của " +
        "app và thêm nó vào Redirect URLs, rồi thử lại.",
    };
  }

  return { ok: true, data: { link: actionLink, email: target.user.email } };
}

export async function deactivateStaffAction(
  profileId: string,
  deactivate: boolean
): Promise<ActionResult> {
  const manager = await requireManager();
  if (manager.role !== "technical") {
    return { ok: false, error: "Chỉ Kỹ thuật mới có quyền vô hiệu hoá tài khoản" };
  }
  if (profileId === manager.id) {
    return { ok: false, error: "Không thể tự vô hiệu hoá tài khoản của chính mình" };
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("profiles")
    .update({ deactivated_at: deactivate ? new Date().toISOString() : null })
    .eq("id", profileId);

  if (error) return { ok: false, error: "Không thể cập nhật trạng thái tài khoản" };

  revalidatePath("/manager");
  // Deactivation is the one event here the bell cannot actually deliver:
  // requireProfile() (lib/auth.ts) bounces a deactivated profile to
  // /auth/deactivated, so they can never open the header that renders it.
  // The row is still written — emitNotifications mirrors it as a web push in
  // the same call, and push is the only channel that still reaches them; the
  // stored row costs nothing and becomes readable the moment they are
  // reactivated, which is exactly when they want to see why they were locked
  // out. Self-deactivation is already refused above, so actor and subject can
  // never be the same person on either branch.
  // See actions/leave.ts's requestLeaveAction for why after() is required.
  after(() =>
    emitNotifications([
      deactivate
        ? {
            profileId,
            kind: "account_deactivated",
            title: "Tài khoản của bạn đã bị vô hiệu hoá",
            body: `${manager.full_name} đã vô hiệu hoá tài khoản của bạn. Bạn sẽ không thể đăng nhập cho đến khi tài khoản được kích hoạt lại — vui lòng liên hệ quản lý nếu cần hỗ trợ.`,
            // No url: there is nothing in the app they can open right now.
            relatedId: profileId,
          }
        : {
            profileId,
            kind: "account_reactivated",
            title: "Tài khoản của bạn đã được kích hoạt lại",
            body: `${manager.full_name} đã kích hoạt lại tài khoản của bạn. Bạn có thể đăng nhập và sử dụng ứng dụng như bình thường.`,
            url: "/calendar",
            relatedId: profileId,
          },
    ])
  );
  return { ok: true, data: undefined };
}
