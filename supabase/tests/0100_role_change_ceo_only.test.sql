-- Kiểm 0100_role_change_ceo_only.sql trên DB CỤC BỘ (không bao giờ chạy trên
-- DB thật). Chạy:  psql -v ON_ERROR_STOP=1 -U postgres -f <file>
-- Toàn bộ nằm trong một transaction và ROLLBACK ở cuối — không để lại dữ liệu.
-- Mỗi kiểm tra chạy dưới role `authenticated` với JWT giả lập, tức là đi qua
-- đúng RLS (profiles_update_self / profiles_update_manager) và cả hai trigger
-- BEFORE UPDATE như app thật.
--
-- Chạy trên DB CHƯA có 0100 thì phải FAIL ở T01 (lỗ tự nâng quyền còn mở).
-- Chạy được cả khi có hoặc chưa có 0099. Các đường của người có grant CEO
-- (0099) nằm ở 0100_role_change_with_0099.test.sql.
--
-- Chuẩn bị (CHỈ DB cục bộ): Supabase CLI bản mới không tự cấp quyền DML trên
-- bảng public như DB thật đang có. Chạy một lần trước để giống prod:
--   do $$ declare t text; begin
--     for t in select tablename from pg_tables where schemaname='public' loop
--       execute format('grant all on public.%I to anon, authenticated, service_role', t);
--     end loop; end $$;
--   grant all on all sequences in schema public to anon, authenticated, service_role;
\set ON_ERROR_STOP 1
begin;

-- ---------------------------------------------------------------- dữ liệu thử
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
values
  ('00000000-0000-0000-0000-000000010c00', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ceo-0100@example.com', '{"full_name":"CEO (thử)"}', now(), now()),
  ('00000000-0000-0000-0000-000000010c01', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'coo-0100@example.com', '{"full_name":"GĐ VH (thử)"}', now(), now()),
  ('00000000-0000-0000-0000-000000010f01', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'kt-0100@example.com', '{"full_name":"Kỹ thuật (thử)"}', now(), now()),
  ('00000000-0000-0000-0000-000000010d01', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'td-0100@example.com', '{"full_name":"GĐ ĐT (thử)"}', now(), now()),
  ('00000000-0000-0000-0000-000000010e01', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gv1-0100@example.com', '{"full_name":"GV1 (thử)"}', now(), now()),
  ('00000000-0000-0000-0000-000000010e02', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'gv2-0100@example.com', '{"full_name":"GV2 (thử)"}', now(), now()),
  ('00000000-0000-0000-0000-000000010a01', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'qs-0100@example.com', '{"full_name":"Quản sinh (thử)"}', now(), now());

-- service_role đổi role: phải được (T20 kiểm lại dưới role thật).
update public.profiles set role = 'ceo' where id = '00000000-0000-0000-0000-000000010c00';
update public.profiles set role = 'coo' where id = '00000000-0000-0000-0000-000000010c01';
update public.profiles set role = 'technical' where id = '00000000-0000-0000-0000-000000010f01';
update public.profiles set role = 'training_director' where id = '00000000-0000-0000-0000-000000010d01';
update public.profiles set role = 'student_affairs' where id = '00000000-0000-0000-0000-000000010a01';
-- e1, e2 giữ role mặc định 'teacher' (handle_new_user).

create or replace function pg_temp.login(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
$$;

create or replace function pg_temp.check(ok boolean, label text) returns void language plpgsql as $$
begin
  if not ok then raise exception 'FAIL: %', label; end if;
  raise notice 'PASS: %', label;
end $$;

-- Chạy một câu UPDATE, trả về: 'denied:<mã>' nếu bị trigger chặn (42501),
-- ngược lại số dòng bị đổi. Lỗi khác thì để nổi lên (ON_ERROR_STOP).
create or replace function pg_temp.try(sql text) returns text language plpgsql as $$
declare n bigint;
begin
  execute sql;
  get diagnostics n = row_count;
  return n::text;
exception when insufficient_privilege then
  return 'denied:' || split_part(sqlerrm, ':', 1);
end $$;

-- Đọc lại giá trị SAU câu UPDATE trong cùng một lệnh: phải đi qua hàm
-- volatile để lấy snapshot mới (subquery thường dùng snapshot đầu lệnh nên
-- sẽ thấy giá trị cũ).
create or replace function pg_temp.col(p uuid, c text) returns text language plpgsql as $$
declare v text;
begin
  execute format('select %I::text from public.profiles where id = $1', c) into v using p;
  return v;
end $$;

create or replace function pg_temp.role_of(p uuid) returns text language sql as $$
  select pg_temp.col(p, 'role');
$$;

set local role authenticated;

-- ============================================================ quản lý (coo)
select pg_temp.login('00000000-0000-0000-0000-000000010c01');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'ceo' where id = '00000000-0000-0000-0000-000000010c01'$q$) = 'denied:role_change_self_forbidden'
  and pg_temp.role_of('00000000-0000-0000-0000-000000010c01') = 'coo',
  'T01 coo tự đổi role mình thành ceo: bị chặn, role vẫn coo');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'ceo' where id = '00000000-0000-0000-0000-000000010e01'$q$) = 'denied:role_change_ceo_only'
  and pg_temp.role_of('00000000-0000-0000-0000-000000010e01') = 'teacher',
  'T02 coo đổi role người khác thành ceo: bị chặn');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'teaching_assistant' where id = '00000000-0000-0000-0000-000000010e01'$q$) = 'denied:role_change_ceo_only',
  'T03 coo đổi role người khác (không phải ceo): cũng bị chặn');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'coo' where id = '00000000-0000-0000-0000-000000010c00'$q$) = 'denied:role_change_ceo_only'
  and pg_temp.role_of('00000000-0000-0000-0000-000000010c00') = 'ceo',
  'T04 coo hạ role của CEO: bị chặn');
-- Việc hiện tại không liên quan role vẫn làm được.
select pg_temp.check(
  pg_temp.try($q$update public.profiles set full_name = 'GĐ VH sửa tên' where id = '00000000-0000-0000-0000-000000010c01'$q$) = '1',
  'T05 coo sửa tên của mình: được');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set secondary_role = 'teaching_assistant' where id = '00000000-0000-0000-0000-000000010e02'$q$) = '1'
  and pg_temp.col('00000000-0000-0000-0000-000000010e02', 'secondary_role') = 'teaching_assistant',
  'T06 coo bật kiêm trợ giảng cho giáo viên: được');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set covers_reception = true where id = '00000000-0000-0000-0000-000000010a01'$q$) = '1'
  and pg_temp.col('00000000-0000-0000-0000-000000010a01', 'covers_reception') = 'true',
  'T07 coo bật kiêm lễ tân cho quản sinh: được');
-- Gửi lại nguyên role (không đổi) kèm cột khác — kiểu UPDATE cả dòng.
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'teacher', full_name = 'GV2 sửa' where id = '00000000-0000-0000-0000-000000010e02'$q$) = '1',
  'T08 coo UPDATE có role nhưng không đổi giá trị: được');
select public.set_profile_branches('00000000-0000-0000-0000-000000010e02',
  array[(select id from public.branches where code = 'CS1')]);
select pg_temp.check(
  exists (select 1 from public.profile_branches where profile_id = '00000000-0000-0000-0000-000000010e02'),
  'T09 coo gán cơ sở cho giáo viên (set_profile_branches): được');

-- ============================================================ Kỹ thuật
select pg_temp.login('00000000-0000-0000-0000-000000010f01');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'ceo' where id = '00000000-0000-0000-0000-000000010f01'$q$) = 'denied:role_change_self_forbidden',
  'T10 Kỹ thuật tự đổi role mình thành ceo: bị chặn');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'hr' where id = '00000000-0000-0000-0000-000000010e01'$q$) = 'denied:role_change_ceo_only',
  'T11 Kỹ thuật đổi role người khác: bị chặn');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set deactivated_at = now() where id = '00000000-0000-0000-0000-000000010e01'$q$) = '1',
  'T12 Kỹ thuật vô hiệu hoá nhân viên (không đụng role): được');

-- ============================================================ GĐ Đào tạo
select pg_temp.login('00000000-0000-0000-0000-000000010d01');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'ceo' where id = '00000000-0000-0000-0000-000000010d01'$q$) = 'denied:role_change_self_forbidden',
  'T13 GĐ Đào tạo tự đổi role mình thành ceo: bị chặn');

-- ============================================================ CEO
select pg_temp.login('00000000-0000-0000-0000-000000010c00');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'teaching_assistant' where id = '00000000-0000-0000-0000-000000010e01'$q$) = '1'
  and pg_temp.role_of('00000000-0000-0000-0000-000000010e01') = 'teaching_assistant',
  'T14 CEO đổi role người khác: được');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'hr' where id = '00000000-0000-0000-0000-000000010c01'$q$) = '1'
  and pg_temp.role_of('00000000-0000-0000-0000-000000010c01') = 'hr',
  'T15 CEO đổi role của quản lý: được');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'coo' where id = '00000000-0000-0000-0000-000000010c00'$q$) = 'denied:role_change_self_forbidden',
  'T16 CEO tự đổi role của chính mình: bị chặn (không ai tự đổi role)');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set full_name = 'CEO sửa tên' where id = '00000000-0000-0000-0000-000000010c00'$q$) = '1',
  'T17 CEO sửa tên mình: được');
-- CEO thật gán rồi gỡ role ceo của người khác: được (nhánh role_change_real_ceo_only).
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'ceo' where id = '00000000-0000-0000-0000-000000010e02'$q$) = '1'
  and pg_temp.role_of('00000000-0000-0000-0000-000000010e02') = 'ceo'
  and pg_temp.try($q$update public.profiles set role = 'teacher' where id = '00000000-0000-0000-0000-000000010e02'$q$) = '1'
  and pg_temp.role_of('00000000-0000-0000-0000-000000010e02') = 'teacher',
  'T22 CEO thật gán rồi gỡ role ceo của người khác: được');

-- ============================================================ nhân viên thường
select pg_temp.login('00000000-0000-0000-0000-000000010e02');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set full_name = 'GV2 tự sửa', phone = '0900000000' where id = '00000000-0000-0000-0000-000000010e02'$q$) = '1'
  and pg_temp.col('00000000-0000-0000-0000-000000010e02', 'full_name') = 'GV2 tự sửa',
  'T18 giáo viên sửa tên/số điện thoại của mình: được');
-- Hành vi cũ giữ nguyên: trigger cũ lặng lẽ trả role về như cũ, không báo lỗi.
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'ceo' where id = '00000000-0000-0000-0000-000000010e02'$q$) = '1'
  and pg_temp.role_of('00000000-0000-0000-0000-000000010e02') = 'teacher',
  'T19 giáo viên tự đổi role thành ceo: không đổi (như cũ)');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set full_name = 'x' where id = '00000000-0000-0000-0000-000000010c00'$q$) = '0',
  'T21 giáo viên sửa hồ sơ người khác: 0 dòng (RLS, như cũ)');

-- ============================================================ service_role
reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
set local role service_role;
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'operations_staff' where id = '00000000-0000-0000-0000-000000010e02'$q$) = '1'
  and pg_temp.role_of('00000000-0000-0000-0000-000000010e02') = 'operations_staff',
  'T20 service_role đổi role: được');

reset role;
rollback;
