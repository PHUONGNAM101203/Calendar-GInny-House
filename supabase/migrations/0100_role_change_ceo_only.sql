-- Chỉ Tổng Giám Đốc (và service_role) được đổi profiles.role; không ai tự đổi
-- vai trò của chính mình.
--
-- LỖ ĐANG VÁ: protect_profile_privileges() (0001 → 0085) cho qua TOÀN BỘ
-- câu UPDATE khi người gọi is_manager(), và policy profiles_update_manager
-- (0002) cho manager-tier sửa MỌI dòng profiles — kể cả dòng của chính họ. Hệ
-- quả: bất kỳ tài khoản coo / training_director / technical nào cũng gọi
-- thẳng PostgREST `update profiles set role = 'ceo' where id = <mình>` và tự
-- thành Tổng Giám Đốc. RLS WITH CHECK không thấy old.role nên không chặn được
-- ở policy; phải chặn ở trigger.
--
-- CÁCH LÀM: chỉ THÊM một trigger BEFORE UPDATE mới, không sửa hàm/policy cũ,
-- để bản lùi chỉ là DROP (xem cuối file).
--
-- THỨ TỰ TRIGGER (quan trọng): Postgres chạy các trigger BEFORE cùng loại
-- theo thứ tự TÊN. "profiles_protect_privileges" < "profiles_role_change_ceo_only"
-- nên trigger cũ chạy trước. Với người không phải quản lý, trigger cũ đã lặng
-- lẽ trả new.role về old.role, nên trigger này thấy role không đổi và bỏ qua —
-- hành vi cũ của nhân viên thường giữ nguyên (không lỗi, chỉ không đổi). Với
-- quản lý, trigger cũ cho qua, trigger này báo lỗi rõ ràng thay vì lặng lẽ
-- hoàn tác, để app hiện đúng lý do. Đổi tên một trong hai trigger thì phải
-- giữ thứ tự này.
--
-- Chỉ so role bằng IS DISTINCT FROM: câu UPDATE gửi lại nguyên dòng (role
-- không đổi) như updateProfileAction, đổi kiêm nhiệm, kiêm lễ tân, cơ sở...
-- vẫn chạy như trước. secondary_role / covers_reception vẫn do quản lý sửa:
-- CHECK constraint (0085) giới hạn chúng, không thể dùng để lên ceo.
--
-- PHỐI HỢP VỚI 0099_ceo_power_grants (PR #5, đã gộp): trigger dùng
-- public.is_ceo() cho việc đổi role NÓI CHUNG. Từ 0099, is_ceo() có thêm
-- nhánh "có dòng cấp quyền CEO còn hiệu lực", nên người được cấp quyền CEO
-- đổi được role của người khác như CEO.
--
-- NGOẠI LỆ: gán hoặc gỡ role 'ceo' (old.role = 'ceo' hoặc new.role = 'ceo')
-- chỉ CEO THẬT (profiles.role = 'ceo' của người gọi, KHÔNG tính dòng cấp) và
-- service_role làm được. Lý do: nếu người có grant gán được 'ceo', họ đặt một
-- tài khoản phụ (tự đăng ký ở /register) thành CEO thật, rồi tài khoản phụ đó
-- đặt ngược role của họ thành 'ceo' — thu hồi grant xong họ vẫn là CEO vĩnh
-- viễn. Grant được thiết kế để thu hồi được; role 'ceo' thì không. Hạ CEO thật
-- xuống cũng khoá được chủ tài khoản cao nhất. Vì vậy nhánh này đọc thẳng
-- profiles.role, không gọi is_ceo(). Hàm là SECURITY DEFINER để lần đọc đó
-- không phụ thuộc RLS của người gọi (auth.uid() vẫn là người gọi).
-- Phía app khớp ở lib/roles.ts canChangeStaffRoleTo / canTouchCeoRole.

-- Bỏ qua kiểm tra khi không có JWT (auth.role() null: kết nối thẳng bằng
-- postgres, chạy migration qua Management API) — xem bài học ở 0085: migration
-- chạy với auth.uid() null, không được để trigger chặn chính migration.

create or replace function public.guard_profile_role_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.role is not distinct from old.role then
    return new;
  end if;

  if auth.role() is null or auth.role() = 'service_role' then
    return new;
  end if;

  if old.id = auth.uid() then
    raise exception 'role_change_self_forbidden: Không thể tự đổi vai trò của chính mình'
      using errcode = '42501';
  end if;

  if not public.is_ceo() then
    raise exception 'role_change_ceo_only: Chỉ Tổng Giám Đốc mới được đổi vai trò'
      using errcode = '42501';
  end if;

  -- Gán hoặc gỡ role 'ceo': chỉ CEO thật, không tính quyền CEO được cấp (0099).
  if (old.role = 'ceo' or new.role = 'ceo')
     and not exists (
       select 1 from public.profiles p
       where p.id = auth.uid() and p.role = 'ceo'
     ) then
    raise exception 'role_change_real_ceo_only: Chỉ Tổng Giám Đốc thật mới được gán hoặc gỡ vai trò Tổng Giám Đốc'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists profiles_role_change_ceo_only on public.profiles;
create trigger profiles_role_change_ceo_only
  before update on public.profiles
  for each row execute function public.guard_profile_role_change();

-- BẢN LÙI (đã chạy thử trên DB cục bộ):
--   drop trigger if exists profiles_role_change_ceo_only on public.profiles;
--   drop function if exists public.guard_profile_role_change();
