import { assertEquals } from "jsr:@std/assert@1";
import {
  cancelConfirm, delayButtons, dueForAsk, newDueAt, overdueButtons, overdueCarousel, parseOverduePostback, startOfThaiToday,
} from "./overdue_ask.ts";

const ID = "3f1c2b4a-1111-4222-8333-944455556666";

Deno.test("postback data round-trips and rejects junk", () => {
  assertEquals(parseOverduePostback(`ot:done:${ID}`), { kind: "done", taskId: ID });
  assertEquals(parseOverduePostback(`ot:delay:${ID}:3`), { kind: "delay", taskId: ID, days: 3 });
  assertEquals(parseOverduePostback(`ot:delay:${ID}:99`), null);
  assertEquals(parseOverduePostback(`ot:done:not-a-uuid`), null);
  assertEquals(parseOverduePostback(`xx:done:${ID}`), null);
  assertEquals(parseOverduePostback(`ot:drop_table:${ID}`), null);
});

Deno.test("buttons stay inside LINE limits for long titles", () => {
  const long = "ก".repeat(500);
  const b = overdueButtons({ id: ID, title: long, due_at: "2026-11-25T13:00:00Z" }, "ตั้ม", true);
  assertEquals([...b.template.text].length <= 160, true);
  assertEquals(b.template.actions.length, 3);
  for (const a of [...b.template.actions, ...delayButtons({ id: ID, title: long }).template.actions,
    ...cancelConfirm({ id: ID, title: long }).template.actions]) {
    assertEquals([...a.label].length <= 20, true);
    assertEquals(a.data.length <= 300, true);
    assertEquals(parseOverduePostback(a.data) !== null, true);
  }
  assertEquals([...delayButtons({ id: ID, title: long }).template.text].length <= 160, true);
  assertEquals([...cancelConfirm({ id: ID, title: long }).template.text].length <= 240, true);
});

Deno.test("dates use Thai time", () => {
  // 01:30 ไทยวันที่ 9 = 18:30 UTC วันที่ 8
  const now = new Date("2026-12-08T18:30:00Z");
  assertEquals(startOfThaiToday(now).toISOString(), "2026-12-08T17:00:00.000Z");
  assertEquals(newDueAt(1, now), "2026-12-10T11:00:00.000Z");
});

Deno.test("asks once, then once more after two days, then stops", () => {
  const now = new Date("2026-12-10T02:00:00Z");
  assertEquals(dueForAsk({ overdue_ask_count: 0, overdue_asked_at: null }, now), true);
  assertEquals(dueForAsk({ overdue_ask_count: 1, overdue_asked_at: "2026-12-09T02:00:00Z" }, now), false);
  assertEquals(dueForAsk({ overdue_ask_count: 1, overdue_asked_at: "2026-12-08T02:00:05Z" }, now), true);
  assertEquals(dueForAsk({ overdue_ask_count: 2, overdue_asked_at: "2026-12-01T02:00:00Z" }, now), false);
});

Deno.test("carousel keeps every card inside LINE limits", () => {
  const now = new Date("2026-12-09T02:00:00Z");
  const ts = Array.from({ length: 12 }, (_, i) => ({
    id: ID, title: "งานยาวมาก ".repeat(30) + i, due_at: "2026-11-01T10:00:00Z", creator: "คลัง",
  }));
  const c = overdueCarousel(ts, now);
  assertEquals(c.template.columns.length, 10);
  for (const col of c.template.columns) {
    assertEquals([...col.text].length <= 120, true);
    assertEquals(col.actions.length, 3);
  }
  assertEquals([...c.altText].length <= 400, true);
});
