// เฝ้าตัวเลขธุรกิจรายสาขา: เทียบ 7 วันล่าสุดกับ 7 วันก่อนหน้า แล้วบอกเฉพาะที่ผิดปกติ
// 8 ธ.ค. ตั้มสั่งให้ทำ เดิมแงวมียอดขาย คิว แอด ครบแต่ตอบเฉพาะตอนมีคนถาม ไม่มีใครเห็นสาขาที่กำลังแย่ก่อนสิ้นเดือน
// ใช้ทั้งเครื่องมือ business_watch ในแชท และรายงานเช้าที่ scheduled-jobs ส่งให้คลังกับตั้ม
import { type SalesFile, lastDataDate, sumRange } from "./clinic_sales.ts";
import { type QueueStats, summarize } from "./clinic_queue.ts";
import type { BranchMetricsResponse } from "./clinic_ads_branch.ts";

export const SALES_URL = (Deno.env.get("CLASS_SALES_URL") ?? "https://class-ceo-dashboard.vercel.app/data/sales.json").trim();
export const QLASS_STATS_URL = "https://hjuvtsjjtucdirlkdgwa.supabase.co/functions/v1/external-queue-stats";
export const ADS_BRANCH_URL = "https://korrakot-db.vercel.app/api/external/branch-metrics";

// เกณฑ์ที่ถือว่าผิดปกติ ต้องมีฐานพอ สาขาเล็กขยับนิดเดียวเปอร์เซ็นต์ก็กระโดดได้
export const THRESHOLDS = {
  salesDropPct: -25, salesMinPrev: 50_000,
  bookedDropPct: -25, bookedMinPrev: 20,
  showRateMin: 60, showRateMinClosed: 20,
  cpiRisePct: 40, cpiMinSpend: 3_000,
};

export type Range = { from: string; to: string };
export type MetricRow = { branch: string; metric: string; value: number; measured_on: string };

export type WatchInput = {
  sales: SalesFile | null;
  queues: { cur: QueueStats; prev: QueueStats } | null;
  ads: { cur: BranchMetricsResponse; prev: BranchMetricsResponse } | null;
  metrics: MetricRow[];
  today: string; // YYYY-MM-DD เวลาไทย
};

export type Alert = { branch: string; kind: "sales" | "queues" | "show_rate" | "ad_cost"; text: string; severity: number };

export type BranchCard = {
  branch: string;
  sales?: number; sales_prev?: number; sales_change_pct?: number | null;
  booked?: number; booked_prev?: number; booked_change_pct?: number | null; show_rate_pct?: number | null;
  ad_spend?: number; inbox?: number; cost_per_inbox?: number | null; cost_per_inbox_change_pct?: number | null;
  metrics?: { metric: string; value: number; measured_on: string; change?: number | null }[];
};

export type WatchResult = {
  periods: { sales?: { cur: Range; prev: Range }; queues_ads?: { cur: Range; prev: Range } };
  alerts: Alert[];
  branches: BranchCard[];
  missing_sources: string[];
  how_to_read: string;
};

const DAY = 86_400_000;
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const weekPair = (end: string): { cur: Range; prev: Range } => ({
  cur: { from: addDays(end, -6), to: end },
  prev: { from: addDays(end, -13), to: addDays(end, -7) },
});
const pct = (cur: number, prev: number) => prev === 0 ? null : Math.round(((cur - prev) / prev) * 1000) / 10;

// ชื่อสาขาแต่ละแหล่งไม่ตรงกัน ไฟล์ยอดขายใช้ "นครราชสีมา" Qlass ใช้ "โคราช" แอดใช้อีกแบบ
// เทียบแบบตัดคำว่าสาขา/คลินิกออก แล้วดูว่ามีคำหนึ่งอยู่ในอีกคำ
const ALIASES: [string, string][] = [
  ["นครราชสีมา", "โคราช"], ["อุดรธานี", "อุดร"], ["อุบลราชธานี", "อุบล"], ["ฟิวเจอร์พาร์ครังสิต", "รังสิต"],
  ["ยูเนี่ยนมอลล์ลาดพร้าว", "ยูเนี่ยนมอลล์"], ["หอกาญจน์", "หอกาญ"], ["อมตะนคร", "อมตะ"], ["เครือสหพัฒน์", "สหพัฒน์"],
];
export function branchKey(name: string): string {
  let s = name.toLowerCase().replace(/class\s*(clinic|go)|คลาส(คลินิก|โก)|สาขา|\s|[()]/g, "");
  for (const [long, short] of ALIASES) s = s.replace(long, short);
  return s;
}
function sameBranch(a: string, b: string): boolean {
  const x = branchKey(a), y = branchKey(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}

export function businessWatch(inp: WatchInput): WatchResult {
  const cards = new Map<string, BranchCard>();
  const card = (name: string): BranchCard => {
    for (const [k, c] of cards) if (sameBranch(k, name)) return c;
    const c: BranchCard = { branch: name };
    cards.set(name, c);
    return c;
  };
  const alerts: Alert[] = [];
  const missing: string[] = [];
  const periods: WatchResult["periods"] = {};
  const T = THRESHOLDS;

  if (inp.sales) {
    const last = lastDataDate(inp.sales);
    if (last) {
      const w = weekPair(last);
      periods.sales = w;
      const cur = sumRange(inp.sales, w.cur), prev = sumRange(inp.sales, w.prev);
      for (const [b, v] of cur.byBranch) {
        const p = prev.byBranch.get(b) ?? 0;
        const c = card(b);
        c.sales = Math.round(v); c.sales_prev = Math.round(p); c.sales_change_pct = pct(v, p);
        if (p >= T.salesMinPrev && c.sales_change_pct != null && c.sales_change_pct <= T.salesDropPct) {
          alerts.push({ branch: c.branch, kind: "sales", severity: -c.sales_change_pct,
            text: `ยอดขาย 7 วัน ${baht(v)} ลดลง ${Math.abs(c.sales_change_pct)}% จากสัปดาห์ก่อน (${baht(p)})` });
        }
      }
      // สาขาที่สัปดาห์ก่อนมียอดแต่สัปดาห์นี้หายไปทั้งหมด
      for (const [b, p] of prev.byBranch) {
        if (!cur.byBranch.has(b) && p >= T.salesMinPrev) {
          alerts.push({ branch: card(b).branch, kind: "sales", severity: 100, text: `ไม่มียอดขายเลยใน 7 วันล่าสุด (สัปดาห์ก่อน ${baht(p)})` });
        }
      }
    }
  } else missing.push("ยอดขาย");

  if (inp.queues) {
    periods.queues_ads = { cur: { from: inp.queues.cur.since, to: inp.queues.cur.until }, prev: { from: inp.queues.prev.since, to: inp.queues.prev.until } };
    const prevBy = new Map(inp.queues.prev.branches.map((b) => [b.name, summarize(b)]));
    for (const b of inp.queues.cur.branches) {
      const s = summarize(b), p = prevBy.get(b.name);
      const c = card(b.name);
      c.booked = s.booked; c.booked_prev = p?.booked ?? 0; c.booked_change_pct = pct(s.booked, p?.booked ?? 0);
      c.show_rate_pct = s.show_rate_pct;
      if ((p?.booked ?? 0) >= T.bookedMinPrev && c.booked_change_pct != null && c.booked_change_pct <= T.bookedDropPct) {
        alerts.push({ branch: c.branch, kind: "queues", severity: -c.booked_change_pct,
          text: `คิวจอง 7 วัน ${s.booked} ลดลง ${Math.abs(c.booked_change_pct)}% (สัปดาห์ก่อน ${p!.booked})` });
      }
      if (s.closed >= T.showRateMinClosed && s.show_rate_pct != null && s.show_rate_pct < T.showRateMin) {
        alerts.push({ branch: c.branch, kind: "show_rate", severity: T.showRateMin - s.show_rate_pct,
          text: `ลูกค้ามาจริงแค่ ${s.show_rate_pct}% ของคิวที่ปิดแล้ว (${s.closed} คิว)` });
      }
    }
  } else missing.push("คิว Qlass");

  if (inp.ads) {
    if (!periods.queues_ads) periods.queues_ads = { cur: { from: inp.ads.cur.since, to: inp.ads.cur.until }, prev: { from: inp.ads.prev.since, to: inp.ads.prev.until } };
    const prevBy = new Map(inp.ads.prev.branches.map((b) => [b.code, b]));
    for (const b of inp.ads.cur.branches) {
      const p = prevBy.get(b.code);
      const c = card(b.name);
      c.ad_spend = Math.round(b.spend); c.inbox = b.inbox;
      c.cost_per_inbox = b.cpi == null ? null : Math.round(b.cpi);
      c.cost_per_inbox_change_pct = b.cpi == null || p?.cpi == null ? null : pct(b.cpi, p.cpi);
      if (b.spend >= T.cpiMinSpend && c.cost_per_inbox_change_pct != null && c.cost_per_inbox_change_pct >= T.cpiRisePct) {
        alerts.push({ branch: c.branch, kind: "ad_cost", severity: c.cost_per_inbox_change_pct / 2,
          text: `ค่าแอดต่อคนทัก ${baht(b.cpi!)} แพงขึ้น ${c.cost_per_inbox_change_pct}% (สัปดาห์ก่อน ${baht(p!.cpi!)}) งบ 7 วัน ${baht(b.spend)}` });
      }
    }
  } else missing.push("แอดรายสาขา");

  // ตัวเลขที่สาขาส่งมาเอง (รีวิว Google ฯลฯ) แนบค่าล่าสุด และส่วนต่างจากครั้งก่อน
  const byBranchMetric = new Map<string, MetricRow[]>();
  for (const m of inp.metrics) {
    const k = `${m.branch}\u0000${m.metric}`;
    byBranchMetric.set(k, [...(byBranchMetric.get(k) ?? []), m]);
  }
  for (const rows of byBranchMetric.values()) {
    rows.sort((a, b) => b.measured_on.localeCompare(a.measured_on));
    const c = card(rows[0].branch);
    (c.metrics ??= []).push({
      metric: rows[0].metric, value: rows[0].value, measured_on: rows[0].measured_on,
      change: rows[1] ? rows[0].value - rows[1].value : null,
    });
  }

  alerts.sort((a, b) => b.severity - a.severity);
  return {
    periods, alerts, missing_sources: missing,
    branches: [...cards.values()].sort((a, b) => (b.sales ?? 0) - (a.sales ?? 0)),
    how_to_read:
      "alerts คือเฉพาะที่เกินเกณฑ์ เรียงจากหนักไปเบา ยอดขายเทียบ 7 วันที่มีข้อมูลล่าสุดกับ 7 วันก่อนหน้า " +
      "คิวกับแอดเทียบ 7 วันจบเมื่อวาน ชื่อสาขาแต่ละแหล่งไม่ตรงกัน จับคู่ด้วยชื่อ ถ้าสาขาไหนมีบางช่องว่าง แปลว่าแหล่งนั้นไม่มีสาขานี้ " +
      "ห้ามเดาสาเหตุเป็นข้อเท็จจริง ถ้าจะเสนอสาเหตุให้บอกว่าเป็นข้อสันนิษฐาน",
  };
}

export const baht = (n: number) => "฿" + Math.round(n).toLocaleString("en-US");

// ข้อความรายงานเช้า สั้น อ่านบนมือถือ บอกเฉพาะที่ต้องดู
export function formatWatchThai(r: WatchResult, opts: { max?: number } = {}): string {
  const max = opts.max ?? 8;
  const lines: string[] = ["📊 เฝ้าตัวเลขสาขา (7 วันล่าสุด เทียบสัปดาห์ก่อน)"];
  if (r.periods.sales) lines.push(`ยอดขาย: ${r.periods.sales.cur.from} ถึง ${r.periods.sales.cur.to}`);
  if (r.periods.queues_ads) lines.push(`คิว/แอด: ${r.periods.queues_ads.cur.from} ถึง ${r.periods.queues_ads.cur.to}`);
  lines.push("");
  if (r.alerts.length === 0) lines.push("✅ ไม่มีสาขาไหนผิดปกติเกินเกณฑ์");
  else {
    lines.push(`⚠️ ต้องดู ${r.alerts.length} เรื่อง`);
    for (const a of r.alerts.slice(0, max)) lines.push(`• ${a.branch}: ${a.text}`);
    if (r.alerts.length > max) lines.push(`…และอีก ${r.alerts.length - max} เรื่อง ถามแงวได้ว่า "เฝ้าตัวเลขสาขา"`);
  }
  if (r.missing_sources.length) lines.push("", `ดึงไม่ได้รอบนี้: ${r.missing_sources.join(", ")}`);
  return lines.join("\n");
}

async function getJson(url: string, keyName?: string): Promise<any> {
  const headers: Record<string, string> = { Accept: "application/json", "Cache-Control": "no-cache" };
  if (keyName) {
    const key = (Deno.env.get(keyName) ?? "").trim();
    if (!key) throw new Error(`ยังไม่ได้ตั้ง secret ${keyName}`);
    headers.Authorization = `Bearer ${key}`;
  }
  // Korrakot-DB ช่วงที่ยังไม่เคยถามตอบช้าได้ราว 80 วินาที
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(90_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

// ดึงทุกแหล่งพร้อมกัน แหล่งไหนพังให้ข้ามแหล่งนั้น รายงานยังออกได้จากแหล่งที่เหลือ
// คิวขอทีละช่วง ไม่ยิงพร้อมกัน ฐาน Qlass เครื่องเล็กและสาขาใช้งานอยู่
export async function fetchWatchInput(
  today: string, metrics: MetricRow[], salesLoader?: () => Promise<SalesFile>,
): Promise<WatchInput> {
  const w = weekPair(addDays(today, -1));
  const salesP = (salesLoader ? salesLoader() : getJson(SALES_URL)).catch((e) => { console.error("watch sales", e); return null; });
  const queuesP = (async () => {
    const cur = await getJson(`${QLASS_STATS_URL}?since=${w.cur.from}&until=${w.cur.to}`, "QLASS_EXTERNAL_API_KEY");
    const prev = await getJson(`${QLASS_STATS_URL}?since=${w.prev.from}&until=${w.prev.to}`, "QLASS_EXTERNAL_API_KEY");
    return { cur, prev };
  })().catch((e) => { console.error("watch queues", e); return null; });
  const adsP = Promise.all([
    getJson(`${ADS_BRANCH_URL}?since=${w.cur.from}&until=${w.cur.to}`, "KORRAKOT_ADS_API_KEY"),
    getJson(`${ADS_BRANCH_URL}?since=${w.prev.from}&until=${w.prev.to}`, "KORRAKOT_ADS_API_KEY"),
  ]).then(([cur, prev]) => ({ cur, prev })).catch((e) => { console.error("watch ads", e); return null; });
  const [sales, queues, ads] = await Promise.all([salesP, queuesP, adsP]);
  return { sales: sales?.months ? sales : null, queues, ads, metrics, today };
}
