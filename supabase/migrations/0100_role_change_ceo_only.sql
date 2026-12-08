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
-- PHỐI HỢP VỚI PR #5 (0099_ceo_power_grants): trigger dùng public.is_ceo().
-- Trên main hiện tại is_ceo() = role thật là 'ceo'. Khi 0099 lên, is_ceo()
-- thêm nhánh "có dòng cấp quyền CEO còn hiệu lực", nên người được cấp quyền
-- CEO tự động đổi được role của NGƯỜI KHÁC như CEO, không cần sửa gì ở đây.
-- Nhánh "không tự đổi role của mình" chỉ chặn dòng của chính người được cấp;
-- họ VẪN gán/gỡ được role 'ceo' cho người khác (kể cả một tài khoản thứ hai
-- của mình) — đúng mặc định "người có grant đổi role như CEO", chờ anh Nam
-- quyết có siết thành "chỉ CEO thật đụng tới role ceo" hay không. Migration này KHÔNG phụ thuộc
-- 0099 (is_ceo() có từ 0010); đánh số 0100 để không đụng số 0099 của PR #5.
--
-- Bỏ qua kiểm tra khi không có JWT (auth.role() null: kết nối thẳng bằng
-- postgres, chạy migration qua Management API) — xem bài học ở 0085: migration
-- chạy với auth.uid() null, không được để trigger chặn chính migration.

create or replace function public.guard_profile_role_change()
returns trigger
language plpgsql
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
