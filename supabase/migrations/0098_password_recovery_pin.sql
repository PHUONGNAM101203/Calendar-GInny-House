-- Quên mật khẩu bằng PIN 6 số (không gửi email/liên kết).
--
-- Ba bảng, TẤT CẢ bật RLS và KHÔNG có policy nào + thu hồi mọi quyền của
-- anon/authenticated: chỉ máy chủ (service_role, qua auth.admin / supabaseAdmin
-- trong server action) mới đọc/ghi được. PIN không bao giờ lưu rõ: cột
-- pin_hash là mã băm scrypt + pepper tính ở server (lib/pin-recovery/pin.ts).
--
-- Chạy lại được (IF NOT EXISTS / OR REPLACE), không sửa migration cũ.

create table if not exists public.password_recovery_pins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  pin_hash text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Mỗi lần thử ghi 1 dòng (scope: recover/change_pin = PIN/mật khẩu sai, step = nhập
-- email ở bước 1, set_pin = đặt PIN lần đầu); email_key là sha256 của email đã chuẩn hoá
-- (không lưu email thô của người lạ gõ vào). Dùng để khoá 5 lần sai / 15 phút.
create table if not exists public.password_recovery_attempts (
  id bigint generated always as identity primary key,
  email_key text not null,
  ip text not null default '',
  scope text not null default 'recover'
    check (scope in ('recover', 'change_pin', 'step', 'set_pin')),
  created_at timestamptz not null default now()
);

create index if not exists password_recovery_attempts_email_idx
  on public.password_recovery_attempts (email_key, created_at desc);
create index if not exists password_recovery_attempts_email_ip_idx
  on public.password_recovery_attempts (email_key, ip, created_at desc);

-- Nhật ký sự kiện. KHÔNG bao giờ ghi PIN hay mã băm vào đây.
create table if not exists public.password_recovery_events (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users(id) on delete set null,
  actor_id uuid references auth.users(id) on delete set null,
  event text not null check (event in (
    'pin_set',
    'pin_changed',
    'pin_reset_by_manager',
    'password_reset',
    'password_reset_by_manager',
    'locked'
  )),
  ip text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists password_recovery_events_user_idx
  on public.password_recovery_events (user_id, created_at desc);

alter table public.password_recovery_pins enable row level security;
alter table public.password_recovery_attempts enable row level security;
alter table public.password_recovery_events enable row level security;

-- Không tạo policy => anon/authenticated bị chặn hoàn toàn bởi RLS; thu hồi
-- thêm quyền bảng để chắc chắn kể cả khi sau này ai đó lỡ thêm policy.
revoke all on public.password_recovery_pins from anon, authenticated;
revoke all on public.password_recovery_attempts from anon, authenticated;
revoke all on public.password_recovery_events from anon, authenticated;
revoke all on sequence public.password_recovery_attempts_id_seq from anon, authenticated;
revoke all on sequence public.password_recovery_events_id_seq from anon, authenticated;

-- Cấp quyền tường minh cho service_role (không dựa vào default privileges của
-- từng bản Supabase: bản tự host/CLI mới có thể không tự cấp, khi đó server
-- sẽ báo "permission denied").
grant select, insert, update, delete on public.password_recovery_pins to service_role;
grant select, insert, update, delete on public.password_recovery_attempts to service_role;
grant select, insert, update, delete on public.password_recovery_events to service_role;
grant usage, select on sequence public.password_recovery_attempts_id_seq to service_role;
grant usage, select on sequence public.password_recovery_events_id_seq to service_role;

-- Tra user theo email (email nằm ở auth.users, admin API không có "get by email").
-- SECURITY DEFINER nên PHẢI khoá quyền gọi: Postgres mặc định cấp EXECUTE cho
-- PUBLIC, và Supabase còn cấp thẳng cho anon/authenticated — thu hồi cả ba,
-- chỉ service_role được chạy. (Bài học 04/12: VPS từng cấp thừa quyền anon.)
create or replace function public.pin_recovery_find_user(p_email text)
returns table (user_id uuid, deactivated boolean)
language sql
security definer
set search_path = public, auth
as $$
  select u.id, (p.deactivated_at is not null)
  from auth.users u
  left join public.profiles p on p.id = u.id
  where lower(u.email) = lower(p_email)
  limit 1
$$;

revoke all on function public.pin_recovery_find_user(text) from public;
revoke all on function public.pin_recovery_find_user(text) from anon, authenticated;
grant execute on function public.pin_recovery_find_user(text) to service_role;

-- Đăng xuất mọi phiên của một người sau khi đặt lại mật khẩu (admin.signOut của
-- supabase-js cần JWT của người đó, không nhận user id). Xoá phiên cùng refresh
-- token: phiên cũ không làm mới được nữa. Cùng quy tắc khoá quyền như trên.
create or replace function public.pin_recovery_revoke_sessions(p_user_id uuid)
returns void
language sql
security definer
set search_path = public, auth
as $$
  delete from auth.refresh_tokens where user_id::text = p_user_id::text;
  delete from auth.sessions where user_id = p_user_id;
$$;

revoke all on function public.pin_recovery_revoke_sessions(uuid) from public;
revoke all on function public.pin_recovery_revoke_sessions(uuid) from anon, authenticated;
grant execute on function public.pin_recovery_revoke_sessions(uuid) to service_role;
