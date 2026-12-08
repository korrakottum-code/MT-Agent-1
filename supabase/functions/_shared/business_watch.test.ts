import { assertEquals } from "jsr:@std/assert@1";
import { branchKey, businessWatch, formatWatchThai, weekPair } from "./business_watch.ts";

const q = (name: string, total: number, done: number, noShow = 0) => ({
  name, total, done, noShow, cancelled: 0, confirmed: 0, pending: 0, rescheduled: 0,
  newCustomers: 0, returningCustomers: 0, courseCustomers: 0,
});

Deno.test("week pair is two back-to-back 7-day ranges", () => {
  assertEquals(weekPair("2026-12-07"), {
    cur: { from: "2026-12-01", to: "2026-12-07" },
    prev: { from: "2026-11-24", to: "2026-11-30" },
  });
});

Deno.test("names from different sources meet on one key", () => {
  assertEquals(branchKey("นครราชสีมา"), branchKey("โคราช"));
  assertEquals(branchKey("สาขาอุดรธานี"), branchKey("อุดร"));
});

Deno.test("flags only drops above the threshold with enough base", () => {
  // 14 วัน: สัปดาห์ก่อนวันละ 20,000 สัปดาห์นี้วันละ 10,000 ที่อุดร ส่วนตรังเล็กเกินเกณฑ์
  const udon = [...Array(7).fill(20_000), ...Array(7).fill(10_000)];
  const trang = [...Array(7).fill(1_000), ...Array(7).fill(100)];
  const sales = { months: { "2026-12": { "อุดรธานี": [...udon, ...Array(17).fill(null)], "ตรัง": [...trang, ...Array(17).fill(null)] } } };
  const r = businessWatch({
    sales,
    queues: {
      cur: { since: "a", until: "b", totals: q("", 0, 0), branches: [q("อุดร", 30, 10, 10)] },
      prev: { since: "c", until: "d", totals: q("", 0, 0), branches: [q("อุดร", 50, 40)] },
    },
    ads: null,
    metrics: [
      { branch: "อุดร", metric: "รีวิว Google", value: 190, measured_on: "2026-12-07" },
      { branch: "อุดร", metric: "รีวิว Google", value: 183, measured_on: "2026-11-29" },
    ],
    today: "2026-12-15",
  });
  const kinds = r.alerts.map((a) => `${a.kind}:${a.branch}`).sort();
  assertEquals(kinds, ["queues:อุดรธานี", "sales:อุดรธานี", "show_rate:อุดรธานี"]);
  const udonCard = r.branches.find((b) => b.branch === "อุดรธานี")!;
  assertEquals(udonCard.booked, 30);
  assertEquals(udonCard.metrics?.[0].change, 7);
  assertEquals(r.missing_sources, ["แอดรายสาขา"]);
  assertEquals(formatWatchThai(r).includes("ต้องดู 3 เรื่อง"), true);
});
