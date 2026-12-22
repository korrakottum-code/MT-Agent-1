import { assertEquals } from "jsr:@std/assert@1";
import { chartSvg, fmt, numbersIn, unknownNumbers, validateSpec } from "./chart_svg.ts";

Deno.test("numbers on the chart must come from tool output", () => {
  const known = numbersIn(JSON.stringify({ total: 3254800.5, show_rate_pct: 70.2, branches: [{ total: 1430705 }] }));
  const spec = { type: "card" as const, title: "t", items: [
    { label: "a", value: 3254800 }, { label: "b", value: 70.2 }, { label: "c", value: 1431000 }, { label: "d", value: 999999 },
  ] };
  assertEquals(unknownNumbers(spec, known), [999999]);
});

Deno.test("spec validation and formatting", () => {
  assertEquals(validateSpec({ type: "pie", title: "x" }) !== null, true);
  assertEquals(validateSpec({ type: "bar", title: "x", items: [{ label: "a", value: "1" }] }) !== null, true);
  assertEquals(validateSpec({ type: "line", title: "x", labels: ["1", "2"], series: [{ name: "s", values: [1, 2] }] }), null);
  assertEquals(fmt(3254800, "฿"), "฿3,254,800");
  assertEquals(fmt(70.2, "%"), "70.2%");
  assertEquals(fmt(627, "คิว"), "627 คิว");
});

Deno.test("labels are escaped", () => {
  const svg = chartSvg({ type: "bar", title: "<x>", items: [{ label: "a&b", value: 1 }] });
  assertEquals(svg.includes("&lt;x&gt;") && svg.includes("a&amp;b"), true);
});

import { normalizeDashboard, validateDashboard } from "./dashboard_svg.ts";
Deno.test("dashboard spec slips are normalized", () => {
  const d = normalizeDashboard({
    header: { title: "t" },
    sections: [
      { kind: "columns", columns: [{ title: "a", blocks: [{ rows: [["x", 1200]], columns: ["c1", "c2"] }] }] },
      { kind: "panel", title: "b", blocks: [{ items: [{ label: "Nano", pct: 42, value: 15 }] }] },
      { kind: "kpis", items: [{ label: "k", value: 4854 }] },
    ],
  });
  assertEquals(validateDashboard(d), null);
  assertEquals(d.sections[0].panels[0].blocks[0].kind, "table");
  assertEquals(d.sections[0].panels[0].blocks[0].rows[0][1], "1,200");
  assertEquals(d.sections[1].panel.blocks[0].kind, "bars");
  assertEquals(d.sections[1].panel.blocks[0].items[0].pct, 42);
  assertEquals(d.sections[2].items[0].value, "4,854");
});
