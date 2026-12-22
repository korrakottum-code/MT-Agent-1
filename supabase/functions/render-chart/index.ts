// แปลงกราฟ SVG เป็น PNG แล้วเก็บในที่เก็บไฟล์ คืนลิงก์ให้ line-webhook ส่งเข้าไลน์
//
// แยกเป็นฟังก์ชันของตัวเอง เพราะแต่ละคำขอได้เวลาประมวลผลแค่ 2 วินาที
// การเปิดตัวแปลงภาพ (wasm) กับการวาดใช้ราว 0.6 วินาที ถ้าทำในตัวตอบแชทจะไปกินเวลาของการคิดคำตอบ
// ฟอนต์ Sarabun (OFL) กับไฟล์ wasm เก็บในที่เก็บไฟล์ของเราเอง ไม่พึ่งเว็บภายนอกตอนใช้งาน

import { createClient } from "jsr:@supabase/supabase-js@2";
import { initWasm, Resvg } from "npm:@resvg/resvg-wasm@2.6.2";
import { chartSvg, type ChartSpec, validateSpec } from "../_shared/chart_svg.ts";
import { dashboardSvg, type DashboardSpec, normalizeDashboard, stripMissing, validateDashboard } from "../_shared/dashboard_svg.ts";
import opentype from "npm:opentype.js@1.3.4";

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const BUCKET = "task-attachments";
const ASSETS = "assets/chart";
const LINK_TTL = 7 * 24 * 3600;

let ready: Promise<Uint8Array[]> | null = null;
// แดชบอร์ดต้องวัดความกว้างตัวอักษรเพื่อตัดบรรทัด อ่านฟอนต์ด้วย opentype เฉพาะตอนทำแดชบอร์ด (ราว 0.2 วินาที)
let metrics: { measure: (t: string, s: number, b: boolean) => number; has: (c: string) => boolean } | null = null;
function fontMetrics(fonts: Uint8Array[]) {
  if (metrics) return metrics;
  const [r, b] = fonts.map((f) => opentype.parse(f.slice().buffer));
  metrics = {
    measure: (t, s, bold) => (bold ? b : r).getAdvanceWidth(String(t).replace(/\u0E33/g, "\u0E4D\u0E32"), s),
    has: (c) => r.charToGlyphIndex(c) > 0 && b.charToGlyphIndex(c) > 0,
  };
  return metrics;
}

async function download(path: string): Promise<Uint8Array> {
  const { data, error } = await supabase.storage.from(BUCKET).download(path);
  if (error || !data) throw new Error(`โหลด ${path} ไม่ได้: ${error?.message ?? "ไม่มีไฟล์"}`);
  return new Uint8Array(await data.arrayBuffer());
}

function prepare(): Promise<Uint8Array[]> {
  ready ??= (async () => {
    const [wasm, regular, bold] = await Promise.all([
      download(`${ASSETS}/resvg-2.6.2.wasm`),
      download(`${ASSETS}/Sarabun-Regular.ttf`),
      download(`${ASSETS}/Sarabun-Bold.ttf`),
    ]);
    await initWasm(wasm);
    return [regular, bold];
  })().catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

Deno.serve(async (req) => {
  const key = Deno.env.get("CRON_SECRET") ?? "";
  if (!key || req.headers.get("x-cron-key") !== key) return new Response("forbidden", { status: 403 });
  try {
    const { spec, dashboard: raw, test } = await req.json();
    const dashboard = raw ? normalizeDashboard(raw) : null;
    const bad = dashboard ? validateDashboard(dashboard) : validateSpec(spec);
    if (bad) return Response.json({ error: bad }, { status: 400 });
    const fonts = await prepare();
    let svg: string, width: number;
    if (dashboard) {
      const fm = fontMetrics(fonts);
      svg = dashboardSvg(stripMissing(dashboard as DashboardSpec, fm.has), fm.measure).svg;
      width = 1440;
    } else {
      svg = chartSvg(spec as ChartSpec);
      width = 1080;
    }
    const png = new Resvg(svg, {
      font: { fontBuffers: fonts, defaultFontFamily: "Sarabun", loadSystemFonts: false },
      fitTo: { mode: "width", value: width },
    }).render().asPng();

    const path = `charts/${test ? "_test/" : ""}${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.png`;
    const { error: upErr } = await supabase.storage.from(BUCKET).upload(path, png, { contentType: "image/png" });
    if (upErr) return Response.json({ error: `เก็บรูปไม่สำเร็จ: ${upErr.message}` }, { status: 500 });
    const { data: signed, error: signErr } = await supabase.storage.from(BUCKET).createSignedUrl(path, LINK_TTL);
    if (signErr || !signed?.signedUrl) return Response.json({ error: "ทำลิงก์รูปไม่สำเร็จ" }, { status: 500 });
    // ไลน์รับรูปตัวอย่างได้ไม่เกิน 1MB กราฟของเราเล็กกว่านั้นมาก ถ้าเกินค่อยให้ที่เก็บไฟล์ย่อให้
    let preview = signed.signedUrl;
    if (png.length > 900_000) {
      const { data: small } = await supabase.storage.from(BUCKET)
        .createSignedUrl(path, LINK_TTL, { transform: { width: 720, quality: 75 } });
      if (small?.signedUrl) preview = small.signedUrl;
    }
    return Response.json({ path, url: signed.signedUrl, preview, bytes: png.length });
  } catch (e) {
    console.error("render-chart failed:", e);
    return Response.json({ error: String(e).slice(0, 300) }, { status: 500 });
  }
});
