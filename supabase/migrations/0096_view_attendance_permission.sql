-- Thêm quyền độc lập `view_attendance` ("Xem chấm công") vào `group_permissions`
-- và cấp cho Giám Đốc Vận Hành (`coo`) với Quản sinh (`student_affairs`) và
-- Trợ giảng (`teaching_assistant`).
--
-- Quyền này CHỈ mở phạm vi đọc của bảng "Tổng hợp chấm công" và popup chi tiết
-- giờ làm / giờ đăng ký trên trang /manager (lọc ở server trong
-- app/(app)/manager/page.tsx qua `canViewAttendanceSummaryFor`). Nó KHÔNG mở
-- bất kỳ quyền quản trị nào khác (sửa nhân sự, xếp ca, duyệt đơn nghỉ/đổi ca/
-- đăng ký ca, sửa chấm công, hay xem lịch sử đơn của nhóm đó).
--
-- Giữ nguyên 100% phạm vi hiển thị hiện có của các quản lý nhóm (`coo`,
-- `training_director`, `hr`) bằng cách seed `view_attendance` từ chính các cặp
-- `(manager_role, target_role)` đang có trong `group_permissions`, rồi bổ sung
-- hai dòng của `coo`.
alter table public.group_permissions
  drop constraint group_permissions_permission_valid;

alter table public.group_permissions
  add constraint group_permissions_permission_valid check (permission in (
    'create_shift',
    'approve_shift_request',
    'approve_swap',
    'approve_leave',
    'manage_attendance',
    'view_calendar',
    'view_attendance'
  ));

insert into public.group_permissions (manager_role, target_role, permission)
select distinct gp.manager_role, gp.target_role, 'view_attendance'
from public.group_permissions gp
on conflict do nothing;

insert into public.group_permissions (manager_role, target_role, permission)
values
  ('coo', 'student_affairs', 'view_attendance'),
  ('coo', 'teaching_assistant', 'view_attendance')
on conflict do nothing;

-- Mirrors `canViewAttendanceSummaryFor()` in lib/roles.ts — keep both in sync.
-- `attendance` SELECT RLS itself remains org-wide via `can_view_shift_calendar`
-- (0069) for calendar clock dots; this predicate is the authoritative DB-layer
-- definition of who may read another role's aggregated attendance summary.
create or replace function public.can_view_attendance_summary(p_target_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select case
    when (select role from public.profiles where id = auth.uid()) in ('ceo', 'technical') then true
    else exists (
      select 1 from public.group_permissions gp
      where gp.manager_role = (select role from public.profiles where id = auth.uid())
        and gp.target_role = (select role from public.profiles where id = p_target_id)
        and gp.permission = 'view_attendance'
    )
  end;
$$;

revoke all on function public.can_view_attendance_summary(uuid) from public, anon;
grant execute on function public.can_view_attendance_summary(uuid) to authenticated;
