-- Kiểm 0099_ceo_power_grants.sql trên DB CỤC BỘ (không bao giờ chạy trên DB
-- thật). Chạy:  psql -v ON_ERROR_STOP=1 -U postgres -f <file>
-- Toàn bộ nằm trong một transaction và ROLLBACK ở cuối — không để lại dữ liệu.
-- Mỗi kiểm tra chạy dưới role `authenticated` với JWT giả lập, tức là đi qua
-- đúng RLS + hàm SECURITY DEFINER như app thật.
--
-- Chuẩn bị (CHỈ DB cục bộ): Supabase CLI bản mới không tự cấp quyền DML trên
-- bảng public như DB thật đang có. Chạy một lần trước để giống prod (giữ
-- nguyên REVOKE của ceo_power_grants):
--   do $$ declare t text; begin
--     for t in select tablename from pg_tables where schemaname='public' and tablename <> 'ceo_power_grants' loop
--       execute format('grant all on public.%I to anon, authenticated, service_role', t);
--     end loop; end $$;
--   grant all on all sequences in schema public to anon, authenticated, service_role;
--   grant all on public.ceo_power_grants to service_role;
\set ON_ERROR_STOP 1
begin;

-- ---------------------------------------------------------------- dữ liệu thử
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
values
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cuc-thu@example.com', '{"full_name":"Cúc (thử)"}', now(), now()),
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'coo2-thu@example.com', '{"full_name":"GĐ VH khác (thử)"}', now(), now()),
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'hr-thu@example.com', '{"full_name":"HR (thử)"}', now(), now()),
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'td-thu@example.com', '{"full_name":"GĐ ĐT (thử)"}', now(), now()),
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gv1-thu@example.com', '{"full_name":"GV1 (thử)"}', now(), now()),
  ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gv2-thu@example.com', '{"full_name":"GV2 (thử)"}', now(), now());

update public.profiles set role = 'coo' where id in ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2');
update public.profiles set role = 'hr' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set role = 'training_director' where id = '00000000-0000-0000-0000-0000000000d1';
-- e1, e2 giữ role mặc định 'teacher' (handle_new_user) — NGOÀI nhóm coo.

insert into public.profile_branches (profile_id, branch_id)
select p, (select id from public.branches where code = 'CS1')
from unnest(array['00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e2']::uuid[]) p
on conflict do nothing;

-- Cấp quyền CEO cho đúng tài khoản "Cúc (thử)" — giống câu sẽ chạy tay trên
-- DB thật (anh chọn Q512=B: bật cả đặt lại mật khẩu/PIN).
insert into public.ceo_power_grants (profile_id, reason, can_reset_credentials)
values ('00000000-0000-0000-0000-0000000000c1', 'test 0099', true)
on conflict (profile_id) do nothing;

-- Ca của GV1 để thử sửa / chuyển.
insert into public.shifts (id, branch_id, assignee_id, start_at, end_at, note)
values ('00000000-0000-0000-0000-00000000f001', (select id from public.branches where code = 'CS1'),
        '00000000-0000-0000-0000-0000000000e1', '2031-01-06 01:00+00', '2031-01-06 05:00+00', 'ca thu');


-- Đổi người đang "đăng nhập".
create or replace function pg_temp.login(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
$$;

create or replace function pg_temp.check(ok boolean, label text) returns void language plpgsql as $$
begin
  if not ok then raise exception 'FAIL: %', label; end if;
  raise notice 'PASS: %', label;
end $$;

set local role authenticated;

-- ============================================================ chị Cúc (thử)
select pg_temp.login('00000000-0000-0000-0000-0000000000c1');
select pg_temp.check(public.has_ceo_grant(), 'T01 Cúc: has_ceo_grant() = true');
select pg_temp.check(public.is_ceo(), 'T02 Cúc: is_ceo() = true');
select pg_temp.check((select role from public.profiles where id = '00000000-0000-0000-0000-0000000000c1') = 'coo',
                     'T03 Cúc: role trong profiles vẫn là coo (chức danh không đổi)');
select pg_temp.check(public.my_ceo_grant() = '{"can_reset_credentials": true}'::jsonb,
                     'T14 Cúc: my_ceo_grant() báo có kèm đặt lại mật khẩu/PIN');

-- Sửa ca của giáo viên (RLS shifts_update_manager → can_manage_shift_for).
with u as (update public.shifts set note = 'cuc sua' where id = '00000000-0000-0000-0000-00000000f001' returning 1)
select pg_temp.check((select count(*) from u) = 1, 'T04 Cúc: sửa ca của giáo viên được');

-- Xếp người: chuyển ca từ GV1 sang GV2 (USING kiểm người cũ, WITH CHECK người mới).
with u as (update public.shifts set assignee_id = '00000000-0000-0000-0000-0000000000e2'
           where id = '00000000-0000-0000-0000-00000000f001' returning 1)
select pg_temp.check((select count(*) from u) = 1, 'T05 Cúc: chuyển ca GV1 → GV2 được');

-- Tạo ca mới cho giáo viên.
insert into public.shifts (branch_id, assignee_id, start_at, end_at, note)
values ((select id from public.branches where code = 'CS1'), '00000000-0000-0000-0000-0000000000e1',
        '2031-01-07 01:00+00', '2031-01-07 05:00+00', 'cuc tao');
select pg_temp.check(true, 'T06 Cúc: tạo ca cho giáo viên được');

select pg_temp.check(public.can_approve_swap_request('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e2'),
                     'T07 Cúc: duyệt đổi ca giữa 2 giáo viên được');
select pg_temp.check(public.can_approve_shift_request('00000000-0000-0000-0000-0000000000e1'), 'T08 Cúc: duyệt đăng ký ca của giáo viên được');
select pg_temp.check(public.can_manage_attendance_for('00000000-0000-0000-0000-0000000000e1'), 'T09 Cúc: sửa chấm công giáo viên được');
select pg_temp.check(public.can_view_profile('00000000-0000-0000-0000-0000000000e1'), 'T10 Cúc: duyệt nghỉ phép giáo viên (can_view_profile) được');

insert into public.holidays (name, start_date, end_date) values ('Lễ thử Cúc', '2031-02-01', '2031-02-01');
select pg_temp.check(true, 'T11 Cúc: thêm ngày lễ được');

-- Không tự cấp / sửa / xoá dòng cấp quyền được.
do $$ begin
  begin
    insert into public.ceo_power_grants (profile_id, reason) values ('00000000-0000-0000-0000-0000000000c2', 'tu cap');
    raise exception 'FAIL: T12 Cúc chèn được dòng cấp quyền';
  exception when insufficient_privilege then raise notice 'PASS: T12 Cúc: không chèn được ceo_power_grants (permission denied)';
  end;
  begin
    delete from public.ceo_power_grants;
    raise exception 'FAIL: T13 Cúc xoá được dòng cấp quyền';
  exception when insufficient_privilege then raise notice 'PASS: T13 Cúc: không xoá được ceo_power_grants';
  end;
  begin
    update public.ceo_power_grants set can_reset_credentials = true;
    raise exception 'FAIL: T15 Cúc sửa được dòng cấp quyền';
  exception when insufficient_privilege then raise notice 'PASS: T15 Cúc: không tự sửa can_reset_credentials được';
  end;
end $$;

-- ============================================================ GĐ Vận Hành khác (không cấp)
select pg_temp.login('00000000-0000-0000-0000-0000000000c2');
select pg_temp.check(not public.has_ceo_grant(), 'T20 coo2: has_ceo_grant() = false');
select pg_temp.check(not public.is_ceo(), 'T21 coo2: is_ceo() = false');
select pg_temp.check(public.my_ceo_grant() is null, 'T31 coo2: my_ceo_grant() = null');

with u as (update public.shifts set note = 'coo2 sua' where id = '00000000-0000-0000-0000-00000000f001' returning 1)
select pg_temp.check((select count(*) from u) = 0, 'T22 coo2: sửa ca giáo viên bị chặn (0 dòng)');

do $$ begin
  insert into public.shifts (branch_id, assignee_id, start_at, end_at, note)
  values ((select id from public.branches where code = 'CS1'), '00000000-0000-0000-0000-0000000000e1',
          '2031-01-08 01:00+00', '2031-01-08 05:00+00', 'coo2 tao');
  raise exception 'FAIL: T23 coo2 tạo được ca giáo viên';
exception when insufficient_privilege then raise notice 'PASS: T23 coo2: tạo ca giáo viên bị chặn (RLS)';
end $$;

select pg_temp.check(not public.can_approve_swap_request('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e2'),
                     'T24 coo2: duyệt đổi ca giáo viên bị chặn');
select pg_temp.check(not public.can_approve_shift_request('00000000-0000-0000-0000-0000000000e1'), 'T25 coo2: duyệt đăng ký ca giáo viên bị chặn');
select pg_temp.check(not public.can_manage_attendance_for('00000000-0000-0000-0000-0000000000e1'), 'T26 coo2: sửa chấm công giáo viên bị chặn');

do $$ begin
  insert into public.holidays (name, start_date, end_date) values ('Lễ thử coo2', '2031-02-02', '2031-02-02');
  raise exception 'FAIL: T27 coo2 thêm được ngày lễ';
exception when insufficient_privilege then raise notice 'PASS: T27 coo2: thêm ngày lễ bị chặn';
end $$;

select pg_temp.check((select count(*) from public.ceo_power_grants) = 0, 'T28 coo2: không thấy dòng cấp của người khác');

do $$ begin
  insert into public.ceo_power_grants (profile_id, reason) values ('00000000-0000-0000-0000-0000000000c2', 'tu cap');
  raise exception 'FAIL: T29 coo2 tự cấp được';
exception when insufficient_privilege then raise notice 'PASS: T29 coo2: không tự cấp được';
end $$;

-- Quyền nhóm vận hành cũ của coo không đổi (ca tự xếp cho mình — 0089).
insert into public.shifts (branch_id, assignee_id, start_at, end_at, note)
values ((select id from public.branches where code = 'CS1'), '00000000-0000-0000-0000-0000000000c2',
        '2031-01-09 01:00+00', '2031-01-09 05:00+00', 'coo2 tu xep');
select pg_temp.check(true, 'T30 coo2: vẫn tự xếp ca cho mình được (quyền nhóm cũ giữ nguyên)');

-- ============================================================ role khác
select pg_temp.login('00000000-0000-0000-0000-0000000000a1');
with u as (update public.shifts set note = 'hr sua' where id = '00000000-0000-0000-0000-00000000f001' returning 1)
select pg_temp.check((select count(*) from u) = 0, 'T40 HR: sửa ca giáo viên bị chặn');
select pg_temp.check(not public.is_ceo(), 'T41 HR: is_ceo() = false');

select pg_temp.login('00000000-0000-0000-0000-0000000000d1');
select pg_temp.check(not public.can_approve_swap_request('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c2'),
                     'T42 GĐ Đào tạo: duyệt đổi ca của coo bị chặn');

select pg_temp.login('00000000-0000-0000-0000-0000000000e1');
with u as (update public.shifts set note = 'gv sua' where id = '00000000-0000-0000-0000-00000000f001' returning 1)
select pg_temp.check((select count(*) from u) = 0, 'T43 Giáo viên: sửa ca người khác bị chặn');
select pg_temp.check(not public.has_ceo_grant(), 'T44 Giáo viên: has_ceo_grant() = false');

-- Cột can_reset_credentials mặc định false khi INSERT không ghi rõ.
reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
insert into public.ceo_power_grants (profile_id, reason) values ('00000000-0000-0000-0000-0000000000d1', 'thu mac dinh');
set local role authenticated;
select pg_temp.login('00000000-0000-0000-0000-0000000000d1');
select pg_temp.check(public.my_ceo_grant() = '{"can_reset_credentials": false}'::jsonb,
                     'T45 Cấp không ghi rõ: can_reset_credentials mặc định false');
reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
delete from public.ceo_power_grants where profile_id = '00000000-0000-0000-0000-0000000000d1';
set local role authenticated;

-- ============================================================ thu hồi / vô hiệu hoá
reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
update public.profiles set deactivated_at = now() where id = '00000000-0000-0000-0000-0000000000c1';
set local role authenticated;
select pg_temp.login('00000000-0000-0000-0000-0000000000c1');
select pg_temp.check(not public.has_ceo_grant(), 'T50 Cúc bị vô hiệu hoá: mất quyền CEO dù còn dòng cấp');
select pg_temp.check(not public.is_ceo() and public.my_ceo_grant() is null,
                     'T53 Cúc bị vô hiệu hoá: is_ceo() và my_ceo_grant() cũng mất');

reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
update public.profiles set deactivated_at = null where id = '00000000-0000-0000-0000-0000000000c1';
delete from public.ceo_power_grants where profile_id = '00000000-0000-0000-0000-0000000000c1';
set local role authenticated;
select pg_temp.login('00000000-0000-0000-0000-0000000000c1');
select pg_temp.check(not public.is_ceo(), 'T51 Thu hồi (DELETE dòng cấp): Cúc hết is_ceo()');
with u as (update public.shifts set note = 'sau thu hoi' where assignee_id = '00000000-0000-0000-0000-0000000000e2' returning 1)
select pg_temp.check((select count(*) from u) = 0, 'T52 Thu hồi: Cúc không sửa được ca giáo viên nữa');

reset role;
rollback;
\echo ALL 0099 TESTS PASSED
