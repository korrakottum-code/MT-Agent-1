-- ตั้มสั่ง 4 ธ.ค. ให้สิทธิ์คลัง (CEO, EXECUTIVE) ที่ลงทะเบียนไว้ล่วงหน้า ผูกกับบัญชีไลน์ "KLANG" ที่ทักแงวมา 17:42
-- (รหัสไลน์ได้จาก audit_logs action outsider_dm) ทำแบบเดียวกับ link_user ใส่รหัสให้แถวเดิม
update users set line_user_id = 'U7de05c9fa82015cf0afcf510d4bdb59b', updated_at = now()
where id = '115841c4-be40-4b8d-83a2-d0b06aed281f' and line_user_id like 'pending:%'
  and not exists (select 1 from users where line_user_id = 'U7de05c9fa82015cf0afcf510d4bdb59b');
