-- Gỡ 2 dòng `view_attendance` của Giám Đốc Đào Tạo (`training_director`) đối với
-- Quản sinh (`student_affairs`) và Trợ giảng (`teaching_assistant`) bị copy kèm
-- từ cặp chỉ có `view_calendar` trong migration 0096.
--
-- Giữ nguyên quyền `view_calendar` hiện có trên lịch; chỉ thu hồi quyền xem
-- tổng giờ chấm công trên /manager của hai nhóm này khỏi Giám Đốc Đào Tạo.
delete from public.group_permissions
where manager_role = 'training_director'
  and target_role in ('student_affairs', 'teaching_assistant')
  and permission = 'view_attendance';
