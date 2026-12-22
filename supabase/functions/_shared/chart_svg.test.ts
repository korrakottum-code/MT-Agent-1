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
