"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { MultiSelectBranches } from "@/components/ui/multi-select-branches";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  updateStaffBranchesAction,
  updateStaffRoleAction,
  updateStaffSecondaryRoleAction,
  updateStaffCoversReceptionAction,
  deactivateStaffAction,
  createPasswordResetLinkAction,
} from "@/actions/staff";
import { resetStaffPasswordAction, resetStaffPinAction } from "@/actions/pin-recovery";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { canResetStaffPassword } from "@/lib/roles";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  ROLE_HIERARCHY,
  ROLE_LABELS,
  SECONDARY_ROLE_BY_PRIMARY,
  SECONDARY_ROLE_ELIGIBLE_ROLES,
  canChangeStaffRole,
  canTouchCeoRole,
  canCoverReception,
  canCreateResetLinkFor,
  isManagerRole,
} from "@/lib/roles";
import type { Branch, Profile, Role } from "@/types";
import TableScroller from "@/components/manager/TableScroller";

type StaffRow = Pick<
  Profile,
  | "id"
  | "full_name"
  | "phone"
  | "role"
  | "secondary_role"
  | "covers_reception"
  | "branch_ids"
  | "deactivated_at"
>;

export default function StaffTable({
  staff,
  branches,
  currentUserId,
  currentUserRole,
  credentialUserRole,
  currentUserHasCeoGrant,
}: {
  staff: StaffRow[];
  branches: Branch[];
  currentUserId: string;
  currentUserRole: Role;
  // Vai trò xét quyền đặt lại mật khẩu/PIN (credentialRole trong
  // lib/ceo-grants.ts) — có thể khác currentUserRole với người được cấp CEO.
  credentialUserRole: Role;
  // Quyền CEO đến từ bảng cấp (0099), không phải role thật: không đụng được
  // role ceo và không tạo liên kết cho tài khoản CEO.
  currentUserHasCeoGrant: boolean;
}) {
  const canAssignCeo = canTouchCeoRole(currentUserRole, currentUserHasCeoGrant);
  const canDeactivate = currentUserRole === "technical";
  const canResetPassword = canResetStaffPassword(credentialUserRole);

  return (
    <TableScroller visibleRows={10}>
      <table className="w-full text-sm max-lg:block">
        <thead className="bg-muted/50 text-left text-muted-foreground max-lg:hidden">
          <tr>
            <th className="px-4 py-2 font-medium">Họ tên</th>
            <th className="px-4 py-2 font-medium">Điện thoại</th>
            <th className="px-4 py-2 font-medium">Vai trò</th>
            <th className="px-4 py-2 font-medium">Cơ sở</th>
            {/* Cùng điều kiện với ô dữ liệu bên dưới, nếu không thì TGĐ thấy
                nút nhưng cột mất đầu đề và bảng lệch một ô. */}
            {(canDeactivate || canResetPassword) && (
              <th className="px-4 py-2 font-medium">Trạng thái</th>
            )}
          </tr>
        </thead>
        <tbody className="max-lg:block">
          {staff.map((member) => (
            <tr key={member.id} className="border-t max-lg:block max-lg:space-y-2 max-lg:px-4 max-lg:py-3">
              <td className="px-4 py-2 font-medium max-lg:block max-lg:px-0 max-lg:py-0">
                {member.full_name}
                {member.id === currentUserId && (
                  <span className="ml-1 text-xs font-normal text-muted-foreground">(bạn)</span>
                )}
                {member.deactivated_at && (
                  <Badge variant="outline" className="ml-2 align-middle">
                    Đã vô hiệu hoá
                  </Badge>
                )}
                {/* Số điện thoại chui xuống dưới tên khi cột riêng bị ẩn. */}
                {member.phone && (
                  <span className="block text-xs font-normal text-muted-foreground lg:hidden">
                    {member.phone}
                  </span>
                )}
              </td>
              <td className="px-4 py-2 text-muted-foreground max-lg:hidden">{member.phone || "—"}</td>
              <RoleAndBranchCells
                member={member}
                branches={branches}
                canChangeRole={
                  canChangeStaffRole(currentUserRole, currentUserId, member.id) &&
                  (member.role !== "ceo" || canAssignCeo)
                }
                canAssignCeo={canAssignCeo}
              />
              {(canDeactivate || canResetPassword) && (
                <td className="px-4 py-2 max-lg:block max-lg:px-0 max-lg:py-0">
                  {member.id === currentUserId ? (
                    <span className="text-xs text-muted-foreground">—</span>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {canResetPassword &&
                        canCreateResetLinkFor(credentialUserRole, member.role, currentUserHasCeoGrant) && (
                        <ResetPasswordButton member={member} />
                      )}
                      {canResetPassword && <ResetPinPasswordButton member={member} />}
                      {canDeactivate && <DeactivateButton member={member} />}
                    </div>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroller>
  );
}

// Đường đặt lại mật khẩu không qua email.
//
// Supabase của dự án đang dùng dịch vụ email mặc định, vốn có giới hạn gắt và
// chính Supabase ghi rõ là không dành cho production — nên luồng "quên mật
// khẩu" tự phục vụ không đáng tin với hơn 20 nhân viên. Ở đây quản trị viên
// tạo liên kết rồi tự gửi qua Lark.
//
// Liên kết hiện ra để COPY chứ không tự mở: người bấm nút không phải người
// cần đổi mật khẩu, mở ra là tự đăng nhập vào tài khoản của nhân viên.
function ResetPasswordButton({ member }: { member: StaffRow }) {
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const [isPending, startTransition] = useTransition();

  function generate() {
    setError("");
    setLink("");
    setOpen(true);
    startTransition(async () => {
      const result = await createPasswordResetLinkAction(member.id);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setLink(result.data.link);
    });
  }

  return (
    <>
      <Button size="sm" variant="outline" disabled={isPending} onClick={generate}>
        {isPending ? "Đang tạo..." : "Đặt lại mật khẩu"}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Đặt lại mật khẩu — {member.full_name}</DialogTitle>
            <DialogDescription>
              Gửi liên kết này cho nhân viên qua Lark. Họ bấm vào và tự đặt mật khẩu mới — bạn không
              nhìn thấy mật khẩu của họ.
            </DialogDescription>
          </DialogHeader>

          {error && <p className="text-sm text-destructive">{error}</p>}

          {link && (
            <div className="space-y-3">
              <textarea
                readOnly
                rows={3}
                value={link}
                onFocus={(e) => e.currentTarget.select()}
                className="w-full rounded-md border bg-muted/40 p-2 font-mono text-xs"
              />
              <Button
                type="button"
                className="w-full"
                onClick={async () => {
                  await navigator.clipboard.writeText(link);
                  toast.success("Đã sao chép liên kết");
                }}
              >
                Sao chép liên kết
              </Button>
              <p className="text-xs text-muted-foreground">
                Liên kết chỉ dùng được <b>một lần</b> và hết hạn sau một giờ. Đừng tự bấm vào —
                bấm là bạn đăng nhập vào tài khoản của nhân viên đó.
              </p>
            </div>
          )}

          {!link && !error && <p className="text-sm text-muted-foreground">Đang tạo liên kết...</p>}
        </DialogContent>
      </Dialog>
    </>
  );
}

// Đặt lại PIN / mật khẩu trực tiếp (không qua liên kết).
//
// "Đặt lại PIN" = XOÁ PIN: lần quên mật khẩu kế tiếp, nhân viên tự đặt PIN
// mới (chỉ cần đúng email). Mật khẩu tạm do quản lý gõ rồi báo cho nhân viên
// qua Lark; nhân viên nên đổi ngay ở trang cá nhân.
function ResetPinPasswordButton({ member }: { member: StaffRow }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isPending, startTransition] = useTransition();

  function resetPin() {
    setError("");
    startTransition(async () => {
      const result = await resetStaffPinAction(member.id);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success("Đã xoá PIN. Lần quên mật khẩu tới nhân viên sẽ tự đặt PIN mới.");
    });
  }

  function resetPassword() {
    setError("");
    startTransition(async () => {
      const result = await resetStaffPasswordAction({ profile_id: member.id, password });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setPassword("");
      toast.success("Đã đặt mật khẩu tạm. Hãy báo cho nhân viên qua Lark.");
    });
  }

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        PIN &amp; mật khẩu
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>PIN &amp; mật khẩu — {member.full_name}</DialogTitle>
            <DialogDescription>
              Xoá PIN để nhân viên tự đặt PIN mới ở lần quên mật khẩu kế tiếp, hoặc đặt mật khẩu tạm.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <Button type="button" variant="outline" className="w-full" disabled={isPending} onClick={resetPin}>
              Xoá PIN của nhân viên
            </Button>

            <div className="space-y-1.5">
              <Label htmlFor={`temp-password-${member.id}`}>Mật khẩu tạm</Label>
              <Input
                id={`temp-password-${member.id}`}
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Tối thiểu 8 ký tự, có chữ hoa, chữ thường và chữ số.
              </p>
            </div>
            <Button type="button" className="w-full" disabled={isPending || !password} onClick={resetPassword}>
              Đặt mật khẩu tạm
            </Button>

            {error && <p className="text-sm text-destructive">{error}</p>}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

// Deactivation is reversible, so the confirm copy and button label both
// switch based on current state — this doubles as the reactivate control.
function DeactivateButton({ member }: { member: StaffRow }) {
  const [deactivatedAt, setDeactivatedAt] = useState(member.deactivated_at);
  const [isPending, startTransition] = useTransition();
  const isDeactivated = Boolean(deactivatedAt);

  function handleConfirm() {
    const next = !isDeactivated;
    startTransition(async () => {
      const result = await deactivateStaffAction(member.id, next);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setDeactivatedAt(next ? new Date().toISOString() : null);
      toast.success(next ? "Đã vô hiệu hoá tài khoản" : "Đã kích hoạt lại tài khoản");
    });
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={isPending}>
          {isDeactivated ? "Kích hoạt lại" : "Vô hiệu hoá"}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {isDeactivated ? "Kích hoạt lại tài khoản?" : "Vô hiệu hoá tài khoản?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {isDeactivated
              ? `${member.full_name} sẽ đăng nhập lại được như bình thường.`
              : `${member.full_name} sẽ không đăng nhập được nữa. Toàn bộ ca làm, đơn từ và chấm công cũ vẫn được giữ nguyên — có thể kích hoạt lại bất cứ lúc nào.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Huỷ</AlertDialogCancel>
          <AlertDialogAction
            variant={isDeactivated ? "default" : "destructive"}
            disabled={isPending}
            onClick={handleConfirm}
          >
            {isDeactivated ? "Kích hoạt lại" : "Vô hiệu hoá"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// Role and branch are edited together because they're not independent: the
// 4 manager-tier roles run every cơ sở at once, so switching a person into
// one of those roles must also clear their branch assignments — not just
// hide the picker, or a manager promoted from front-line staff would stay
// silently locked to their old branches everywhere else in the app.
function RoleAndBranchCells({
  member,
  branches,
  canChangeRole,
  canAssignCeo,
}: {
  member: StaffRow;
  branches: Branch[];
  // Chỉ Tổng Giám Đốc đổi được vai trò, và không cho tự đổi của chính mình
  // (canChangeStaffRole; DB chặn thật ở 0100).
  canChangeRole: boolean;
  // Chỉ CEO thật mới gán được role ceo (canTouchCeoRole; 0100).
  canAssignCeo: boolean;
}) {
  const [role, setRole] = useState<Role>(member.role);
  const [secondaryRole, setSecondaryRole] = useState<Role | null>(member.secondary_role);
  const [coversReception, setCoversReception] = useState(member.covers_reception);
  const [branchIds, setBranchIds] = useState<string[]>(member.branch_ids);
  const [isPending, startTransition] = useTransition();

  function handleRoleChange(value: string) {
    const previousRole = role;
    const next = value as Role;
    setRole(next);
    // Optimistic mirror of the DB auto-clear trigger (0051) — avoids a
    // checked box lingering for a pairing that's about to become invalid.
    if (secondaryRole && !SECONDARY_ROLE_ELIGIBLE_ROLES.has(next)) setSecondaryRole(null);
    // Same optimistic mirror for kiêm lễ tân — protect_profile_privileges
    // (0085) clears it server-side when the new role cannot cover reception.
    if (coversReception && !canCoverReception(next)) setCoversReception(false);
    startTransition(async () => {
      const result = await updateStaffRoleAction(member.id, next);
      if (!result.ok) {
        setRole(previousRole);
        toast.error(result.error);
        return;
      }
      toast.success("Đã cập nhật vai trò");

      if (isManagerRole(next) && branchIds.length > 0) {
        const branchResult = await updateStaffBranchesAction(member.id, []);
        if (branchResult.ok) setBranchIds([]);
      }
    });
  }

  function handleSecondaryRoleChange(checked: boolean) {
    const previous = secondaryRole;
    const next = checked ? (SECONDARY_ROLE_BY_PRIMARY[role] ?? null) : null;
    setSecondaryRole(next);
    startTransition(async () => {
      const result = await updateStaffSecondaryRoleAction(member.id, next);
      if (!result.ok) {
        setSecondaryRole(previous);
        toast.error(result.error);
        return;
      }
      toast.success(checked ? "Đã thêm vai trò kiêm nhiệm" : "Đã bỏ vai trò kiêm nhiệm");
    });
  }

  function handleCoversReceptionChange(checked: boolean) {
    const previous = coversReception;
    setCoversReception(checked);
    startTransition(async () => {
      const result = await updateStaffCoversReceptionAction(member.id, checked);
      if (!result.ok) {
        setCoversReception(previous);
        toast.error(result.error);
        return;
      }
      toast.success(checked ? "Đã thêm kiêm lễ tân" : "Đã bỏ kiêm lễ tân");
    });
  }

  function handleBranchesChange(next: string[]) {
    const previous = branchIds;
    setBranchIds(next);
    startTransition(async () => {
      const result = await updateStaffBranchesAction(member.id, next);
      if (!result.ok) {
        setBranchIds(previous);
        toast.error(result.error);
        return;
      }
      toast.success("Đã cập nhật cơ sở");
    });
  }

  return (
    <>
      <td className="px-4 py-2 max-lg:block max-lg:px-0 max-lg:py-0">
        <Select value={role} onValueChange={handleRoleChange} disabled={isPending || !canChangeRole}>
          <SelectTrigger size="sm" className="w-44 max-lg:w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ROLE_HIERARCHY.filter((r) => r !== "ceo" || canAssignCeo || r === role).map((r) => (
              <SelectItem key={r} value={r}>
                {ROLE_LABELS[r]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {SECONDARY_ROLE_ELIGIBLE_ROLES.has(role) && (
          <label className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              className="h-3.5 w-3.5 rounded border-input"
              checked={secondaryRole === SECONDARY_ROLE_BY_PRIMARY[role]}
              disabled={isPending}
              onChange={(e) => handleSecondaryRoleChange(e.target.checked)}
            />
            Kiêm {ROLE_LABELS[SECONDARY_ROLE_BY_PRIMARY[role]!]}
          </label>
        )}
        {/* Ô tick riêng, không phải một giá trị của ô trên: một quản sinh có
            thể vừa kiêm trợ giảng vừa kiêm lễ tân — ba vai trò. Đó chính là lý
            do covers_reception là cột riêng chứ không nhét vào secondary_role. */}
        {canCoverReception(role) && (
          <label className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              className="h-3.5 w-3.5 rounded border-input"
              checked={coversReception}
              disabled={isPending}
              onChange={(e) => handleCoversReceptionChange(e.target.checked)}
            />
            Kiêm {ROLE_LABELS.receptionist}
          </label>
        )}
      </td>
      <td className="px-4 py-2 max-lg:block max-lg:px-0 max-lg:py-0">
        {isManagerRole(role) ? (
          <span className="text-xs text-muted-foreground">Toàn hệ thống</span>
        ) : (
          <MultiSelectBranches
            branches={branches}
            value={branchIds}
            onChange={handleBranchesChange}
            disabled={isPending}
            placeholder="Chưa gán"
          />
        )}
      </td>
    </>
  );
}
