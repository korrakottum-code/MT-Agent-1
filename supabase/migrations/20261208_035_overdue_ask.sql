-- ถามเจ้าของงานที่เลยกำหนดให้กดปุ่มตอบ (_shared/overdue_ask.ts)
-- เก็บว่าถามไปกี่ครั้ง ถามทางไหน และตอบอะไร ใช้ตัดสินว่าจะถามซ้ำไหม และใส่ในสรุปวันจันทร์ให้ตั้ม
alter table tasks
  add column if not exists overdue_ask_count int not null default 0,
  add column if not exists overdue_asked_at timestamptz,
  add column if not exists overdue_asked_via text,       -- dm / group / unreachable
  add column if not exists overdue_answer text,          -- done / delay / cancel
  add column if not exists overdue_answered_at timestamptz;
