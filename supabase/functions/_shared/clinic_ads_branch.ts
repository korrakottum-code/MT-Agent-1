// ผลแอด Meta แยกรายสาขา สำหรับเครื่องมือ clinic_ads_by_branch
//
// 5 ธ.ค. คลังอยากรู้ว่าเงินแอดไปลงสาขาไหนแล้วได้คนทักกลับมาเท่าไหร่ (ปัญหาข้อ 5 ที่เขาส่งให้ทุกฝ่าย)
// อ่านจาก Korrakot-DB ช่อง /api/external/branch-metrics ซึ่งรวม ad_daily_metrics ตามรหัสสาขาในชื่อแอด
// ช่องนี้นับเฉพาะแอดที่เป็นของสาขาขาย แอดเพจหลัก หน้าบ้าน IG HR และแอดที่ชื่อไม่บอกสาขา อยู่ใน excluded
// ผลรวมของสาขาจึงน้อยกว่างบทั้งเครือ (ราว 74% ตรวจ 5 พ.ย.) งบทั้งเครือยังต้องถาม clinic_meta_ads
// คนทัก (inbox) คือคนที่เริ่มคุยจากแอด คุยจริง (depth3) คือส่งข้อความครบ 3 ครั้ง ไม่ใช่การจองหรือการซื้อ

import { baht, thaiRange } from "./clinic_sales.ts";

type Totals = {
  spend: number; inbox: number; depth3?: number; leads: number;
  cpi: number | null; pctDepth3?: number | null;
};
type Branch = Totals & { code: string; name: string; dimension: string };
export type BranchMetricsResponse = {
  since: string; until: string;
  totals: Totals; branches: Branch[];
  excluded: { dimension: string; ads: number; spend: number }[];
};

type Row = {
  code: string; name: string;
  spend: number; inbox: number; talked: number; leads: number;
  cost_per_inbox: number | null; talked_pct: number | null;
  compare?: { spend: number; inbox: number; cost_per_inbox: number | null; inbox_change_pct: number | null; cost_per_inbox_change_pct: number | null };
};

export type AdsBranchResult = {
  source: string;
  period: { from: string; to: string };
  compare_period?: { from: string; to: string };
  sorted_by: string;
  branches: Row[];
  branches_total: { spend: number; inbox: number; talked: number; cost_per_inbox: number | null };
  not_in_branches: { spend: number; groups: { dimension: string; spend: number }[] };
  note: string;
};

const round = (n: number | null | undefined, d = 0) =>
  n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d;
const pct = (cur: number | null, prev: number | null) =>
  cur == null || prev == null || prev === 0 ? null : Math.round(((cur - prev) / prev) * 1000) / 10;
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "");

export const SORTS = ["spend", "inbox", "cost_per_inbox", "talked_pct", "inbox_change"] as const;

export function adsBranchResult(
  cur: BranchMetricsResponse,
  prev: BranchMetricsResponse | null,
  opts: { branch?: string; sortBy?: string; limit?: number } = {},
): AdsBranchResult | { error: string } {
  const prevBy = new Map((prev?.branches ?? []).map((b) => [b.code, b]));
  let rows: Row[] = cur.branches.map((b) => {
    const row: Row = {
      code: b.code, name: b.name,
      spend: Math.round(b.spend), inbox: b.inbox, talked: b.depth3 ?? 0, leads: b.leads,
      cost_per_inbox: round(b.cpi), talked_pct: b.pctDepth3 == null ? null : round(b.pctDepth3 * 100, 1),
    };
    const p = prevBy.get(b.code);
    if (prev) {
      row.compare = {
        spend: Math.round(p?.spend ?? 0), inbox: p?.inbox ?? 0, cost_per_inbox: round(p?.cpi),
        inbox_change_pct: pct(b.inbox, p?.inbox ?? 0), cost_per_inbox_change_pct: pct(b.cpi, p?.cpi ?? null),
      };
    }
    return row;
  });
  if (opts.branch) {
    const q = norm(opts.branch);
    rows = rows.filter((r) => norm(r.name).includes(q) || norm(r.code) === q);
    if (rows.length === 0) {
      return { error: `ไม่พบสาขา "${opts.branch}" ในชื่อแอดช่วงนี้ สาขาที่มีแอด: ${cur.branches.map((b) => b.name).join(", ")}` };
    }
  }
  const sortBy = SORTS.includes(opts.sortBy as any) ? opts.sortBy! : "spend";
  const key = (r: Row): number => {
    if (sortBy === "inbox") return r.inbox;
    if (sortBy === "cost_per_inbox") return r.cost_per_inbox ?? Infinity;
    if (sortBy === "talked_pct") return r.talked_pct ?? -1;
    if (sortBy === "inbox_change") return r.compare?.inbox_change_pct ?? Infinity;
    return r.spend;
  };
  // แพงสุดต่อคนทักกับคนทักลดมากสุดอยากเห็นก่อน ที่เหลือเรียงมากไปน้อย
  const asc = sortBy === "inbox_change";
  rows.sort((a, b) => sortBy === "cost_per_inbox"
    ? (b.cost_per_inbox ?? -1) - (a.cost_per_inbox ?? -1)
    : asc ? key(a) - key(b) : key(b) - key(a));
  const limit = Math.max(1, Math.min(opts.limit ?? 40, 60));

  const t = cur.totals;
  const notIn = cur.excluded.reduce((s, e) => s + e.spend, 0);
  return {
    source: "ผลแอด Meta แยกตามรหัสสาขาในชื่อแอด จากฐาน Korrakot-DB",
    period: { from: cur.since, to: cur.until },
    ...(prev ? { compare_period: { from: prev.since, to: prev.until } } : {}),
    sorted_by: sortBy,
    branches: rows.slice(0, limit),
    branches_total: { spend: Math.round(t.spend), inbox: t.inbox, talked: t.depth3 ?? 0, cost_per_inbox: round(t.cpi) },
    not_in_branches: {
      spend: Math.round(notIn),
      groups: cur.excluded.map((e) => ({ dimension: e.dimension, spend: Math.round(e.spend) })),
    },
    note: "นับเฉพาะแอดที่ชื่อบอกสาขา แอดเพจหลัก IG หน้าบ้าน อยู่ใน not_in_branches งบทั้งเครือใช้ clinic_meta_ads · " +
      "คนทัก = เริ่มคุยจากแอด คุยจริง = ส่งครบ 3 ข้อความ ไม่ใช่จำนวนจองหรือซื้อ · ข้อมูลวันนี้ยังไม่จบวัน",
  };
}

export function formatAdsBranchThai(r: AdsBranchResult): string {
  const lines = [`ผลแอด Meta แยกสาขา ${thaiRange(r.period)}`];
  if (r.compare_period) lines.push(`(เทียบ ${thaiRange(r.compare_period)})`);
  lines.push("");
  r.branches.forEach((b, i) => {
    let s = `${i + 1}. ${b.name} งบ ${baht(b.spend)} · ทัก ${b.inbox.toLocaleString("en-US")} · ${b.cost_per_inbox == null ? "-" : baht(b.cost_per_inbox)}/ทัก`;
    if (b.talked_pct != null) s += ` · คุยจริง ${b.talked_pct}%`;
    const c = b.compare?.inbox_change_pct;
    if (c != null) s += ` · ทัก ${c > 0 ? "+" : ""}${c}%`;
    lines.push(s);
  });
  lines.push("", `รวมแอดสาขา ${baht(r.branches_total.spend)} · ทัก ${r.branches_total.inbox.toLocaleString("en-US")}`);
  if (r.not_in_branches.spend > 0) lines.push(`งบที่ไม่ใช่แอดสาขา (เพจหลัก IG ฯลฯ) ${baht(r.not_in_branches.spend)}`);
  lines.push("", "คนทักไม่ใช่จำนวนจองหรือซื้อ · ที่มา: ฐานแอด Korrakot-DB");
  return lines.join("\n");
}
