// การใช้ห้องแยกสาขา แยกประเภทห้อง จาก Qlass (external-room-stats) สำหรับเครื่องมือ clinic_room_usage
//
// 6 ธ.ค. คลังจะลองปิดห้องทรีตเมนต์เสาร์อาทิตย์แล้วเทให้ห้องแพทย์ ถามว่าสาขาไหนห้องแพทย์แน่นแต่ห้องทรีตเมนต์ว่าง
// Qlass คิดความจุด้วยกติกาเดียวกับหน้า "คิวว่าง" นับเป็นช่อง 5 นาที (block) ของเวลาที่เตียงเปิดจริง
// ขอได้ทีละไม่เกิน 14 วัน (30 วันใช้ 4-5 วินาทีบนฐานข้อมูล Qlass) ช่วงยาวกว่านั้นแบ่งขอทีละช่วงแล้วบวกกัน
// ทุกช่องบวกกันได้ ยกเว้นจำนวนเตียงที่ใช้ค่าล่าสุด

export const ROOM_LABEL: Record<string, string> = { M: "ห้องแพทย์", T: "ห้องทรีตเมนต์/เครื่อง", N: "ห้องพยาบาล" };

export type RoomCell = {
  beds: number; capacityBlocks: number; bookedBlocks: number; lostBlocks: number;
  weekendCapacityBlocks: number; weekendBookedBlocks: number;
  queues: number; done: number; noShow: number; cancelled: number; newCustomers: number; courseCustomers: number;
};
export type RoomStatsResponse = {
  since: string; until: string; error?: string;
  branches: { branchId: string | null; name: string; roomTypes: Record<string, RoomCell> }[];
};

const ADD_KEYS: (keyof RoomCell)[] = [
  "capacityBlocks", "bookedBlocks", "lostBlocks", "weekendCapacityBlocks", "weekendBookedBlocks",
  "queues", "done", "noShow", "cancelled", "newCustomers", "courseCustomers",
];

// แบ่งช่วงวันเป็นก้อนละไม่เกิน maxDays วัน
export function splitRange(from: string, to: string, maxDays = 14): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  const day = 86_400_000;
  let start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  while (start <= end) {
    const stop = Math.min(start + (maxDays - 1) * day, end);
    out.push({ from: new Date(start).toISOString().slice(0, 10), to: new Date(stop).toISOString().slice(0, 10) });
    start = stop + day;
  }
  return out;
}

export function mergeRoomStats(parts: RoomStatsResponse[]): RoomStatsResponse {
  const byKey = new Map<string, { branchId: string | null; name: string; roomTypes: Record<string, RoomCell> }>();
  for (const p of parts) {
    for (const b of p.branches ?? []) {
      const k = b.branchId ?? `name:${b.name}`;
      const cur = byKey.get(k) ?? { branchId: b.branchId, name: b.name, roomTypes: {} };
      for (const [t, c] of Object.entries(b.roomTypes ?? {})) {
        const acc = cur.roomTypes[t] ?? { ...c, ...Object.fromEntries(ADD_KEYS.map((x) => [x, 0])) } as RoomCell;
        for (const x of ADD_KEYS) (acc[x] as number) += Number(c[x] ?? 0);
        acc.beds = c.beds;
        cur.roomTypes[t] = acc;
      }
      byKey.set(k, cur);
    }
  }
  return { since: parts[0]?.since ?? "", until: parts[parts.length - 1]?.until ?? "", branches: [...byKey.values()] };
}

const pct = (part: number, base: number) => base > 0 ? Math.round((part / base) * 100) : null;

export type RoomRow = {
  branch: string;
  doctor_beds: number; treatment_beds: number; nurse_beds: number;
  doctor_use_pct: number | null; treatment_use_pct: number | null; nurse_use_pct: number | null;
  doctor_weekend_use_pct: number | null; treatment_weekend_use_pct: number | null;
  doctor_queues: number; treatment_queues: number;
  gap_points: number | null; // ห้องแพทย์ % ลบ ห้องทรีตเมนต์ % ยิ่งมาก = ห้องแพทย์แน่นกว่าห้องทรีตเมนต์มาก
};
export type RoomResult = {
  source: string; period: { from: string; to: string };
  sorted_by: string; weekend_focus: boolean;
  rows: RoomRow[];
  no_capacity: string[];
  how_to_read: string;
};

export const ROOM_SORTS = ["gap", "doctor_use", "treatment_use"];

export function roomResult(stats: RoomStatsResponse, opt: { branch?: string; sortBy?: string; weekend?: boolean; limit?: number }): RoomResult | { error: string; choices?: string[] } {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "").replace(/^(สาขา|class(go)?)/, "");
  let branches = stats.branches;
  if (opt.branch) {
    const w = norm(opt.branch);
    const hit = branches.filter((b) => norm(b.name) === w || norm(b.name).includes(w));
    if (hit.length === 0) return { error: `ไม่พบสาขา "${opt.branch}" ในระบบคิว`, choices: branches.map((b) => b.name) };
    branches = hit;
  }
  const weekend = !!opt.weekend;
  const use = (c?: RoomCell) => !c ? null : weekend ? pct(c.weekendBookedBlocks, c.weekendCapacityBlocks) : pct(c.bookedBlocks, c.capacityBlocks);
  const rows: RoomRow[] = [];
  const noCap: string[] = [];
  for (const b of branches) {
    const M = b.roomTypes.M, T = b.roomTypes.T, N = b.roomTypes.N;
    const total = (M?.capacityBlocks ?? 0) + (T?.capacityBlocks ?? 0) + (N?.capacityBlocks ?? 0);
    const booked = (M?.queues ?? 0) + (T?.queues ?? 0) + (N?.queues ?? 0);
    // สาขาที่ยังไม่เปิดหรือไม่มีคิวเลย (บางใหญ่ ภูเก็ต หาดใหญ่ ณ ธ.ค. 69) แยกไว้ ไม่ให้ไปปนอันดับ
    if (total === 0 || booked === 0) { noCap.push(b.name); continue; }
    const d = use(M), t = use(T);
    rows.push({
      branch: b.name,
      doctor_beds: M?.beds ?? 0, treatment_beds: T?.beds ?? 0, nurse_beds: N?.beds ?? 0,
      doctor_use_pct: pct(M?.bookedBlocks ?? 0, M?.capacityBlocks ?? 0),
      treatment_use_pct: pct(T?.bookedBlocks ?? 0, T?.capacityBlocks ?? 0),
      nurse_use_pct: pct(N?.bookedBlocks ?? 0, N?.capacityBlocks ?? 0),
      doctor_weekend_use_pct: pct(M?.weekendBookedBlocks ?? 0, M?.weekendCapacityBlocks ?? 0),
      treatment_weekend_use_pct: pct(T?.weekendBookedBlocks ?? 0, T?.weekendCapacityBlocks ?? 0),
      doctor_queues: M?.queues ?? 0, treatment_queues: T?.queues ?? 0,
      gap_points: d != null && t != null ? d - t : null,
    });
  }
  const sortBy = ROOM_SORTS.includes(String(opt.sortBy)) ? String(opt.sortBy) : "gap";
  const key = (r: RoomRow) => sortBy === "gap" ? r.gap_points
    : sortBy === "doctor_use" ? (weekend ? r.doctor_weekend_use_pct : r.doctor_use_pct)
    : (weekend ? r.treatment_weekend_use_pct : r.treatment_use_pct);
  rows.sort((a, b) => (key(b) ?? -999) - (key(a) ?? -999));
  const limit = Math.max(1, Math.min(Number(opt.limit) || 10, 45));
  return {
    source: "Qlass external-room-stats (กติกาเดียวกับหน้าคิวว่าง)",
    period: { from: stats.since, to: stats.until },
    sorted_by: sortBy, weekend_focus: weekend,
    rows: opt.branch ? rows : rows.slice(0, limit),
    no_capacity: noCap,
    how_to_read:
      "use_pct = เวลาที่ถูกจองจริง ÷ เวลาที่เตียงเปิด (นับช่อง 5 นาที คิวไม่มา/ยกเลิก/เลื่อนออกไม่นับว่าใช้) " +
      "gap_points = % ห้องแพทย์ ลบ % ห้องทรีตเมนต์ ยิ่งบวกมาก = ห้องแพทย์แน่นแต่ห้องทรีตเมนต์ยังว่าง เหมาะเอาเตียงทรีตเมนต์ไปช่วยห้องแพทย์ " +
      "weekend = เฉพาะเสาร์อาทิตย์ ตัวเลขนี้คือการใช้ห้อง ไม่ใช่รายได้ และวันที่ยังไม่ถึงจะดูว่างกว่าจริงเพราะคิวยังจองไม่ครบ " +
      "no_capacity = สาขาที่ไม่มีคิวในช่วงนี้ (เช่นยังไม่เปิด) ไม่ได้นำมาเรียง",
  };
}

export function formatRoomThai(r: RoomResult): string {
  const p = (v: number | null) => v == null ? "-" : `${v}%`;
  const head = `🛏️ การใช้ห้อง ${r.period.from} ถึง ${r.period.to}${r.weekend_focus ? " (เรียงจากเสาร์อาทิตย์)" : ""}`;
  const lines = r.rows.map((x, i) =>
    `${i + 1}. ${x.branch}\n` +
    `   ห้องแพทย์ ${x.doctor_beds} เตียง ใช้ ${p(x.doctor_use_pct)} (เสาร์อาทิตย์ ${p(x.doctor_weekend_use_pct)})\n` +
    `   ห้องทรีตเมนต์ ${x.treatment_beds} เตียง ใช้ ${p(x.treatment_use_pct)} (เสาร์อาทิตย์ ${p(x.treatment_weekend_use_pct)})`);
  const tail = r.no_capacity.length ? `\nไม่มีคิวในช่วงนี้: ${r.no_capacity.join(", ")}` : "";
  return `${head}\n\n${lines.join("\n")}${tail}\n\nใช้ = เวลาที่จองจริง ÷ เวลาที่เตียงเปิด (ที่มา: Qlass)`;
}
