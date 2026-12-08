-- Kiểm 0100 trên nền 0099_ceo_power_grants. CHỈ DB CỤC BỘ, không bao giờ
-- chạy trên DB thật. Cần: 0001–0099 và 0100. ROLLBACK ở cuối.
-- Chạy:  psql -v ON_ERROR_STOP=1 -U postgres -f <file>
-- Chuẩn bị quyền DML cục bộ: xem đầu 0100_role_change_ceo_only.test.sql (chạy
-- TRƯỚC 0099, nếu không lệnh grant all đè lên revoke của 0099).
--
-- Trọng tâm: người có grant CEO đổi được role khác như CEO, nhưng KHÔNG gán
-- hay gỡ được role 'ceo' — chặn đường "đặt tài khoản phụ thành CEO thật rồi để
-- nó nâng ngược mình" (G08–G11). Trên bản 0100 cũ (dùng is_ceo() cho mọi
-- trường hợp) thì G08 FAIL.
\set ON_ERROR_STOP 1
begin;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at) values
  ('00000000-0000-0000-0000-000000020c00','00000000-0000-0000-0000-000000000000','authenticated','authenticated','ceo-g@example.com','{"full_name":"CEO (thử)"}',now(),now()),
  ('00000000-0000-0000-0000-000000020c01','00000000-0000-0000-0000-000000000000','authenticated','authenticated','cuc-g@example.com','{"full_name":"Có grant (thử)"}',now(),now()),
  ('00000000-0000-0000-0000-000000020c02','00000000-0000-0000-0000-000000000000','authenticated','authenticated','coo2-g@example.com','{"full_name":"GĐ VH khác (không grant)"}',now(),now()),
  ('00000000-0000-0000-0000-000000020e01','00000000-0000-0000-0000-000000000000','authenticated','authenticated','gv-g@example.com','{"full_name":"GV (thử)"}',now(),now()),
  ('00000000-0000-0000-0000-000000020e02','00000000-0000-0000-0000-000000000000','authenticated','authenticated','phu-g@example.com','{"full_name":"Tài khoản phụ (thử)"}',now(),now());
update public.profiles set role = 'ceo' where id = '00000000-0000-0000-0000-000000020c00';
update public.profiles set role = 'coo' where id in ('00000000-0000-0000-0000-000000020c01','00000000-0000-0000-0000-000000020c02');
insert into public.ceo_power_grants (profile_id, reason, can_reset_credentials)
values ('00000000-0000-0000-0000-000000020c01', 'test 0100+0099', true) on conflict (profile_id) do nothing;

create or replace function pg_temp.login(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true); $$;
create or replace function pg_temp.check(ok boolean, label text) returns void language plpgsql as $$
begin if not ok then raise exception 'FAIL: %', label; end if; raise notice 'PASS: %', label; end $$;
create or replace function pg_temp.try(sql text) returns text language plpgsql as $$
declare n bigint; begin execute sql; get diagnostics n = row_count; return n::text;
exception when insufficient_privilege then return 'denied:' || split_part(sqlerrm, ':', 1); end $$;
create or replace function pg_temp.role_of(p uuid) returns text language plpgsql as $$
declare v text; begin select role::text into v from public.profiles where id = p; return v; end $$;

set local role authenticated;

-- ============================================================ người có grant
select pg_temp.login('00000000-0000-0000-0000-000000020c01');
select pg_temp.check(public.is_ceo(), 'G01 có grant: is_ceo() = true');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'teaching_assistant' where id = '00000000-0000-0000-0000-000000020e01'$q$) = '1'
  and pg_temp.role_of('00000000-0000-0000-0000-000000020e01') = 'teaching_assistant',
  'G02 có grant đổi role người khác (không đụng ceo): được');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'ceo' where id = '00000000-0000-0000-0000-000000020c01'$q$) = 'denied:role_change_self_forbidden'
  and pg_temp.role_of('00000000-0000-0000-0000-000000020c01') = 'coo',
  'G03 có grant tự đổi role mình thành ceo: bị chặn');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set full_name = 'Có grant sửa tên' where id = '00000000-0000-0000-0000-000000020c01'$q$) = '1',
  'G04 có grant sửa tên mình: được');

-- Bước 1 của đường vòng: gán ceo cho tài khoản phụ.
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'ceo' where id = '00000000-0000-0000-0000-000000020e02'$q$) = 'denied:role_change_real_ceo_only'
  and pg_temp.role_of('00000000-0000-0000-0000-000000020e02') = 'teacher',
  'G08 có grant gán ceo cho tài khoản phụ: bị chặn, tài khoản phụ vẫn teacher');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'teacher' where id = '00000000-0000-0000-0000-000000020c00'$q$) = 'denied:role_change_real_ceo_only'
  and pg_temp.role_of('00000000-0000-0000-0000-000000020c00') = 'ceo',
  'G09 có grant hạ CEO thật: bị chặn, CEO vẫn ceo');
-- Bước 2 của đường vòng: tài khoản phụ (không lên được ceo) nâng ngược.
select pg_temp.login('00000000-0000-0000-0000-000000020e02');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'ceo' where id = '00000000-0000-0000-0000-000000020c01'$q$) = '0'
  and pg_temp.role_of('00000000-0000-0000-0000-000000020c01') = 'coo',
  'G10 tài khoản phụ nâng người có grant thành ceo: 0 dòng (RLS), vẫn coo');

-- ============================================================ không grant
select pg_temp.login('00000000-0000-0000-0000-000000020c02');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'ceo' where id = '00000000-0000-0000-0000-000000020c02'$q$) = 'denied:role_change_self_forbidden',
  'G05 coo không grant tự nâng: bị chặn');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'hr' where id = '00000000-0000-0000-0000-000000020e01'$q$) = 'denied:role_change_ceo_only',
  'G06 coo không grant đổi role người khác: bị chặn');

-- ============================================================ CEO thật
select pg_temp.login('00000000-0000-0000-0000-000000020c00');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'ceo' where id = '00000000-0000-0000-0000-000000020e02'$q$) = '1'
  and pg_temp.role_of('00000000-0000-0000-0000-000000020e02') = 'ceo'
  and pg_temp.try($q$update public.profiles set role = 'teacher' where id = '00000000-0000-0000-0000-000000020e02'$q$) = '1'
  and pg_temp.role_of('00000000-0000-0000-0000-000000020e02') = 'teacher',
  'G11 CEO thật gán rồi gỡ role ceo: được');

-- ============================================================ service_role
reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
set local role service_role;
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'ceo' where id = '00000000-0000-0000-0000-000000020e02'$q$) = '1'
  and pg_temp.role_of('00000000-0000-0000-0000-000000020e02') = 'ceo'
  and pg_temp.try($q$update public.profiles set role = 'teacher' where id = '00000000-0000-0000-0000-000000020e02'$q$) = '1',
  'G12 service_role gán rồi gỡ role ceo: được');

-- Thu hồi grant → mất quyền đổi role ngay.
reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
delete from public.ceo_power_grants where profile_id = '00000000-0000-0000-0000-000000020c01';
set local role authenticated;
select pg_temp.login('00000000-0000-0000-0000-000000020c01');
select pg_temp.check(
  pg_temp.try($q$update public.profiles set role = 'teacher' where id = '00000000-0000-0000-0000-000000020e01'$q$) = 'denied:role_change_ceo_only',
  'G07 sau khi thu hồi grant đổi role người khác: bị chặn');

reset role;
rollback;
