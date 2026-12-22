// วาดกราฟและการ์ดสรุปตัวเลขเป็น SVG แล้ว render-chart แปลงเป็น PNG ส่งเข้าไลน์
//
// 22 ธ.ค. 2569 ตั้มขอให้แงว "ทำเป็นภาพให้หน่อย" จากสรุปภาพรวมธุรกิจ แงวตอบว่าทำรูปไม่ได้
// ไม่ใช้ AI วาดรูป เพราะโมเดลวาดรูปทำตัวเลขเพี้ยนได้ ซึ่งอันตรายกับรายงานยอดขาย
// วาดเองจากตัวเลขจริงที่ส่งมา ตัวเลขบนรูปจึงตรงกับข้อมูลทุกตัว

export type ChartItem = { label: string; value: number; note?: string; unit?: string };
export type ChartSeries = { name: string; values: number[] };
export type ChartSpec = {
  type: "bar" | "line" | "card";
  title: string;
  subtitle?: string;
  unit?: string; // "฿" ขึ้นหน้าตัวเลข นอกนั้นต่อท้าย เช่น "คิว" "%"
  items?: ChartItem[]; // bar และ card
  labels?: string[]; // line: แกนนอน
  series?: ChartSeries[]; // line: ไม่เกิน 4 เส้น
  source?: string; // ที่มาของตัวเลข แสดงมุมล่าง
};

export const MAX_BARS = 40;
export const MAX_CARD_ITEMS = 12;
export const MAX_POINTS = 62;
const W = 1080;
const FONT = "Sarabun";
const INK = "#1d2433";
const MUTED = "#6b7385";
const GRID = "#e6e9f0";
const BG = "#ffffff";
const COLORS = ["#3d5afe", "#ff8a3d", "#16a34a", "#c026d3"];

export function esc(s: string): string {
  // สระอำทับตัวถัดไปตอน resvg วาด แยกเป็นนิคหิต + สระอา หน้าตาเหมือนเดิม
  return String(s ?? "").replace(/\u0E33/g, "\u0E4D\u0E32").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function fmt(v: number, unit = ""): string {
  const abs = Math.abs(v);
  const digits = abs >= 100 || Number.isInteger(v) ? 0 : abs >= 10 ? 1 : 2;
  const n = v.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
  if (!unit) return n;
  return unit === "฿" ? `฿${n}` : unit === "%" ? `${n}%` : `${n} ${unit}`;
}

// ตัดชื่อยาวไม่ให้ล้นพื้นที่ นับตามตัวอักษรที่กินที่จริง สระบนล่างของไทยไม่กินที่
function visibleLen(s: string): number {
  return [...s].filter((c) => !/[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/.test(c)).length;
}
function cut(s: string, n: number): string {
  if (visibleLen(s) <= n) return s;
  let out = "";
  for (const c of s) {
    if (visibleLen(out + c) > n - 1) break;
    out += c;
  }
  return out + "…";
}

function header(spec: ChartSpec): { svg: string; top: number } {
  let svg = `<text x="48" y="72" font-size="40" font-weight="bold" fill="${INK}">${esc(cut(spec.title, 44))}</text>`;
  let top = 100;
  if (spec.subtitle) {
    svg += `<text x="48" y="114" font-size="26" fill="${MUTED}">${esc(cut(spec.subtitle, 70))}</text>`;
    top = 140;
  }
  return { svg, top };
}

function footer(spec: ChartSpec, h: number): string {
  return spec.source ? `<text x="48" y="${h - 28}" font-size="20" fill="${MUTED}">${esc(cut(spec.source, 90))}</text>` : "";
}

function wrap(spec: ChartSpec, body: string, h: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${h}" viewBox="0 0 ${W} ${h}" font-family="${FONT}">` +
    `<rect width="100%" height="100%" fill="${BG}"/>${body}${footer(spec, h)}</svg>`;
}

function barChart(spec: ChartSpec): string {
  const items = (spec.items ?? []).slice(0, MAX_BARS);
  const { svg: head, top } = header(spec);
  const row = items.length > 20 ? 34 : 52;
  const barH = row - 14;
  const fs = items.length > 20 ? 20 : 24;
  const labelW = 230;
  const x0 = 48 + labelW + 12;
  const maxW = W - x0 - 170;
  const max = Math.max(...items.map((i) => Math.abs(i.value)), 1);
  let body = head;
  items.forEach((it, i) => {
    const y = top + 20 + i * row;
    const w = Math.max(2, (maxW * Math.abs(it.value)) / max);
    const color = it.value < 0 ? "#e11d48" : COLORS[0];
    body += `<text x="${48 + labelW}" y="${y + barH / 2 + fs * 0.36}" text-anchor="end" font-size="${fs}" fill="${INK}">${esc(cut(it.label, 16))}</text>`;
    body += `<rect x="${x0}" y="${y}" width="${w.toFixed(1)}" height="${barH}" rx="6" fill="${color}"/>`;
    const note = it.note ? `  ${cut(it.note, 14)}` : "";
    body += `<text x="${(x0 + w + 10).toFixed(1)}" y="${y + barH / 2 + fs * 0.36}" font-size="${fs}" fill="${INK}">${esc(fmt(it.value, it.unit ?? spec.unit) + note)}</text>`;
  });
  const h = top + 20 + items.length * row + (spec.source ? 70 : 40);
  return wrap(spec, body, h);
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function lineChart(spec: ChartSpec): string {
  const labels = (spec.labels ?? []).slice(0, MAX_POINTS);
  const series = (spec.series ?? []).slice(0, COLORS.length).map((s) => ({ ...s, values: s.values.slice(0, labels.length) }));
  const { svg: head, top } = header(spec);
  const legendH = series.length > 1 ? 44 : 0;
  const plotTop = top + 30 + legendH;
  const plotH = 520;
  const left = 150, right = W - 48;
  const all = series.flatMap((s) => s.values).filter((v) => Number.isFinite(v));
  const minV = Math.min(0, ...all);
  const maxV = niceMax(Math.max(...all, 0));
  const y = (v: number) => plotTop + plotH - ((v - minV) / (maxV - minV || 1)) * plotH;
  const x = (i: number) => left + (labels.length <= 1 ? 0 : (i * (right - left)) / (labels.length - 1));
  let body = head;
  series.forEach((s, i) => {
    if (series.length < 2) return;
    const lx = 48 + i * 250;
    body += `<rect x="${lx}" y="${top + 14}" width="26" height="8" rx="4" fill="${COLORS[i]}"/>` +
      `<text x="${lx + 36}" y="${top + 26}" font-size="22" fill="${INK}">${esc(cut(s.name, 16))}</text>`;
  });
  for (let k = 0; k <= 4; k++) {
    const v = minV + ((maxV - minV) * k) / 4;
    const gy = y(v);
    body += `<line x1="${left}" y1="${gy.toFixed(1)}" x2="${right}" y2="${gy.toFixed(1)}" stroke="${GRID}" stroke-width="2"/>` +
      `<text x="${left - 14}" y="${(gy + 8).toFixed(1)}" text-anchor="end" font-size="20" fill="${MUTED}">${esc(fmt(v, spec.unit))}</text>`;
  }
  const every = Math.max(1, Math.ceil(labels.length / 10));
  labels.forEach((l, i) => {
    if (i % every !== 0 && i !== labels.length - 1) return;
    body += `<text x="${x(i).toFixed(1)}" y="${plotTop + plotH + 34}" text-anchor="middle" font-size="20" fill="${MUTED}">${esc(cut(l, 10))}</text>`;
  });
  series.forEach((s, i) => {
    const pts = s.values.map((v, j) => Number.isFinite(v) ? `${x(j).toFixed(1)},${y(v).toFixed(1)}` : null).filter(Boolean);
    body += `<polyline points="${pts.join(" ")}" fill="none" stroke="${COLORS[i]}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>`;
    const lastIdx = s.values.length - 1;
    if (lastIdx >= 0 && Number.isFinite(s.values[lastIdx])) {
      body += `<circle cx="${x(lastIdx).toFixed(1)}" cy="${y(s.values[lastIdx]).toFixed(1)}" r="7" fill="${COLORS[i]}"/>`;
    }
  });
  const h = plotTop + plotH + 60 + (spec.source ? 60 : 20);
  return wrap(spec, body, h);
}

function cardChart(spec: ChartSpec): string {
  const items = (spec.items ?? []).slice(0, MAX_CARD_ITEMS);
  const { svg: head, top } = header(spec);
  const cols = items.length <= 3 ? 1 : 2;
  const gap = 24;
  const cw = (W - 96 - gap * (cols - 1)) / cols;
  const ch = 150;
  let body = head;
  items.forEach((it, i) => {
    const cx = 48 + (i % cols) * (cw + gap);
    const cy = top + 20 + Math.floor(i / cols) * (ch + gap);
    body += `<rect x="${cx}" y="${cy}" width="${cw}" height="${ch}" rx="18" fill="#f4f6fb"/>`;
    body += `<text x="${cx + 28}" y="${cy + 46}" font-size="26" fill="${MUTED}">${esc(cut(it.label, cols === 1 ? 50 : 24))}</text>`;
    body += `<text x="${cx + 28}" y="${cy + 108}" font-size="50" font-weight="bold" fill="${INK}">${esc(fmt(it.value, it.unit ?? spec.unit))}</text>`;
    if (it.note) {
      const neg = /^[-−▼]/.test(it.note.trim());
      const pos = /^[+▲]/.test(it.note.trim());
      const color = neg ? "#e11d48" : pos ? "#16a34a" : MUTED;
      body += `<text x="${cx + 28}" y="${cy + 138}" font-size="22" fill="${color}">${esc(cut(it.note, cols === 1 ? 60 : 30))}</text>`;
    }
  });
  const h = top + 20 + Math.ceil(items.length / cols) * (ch + gap) + (spec.source ? 70 : 30);
  return wrap(spec, body, h);
}

export function validateSpec(spec: any): string | null {
  if (!spec || typeof spec !== "object") return "ไม่มีข้อมูลกราฟ";
  if (!["bar", "line", "card"].includes(spec.type)) return "type ต้องเป็น bar, line หรือ card";
  if (!String(spec.title ?? "").trim()) return "ต้องมี title";
  const num = (v: any) => typeof v === "number" && Number.isFinite(v);
  if (spec.type === "line") {
    if (!Array.isArray(spec.labels) || spec.labels.length < 2) return "กราฟเส้นต้องมี labels อย่างน้อย 2 จุด";
    if (!Array.isArray(spec.series) || !spec.series.length) return "กราฟเส้นต้องมี series";
    for (const s of spec.series) {
      if (!Array.isArray(s.values) || !s.values.every(num)) return `เส้น "${s.name}" มีค่าที่ไม่ใช่ตัวเลข`;
    }
  } else {
    if (!Array.isArray(spec.items) || !spec.items.length) return "ต้องมี items อย่างน้อย 1 รายการ";
    for (const it of spec.items) {
      if (!String(it.label ?? "").trim() || !num(it.value)) return "ทุกรายการต้องมี label และ value เป็นตัวเลข";
    }
  }
  return null;
}

export function chartSvg(spec: ChartSpec): string {
  return spec.type === "line" ? lineChart(spec) : spec.type === "card" ? cardChart(spec) : barChart(spec);
}

// ตัวเลขบนรูปต้องมาจากเครื่องมือที่เรียกในรอบนี้ กันโมเดลแต่งตัวเลขขึ้นมาเองแล้วออกมาเป็นรูปที่ดูน่าเชื่อ
// ยอมให้ปัดเศษได้ (ทศนิยม หลักร้อย หลักพัน) เพราะคนมักขอตัวเลขกลม ๆ บนกราฟ
export function numbersIn(text: string): number[] {
  return [...text.matchAll(/-?\d[\d,]*(?:\.\d+)?/g)].map((m) => Number(m[0].replace(/,/g, ""))).filter(Number.isFinite);
}

export function unknownNumbers(spec: ChartSpec, known: number[]): number[] {
  const values = spec.type === "line"
    ? (spec.series ?? []).flatMap((s) => s.values)
    : (spec.items ?? []).map((i) => i.value);
  const set = known;
  const close = (v: number) =>
    set.some((k) => {
      if (k === v) return true;
      const tol = Math.max(Math.abs(k) * 0.005, 0.051);
      return Math.abs(k - v) <= tol || [100, 1000].some((r) => Math.round(k / r) * r === v);
    });
  return [...new Set(values.filter((v) => !close(v)))];
}
