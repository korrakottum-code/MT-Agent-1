// ผลแอด Meta รายแอด สำหรับเครื่องมือ clinic_ads_by_ad
//
// 6 ธ.ค. ต่อจากรายสาขา ผู้บริหารอยากรู้ว่าแอดตัวไหนได้คนทักคุ้ม แอดตัวไหนเผาเงิน
// อ่านจาก Korrakot-DB ช่อง /api/external/ad-metrics (PR #71) ซึ่งรวม ad_daily_metrics ตาม ad_id
// คนทัก (inbox) ไม่ใช่การจองหรือการซื้อ คุยจริง (depth3) คือส่งข้อความครบ 3 ครั้ง

import { baht, thaiRange } from "./clinic_sales.ts";

type Ad = {
  adId: string; adName: string; branchCode: string; branch: string; service: string; days: number;
  spend: number; inbox: number; depth3: number; leads: number; cpi: number | null; pctDepth3: number | null;
};
export type AdMetricsResponse = { since: string; until: string; sortBy: string; totalAds: number; ads: Ad[]; totals: { spend: number; inbox: number } };

export const AD_SORTS = ["spend", "inbox", "cpi", "pctDepth3"] as const;

export type AdsAdResult = {
  source: string;
  period: { from: string; to: string };
  sorted_by: string;
  ads_in_period: number;
  ads: { name: string; branch: string; service: string; spend: number; inbox: number; talked: number; cost_per_inbox: number | null; talked_pct: number | null; days: number }[];
  note: string;
};

const r0 = (n: number | null) => n == null || !Number.isFinite(n) ? null : Math.round(n);

export function adsAdResult(res: AdMetricsResponse): AdsAdResult {
  return {
    source: "ผลแอด Meta รายแอด จากฐาน Korrakot-DB",
    period: { from: res.since, to: res.until },
    sorted_by: res.sortBy,
    ads_in_period: res.totalAds,
    ads: res.ads.map((a) => ({
      name: a.adName, branch: a.branch || "(ชื่อแอดไม่บอกสาขา)", service: a.service,
      spend: Math.round(a.spend), inbox: a.inbox, talked: a.depth3,
      cost_per_inbox: r0(a.cpi), talked_pct: a.pctDepth3 == null ? null : Math.round(a.pctDepth3 * 1000) / 10, days: a.days,
    })),
    note: "คนทัก = เริ่มคุยจากแอด คุยจริง = ส่งครบ 3 ข้อความ ไม่ใช่จำนวนจองหรือซื้อ · " +
      "อันดับแพงต่อคนทักหรือคุยจริง ตัดแอดงบน้อยออกแล้ว · ข้อมูลวันนี้ยังไม่จบวัน",
  };
}

export function formatAdsAdThai(r: AdsAdResult): string {
  const lines = [`ผลแอด Meta รายแอด ${thaiRange(r.period)} (จากทั้งหมด ${r.ads_in_period} แอด)`, ""];
  r.ads.forEach((a, i) => {
    let s = `${i + 1}. ${a.name}\n   ${a.branch} · งบ ${baht(a.spend)} · ทัก ${a.inbox.toLocaleString("en-US")} · ${a.cost_per_inbox == null ? "-" : baht(a.cost_per_inbox)}/ทัก`;
    if (a.talked_pct != null) s += ` · คุยจริง ${a.talked_pct}%`;
    lines.push(s);
  });
  lines.push("", "คนทักไม่ใช่จำนวนจองหรือซื้อ · ที่มา: ฐานแอด Korrakot-DB");
  return lines.join("\n");
}
