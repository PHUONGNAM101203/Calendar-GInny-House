-- Thêm hai ngày nghỉ lễ hằng năm vào lớp phủ ngày lễ của lịch: 24/11 và 27/7.
-- Bảng holidays không có cột lặp lại theo năm (0080), nên mỗi năm là một dòng.
-- Chỉ thêm các lần sắp tới: 24/11/2026, 24/11/2027, 27/7/2027.
-- Vẫn là hiển thị thuần tuý, như 0080 đã chốt. Có `not exists` để chạy lại không nhân đôi.
insert into public.holidays (name, start_date, end_date)
select v.name, v.d, v.d
from (values
  ('Ngày Văn hoá Việt Nam', '2026-11-24'::date),
  ('Ngày Văn hoá Việt Nam', '2027-11-24'::date),
  ('Ngày Thương binh Liệt sĩ', '2027-07-27'::date)
) as v(name, d)
where not exists (
  select 1 from public.holidays h where h.start_date = v.d and h.end_date = v.d
);
