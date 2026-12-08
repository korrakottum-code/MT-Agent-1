-- 8 ธ.ค. ตั้มสั่งทำสามอย่างต่อจากการแนะนำตัวผู้จัดการ
--
-- collections: รอบเก็บข้อมูลจากหลายสาขาแบบมีช่อง เช่น ยอดรีวิว Google ทุกสาขาภายในศุกร์
-- ที่ผ่านมาคลังสั่งแบบนี้บ่อย แงวจดจากความจำ นับผิด ตามซ้ำสี่รอบ และไม่มีที่เก็บ
-- หนึ่งรอบมีรายชื่อหน่วย (สาขา) ช่องที่ต้องกรอก และเส้นตาย คำตอบหนึ่งแถวต่อหน่วย ส่งซ้ำคือแก้แถวเดิม
create table if not exists collections (
  id uuid primary key default gen_random_uuid(),
  chat_id text not null,
  group_id uuid references groups(id) on delete set null,
  name text not null,
  fields jsonb not null default '[]'::jsonb,       -- [{key, label, metric?}] metric = ชื่อตัวเลขที่เก็บต่อใน branch_metrics
  units text[] not null default '{}',
  due_at timestamptz,
  active boolean not null default true,
  due_summary_sent_at timestamptz,
  created_by_user_id uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists collections_chat_active on collections (chat_id) where active;

create table if not exists collection_entries (
  id uuid primary key default gen_random_uuid(),
  collection_id uuid not null references collections(id) on delete cascade,
  unit text not null,
  answers jsonb not null default '{}'::jsonb,
  submitted_by_user_id uuid references users(id) on delete set null,
  submitted_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (collection_id, unit)
);

-- branch_metrics: ตัวเลขที่สาขาส่งมาเอง ส่วนใหญ่เป็นรูป เช่น ยอดรีวิว Google ที่รันส่งมา 7 ธ.ค.
-- เดิมแงวอ่านรูปแล้วตอบรับทราบ แต่ไม่ได้เก็บ ตัวเลขจึงเทียบย้อนหลังไม่ได้
-- เครื่องมือเฝ้าตัวเลขสาขาอ่านค่าล่าสุดกับครั้งก่อนจากที่นี่
create table if not exists branch_metrics (
  id uuid primary key default gen_random_uuid(),
  branch text not null,
  metric text not null,
  value numeric not null,
  measured_on date not null,
  source text,
  recorded_by text,
  created_at timestamptz not null default now(),
  unique (branch, metric, measured_on)
);
create index if not exists branch_metrics_branch on branch_metrics (branch, metric, measured_on desc);

alter table collections enable row level security;
alter table collection_entries enable row level security;
alter table branch_metrics enable row level security;
