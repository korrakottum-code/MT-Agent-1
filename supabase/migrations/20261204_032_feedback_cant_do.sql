-- 4 ธ.ค. ตั้มขอให้เรื่องที่มีคนสั่งแล้วแงวทำไม่ได้ เก็บเป็นฟีดแบ็คและทักบอกตั้ม
-- แยกประเภทไว้ จะได้ดูเฉพาะเรื่องที่ทำไม่ได้ แยกจากไอเดียทั่วไป
alter table feedback add column if not exists kind text not null default 'IDEA'
  check (kind in ('IDEA', 'CANT_DO'));
