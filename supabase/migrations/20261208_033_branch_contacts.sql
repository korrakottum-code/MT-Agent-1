-- 8 ธ.ค. ผู้จัดการทุกสาขาแนะนำตัวในกลุ่มทีมผู้จัดการตามแบบฟอร์มสี่ข้อของคลัง
-- ชื่อกับสาขาเก็บใน users ได้ แต่วันหยุด ผู้ติดต่อสำรอง เบอร์สาขา และพิกัด ไม่มีที่เก็บ
-- แงวจึงตอบคำถามแบบ "เบอร์สำรองสาขาตรังคืออะไร" ได้แค่ไปควานแชท ตั้มสั่งให้ทำที่เก็บ
-- หนึ่งแถวต่อหนึ่งสาขา ชื่อสาขาใช้ชื่อเดียวกับรายชื่อหน่วยในการเช็กชื่อ
create table if not exists branch_contacts (
  id uuid primary key default gen_random_uuid(),
  branch text not null unique,
  manager_user_id uuid references users(id) on delete set null,
  manager_name text,
  manager_phone text,
  days_off text,
  backup_contact text,
  branch_phone text,
  map_url text,
  note text,
  source_message_id uuid,
  updated_by text,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

-- มีเบอร์โทรของพนักงาน อ่านเขียนได้ผ่านแงว (service role) เท่านั้น
alter table branch_contacts enable row level security;
