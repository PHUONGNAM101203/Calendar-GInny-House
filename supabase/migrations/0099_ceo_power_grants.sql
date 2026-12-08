-- Cấp quyền thao tác như Tổng Giám Đốc (ceo) cho TỪNG TÀI KHOẢN, không đổi
-- role/chức danh hiển thị (anh Nam tin 4860: chị Cúc — Giám Đốc Vận Hành —
-- cần sửa ca, xếp người, chuyển ca... y như CEO nhưng vẫn là GĐ Vận Hành).
--
-- Trước migration này mọi quyền "ceo" đều đọc thẳng profiles.role, nên cách
-- duy nhất là đổi role — làm mất chức danh. Bảng dưới đây là danh sách người
-- được cấp; mỗi hàm quyền có nhánh ceo nay thêm đúng một nhánh
-- `public.has_ceo_grant()`. Không đổi gì khác trong thân hàm.
--
-- Migration này KHÔNG cấp quyền cho ai: bảng tạo ra rỗng. Việc cấp cho một
-- tài khoản cụ thể là một câu INSERT riêng, chạy tay sau khi được duyệt.
--
-- Bảo mật:
--   * Không có policy INSERT/UPDATE/DELETE cho authenticated, và quyền ghi bị
--     REVOKE luôn — chỉ postgres/service role ghi được. Đặt cờ trên profiles
--     thì không được: profiles_update_manager cho mọi quản lý (kể cả coo) sửa
--     profiles, tức là tự cấp quyền cho mình.
--   * Người bị vô hiệu hoá (deactivated_at) mất quyền ngay dù còn dòng cấp.
--
-- Mirrors hasCeoGrant / getAuthRole in lib/ceo-grants.ts — keep in sync.

create table if not exists public.ceo_power_grants (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  granted_at timestamptz not null default now(),
  reason text not null check (char_length(reason) between 1 and 500)
);

alter table public.ceo_power_grants enable row level security;

revoke all on table public.ceo_power_grants from anon, authenticated;
grant select on table public.ceo_power_grants to authenticated;

drop policy if exists ceo_power_grants_select on public.ceo_power_grants;
create policy ceo_power_grants_select on public.ceo_power_grants
  for select to authenticated
  using (
    profile_id = (select auth.uid())
    or (select role from public.profiles where id = (select auth.uid())) in ('ceo', 'technical')
  );

create or replace function public.has_ceo_grant()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.ceo_power_grants g
    join public.profiles p on p.id = g.profile_id
    where g.profile_id = auth.uid()
      and p.deactivated_at is null
  );
$$;

revoke all on function public.has_ceo_grant() from public, anon;
grant execute on function public.has_ceo_grant() to authenticated;

-- ---------------------------------------------------------------------------
-- Các hàm quyền có nhánh ceo. Thân hàm giữ nguyên bản mới nhất
-- (0010 is_ceo, 0048, 0079, 0096), chỉ thêm nhánh has_ceo_grant().
-- can_approve_shift_request / can_approve_swap_request đi qua is_ceo() nên
-- tự có quyền, không cần sửa.
-- ---------------------------------------------------------------------------

create or replace function public.is_ceo()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select role = 'ceo' from public.profiles where id = auth.uid()), false)
    or public.has_ceo_grant();
$$;

create or replace function public.can_manage_shift_for(p_target_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select case
    when (select role from public.profiles where id = auth.uid()) in ('ceo', 'technical') then true
    when public.has_ceo_grant() then true
    else exists (
      select 1 from public.group_permissions gp
      where gp.manager_role = (select role from public.profiles where id = auth.uid())
        and gp.target_role = (select role from public.profiles where id = p_target_id)
        and gp.permission = 'create_shift'
    )
  end;
$$;

create or replace function public.can_manage_shift_slots()
returns boolean language sql stable security definer set search_path = public as $$
  select case
    when (select role from public.profiles where id = auth.uid()) in ('ceo', 'technical') then true
    when public.has_ceo_grant() then true
    else exists (
      select 1 from public.group_permissions gp
      where gp.manager_role = (select role from public.profiles where id = auth.uid())
        and gp.permission = 'create_shift'
    )
  end;
$$;

create or replace function public.can_view_profile(p_target_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select case
    when auth.uid() = p_target_id then true
    when (select role from public.profiles where id = auth.uid()) in ('ceo', 'technical') then true
    when public.has_ceo_grant() then true
    else exists (
      select 1 from public.group_permissions gp
      where gp.manager_role = (select role from public.profiles where id = auth.uid())
        and gp.target_role = (select role from public.profiles where id = p_target_id)
        and gp.permission = 'approve_leave'
    )
  end;
$$;

create or replace function public.can_view_profile_calendar(p_target_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select case
    when auth.uid() = p_target_id then true
    when (select role from public.profiles where id = auth.uid()) in ('ceo', 'technical') then true
    when public.has_ceo_grant() then true
    else exists (
      select 1 from public.group_permissions gp
      where gp.manager_role = (select role from public.profiles where id = auth.uid())
        and gp.target_role = (select role from public.profiles where id = p_target_id)
        and gp.permission = 'view_calendar'
    )
  end;
$$;

create or replace function public.can_manage_attendance_for(p_target_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select case
    when (select role from public.profiles where id = auth.uid()) in ('ceo', 'technical') then true
    when public.has_ceo_grant() then true
    else exists (
      select 1 from public.group_permissions gp
      where gp.manager_role = (select role from public.profiles where id = auth.uid())
        and gp.target_role = (select role from public.profiles where id = p_target_id)
        and gp.permission = 'manage_attendance'
    )
  end;
$$;

create or replace function public.can_view_attendance_summary(p_target_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select case
    when (select role from public.profiles where id = auth.uid()) in ('ceo', 'technical') then true
    when public.has_ceo_grant() then true
    else exists (
      select 1 from public.group_permissions gp
      where gp.manager_role = (select role from public.profiles where id = auth.uid())
        and gp.target_role = (select role from public.profiles where id = p_target_id)
        and gp.permission = 'view_attendance'
    )
  end;
$$;

-- Ngày lễ (0080): thêm policy permissive riêng thay vì sửa policy cũ —
-- Postgres OR các policy permissive với nhau.
drop policy if exists holidays_write_ceo_grant_ins on public.holidays;
create policy holidays_write_ceo_grant_ins on public.holidays
  for insert to authenticated with check ((select public.has_ceo_grant()));

drop policy if exists holidays_write_ceo_grant_upd on public.holidays;
create policy holidays_write_ceo_grant_upd on public.holidays
  for update to authenticated
  using ((select public.has_ceo_grant()))
  with check ((select public.has_ceo_grant()));

drop policy if exists holidays_write_ceo_grant_del on public.holidays;
create policy holidays_write_ceo_grant_del on public.holidays
  for delete to authenticated using ((select public.has_ceo_grant()));
