// แดชบอร์ดอินโฟกราฟิกรูปยาวรูปเดียว: หัวรายงาน การ์ดตัวเลข แผงสองคอลัมน์ ตาราง กล่องเตือน รายการที่ต้องทำ
//
// 22 ธ.ค. 2569 ตั้มส่งตัวอย่างรายงาน PR แบบแดชบอร์ดมาให้ แล้วถามว่าแงวทำแบบนี้ได้ไหม
// make_chart ทำได้แค่การ์ดกับกราฟเดี่ยว ไฟล์นี้จัดหน้าแบบซ้อนกล่องจากบนลงล่าง
// SVG ไม่ตัดบรรทัดเอง จึงวัดความกว้างตัวอักษรจากฟอนต์จริง (measure) แล้วตัดคำไทยด้วย Intl.Segmenter
// ส่วนการวางสระวรรณยุกต์ให้ resvg ทำตอนแปลงเป็นรูป

export type Tone = "good" | "warn" | "bad" | "info" | "neutral";
export type Measure = (text: string, size: number, bold: boolean) => number;

export type Block =
  | { kind: "donut"; percent: number; center_label?: string; items?: { label: string; value: string; tone?: Tone }[]; total?: { label: string; value: string } }
  | { kind: "bars"; items: { label: string; pct: number; value: string; tone?: Tone }[] }
  | { kind: "list"; items: { label: string; value: string; highlight?: boolean }[] }
  | { kind: "tiles"; title?: string; items: { title: string; value: string; sub?: string; tone?: Tone }[] }
  | { kind: "alerts"; items: { title: string; body: string; tone?: Tone }[] }
  | { kind: "table"; columns: string[]; rows: string[][]; highlight_rows?: number[]; pill_column?: number }
  | { kind: "steps"; items: string[]; tone?: Tone }
  | { kind: "callout"; text: string; tone?: Tone }
  | { kind: "text"; text: string };

export type Panel = { title?: string; note?: string; badge?: string; tone?: Tone; blocks: Block[] };
export type Section =
  | { kind: "kpis"; items: { label: string; value: string; suffix?: string; sub?: string; tag?: string; tone?: Tone }[] }
  | { kind: "panel"; panel: Panel }
  | { kind: "columns"; panels: Panel[] };

export type DashboardSpec = {
  header: { eyebrow?: string; title: string; subtitle?: string; badge?: string; badge_lines?: string[] };
  sections: Section[];
  footer?: { left?: string; right?: string };
};

const W = 1440, M = 48, GAP = 24, R = 22;
const C = {
  bg: "#f3f5f8", card: "#ffffff", line: "#e3e8ef", ink: "#17202e", sub: "#5d6878", faint: "#8a94a3",
  head1: "#0f4c4f", head2: "#1b6a6a", track: "#e6eaf0",
};
const TONE: Record<Tone, { main: string; soft: string; text: string }> = {
  good: { main: "#119c86", soft: "#e8f8f3", text: "#0b7a69" },
  warn: { main: "#d9822b", soft: "#fff7e6", text: "#a65e12" },
  bad: { main: "#e0344f", soft: "#fdecef", text: "#b4233b" },
  info: { main: "#2f6fe0", soft: "#eaf1fe", text: "#1f56b8" },
  neutral: { main: "#5d6878", soft: "#f1f3f6", text: "#3d4757" },
};
const tone = (t?: Tone) => TONE[t && TONE[t] ? t : "neutral"];
const SERIES: Tone[] = ["good", "info", "warn", "bad", "neutral"];

// สระอำ (U+0E33) ทับตัวถัดไปเวลา resvg วาดด้วย Sarabun แยกเป็นนิคหิต + สระอา ซึ่งหน้าตาเหมือนกันและวาดถูก
export function esc(s: unknown): string {
  return String(s ?? "").replace(/\u0E33/g, "\u0E4D\u0E32").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// ---------------------------------------------------------------- ตัวอักษร

type Run = { text: string; bold: boolean };
type Line = Run[];

// **ตัวหนา** ในข้อความ
function runsOf(text: string, bold = false): Run[] {
  const out: Run[] = [];
  String(text ?? "").split(/(\*\*[^*]+\*\*)/g).forEach((p) => {
    if (!p) return;
    if (p.startsWith("**") && p.endsWith("**")) out.push({ text: p.slice(2, -2), bold: true });
    else out.push({ text: p, bold });
  });
  return out;
}

const seg = new Intl.Segmenter("th", { granularity: "word" });

export function wrap(text: string, width: number, size: number, measure: Measure, bold = false, maxLines = 99): Line[] {
  const lines: Line[] = [];
  let cur: Line = [], w = 0;
  const push = () => {
    if (cur.length) lines.push(cur);
    cur = [];
    w = 0;
  };
  for (const para of String(text ?? "").split("\n")) {
    for (const run of runsOf(para, bold)) {
      for (const { segment } of seg.segment(run.text)) {
        const sw = measure(segment, size, run.bold);
        if (w + sw > width && w > 0) {
          push();
          if (/^\s+$/.test(segment)) continue;
        }
        const last = cur[cur.length - 1];
        if (last && last.bold === run.bold) last.text += segment;
        else cur.push({ text: segment, bold: run.bold });
        w += sw;
      }
    }
    push();
  }
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    const last = kept[maxLines - 1];
    last[last.length - 1].text = last[last.length - 1].text.replace(/\s*$/, "") + "…";
    return kept;
  }
  return lines;
}

function textLines(lines: Line[], x: number, y: number, size: number, lh: number, fill: string, anchor = "start"): string {
  return lines.map((ln, i) =>
    `<text x="${x}" y="${(y + i * lh).toFixed(1)}" font-size="${size}" fill="${fill}" text-anchor="${anchor}">` +
    ln.map((r) => `<tspan font-weight="${r.bold ? "bold" : "normal"}">${esc(r.text)}</tspan>`).join("") + `</text>`
  ).join("");
}

function one(text: string | number, x: number, y: number, size: number, fill: string, opts: { bold?: boolean; anchor?: string } = {}): string {
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" font-weight="${opts.bold ? "bold" : "normal"}" text-anchor="${opts.anchor ?? "start"}">${esc(text)}</text>`;
}

// ตัดข้อความบรรทัดเดียวให้พอดีความกว้าง
function fit(text: string | number, width: number, size: number, measure: Measure, bold = false): string {
  const s = String(text ?? "");
  if (measure(s, size, bold) <= width) return s;
  let out = "";
  for (const { segment } of seg.segment(s)) {
    if (measure(out + segment + "…", size, bold) > width) break;
    out += segment;
  }
  return out.replace(/\s+$/, "") + "…";
}

function pill(text: string, x: number, y: number, t: Tone | undefined, measure: Measure, size = 18): { svg: string; w: number } {
  const c = tone(t);
  const w = measure(text, size, true) + 22;
  return {
    svg: `<rect x="${x}" y="${y - size - 3}" width="${w.toFixed(1)}" height="${size + 12}" rx="${(size + 12) / 2}" fill="${c.main}" fill-opacity="0.16"/>` +
      one(text, x + 11, y + 1, size, c.text, { bold: true }),
    w,
  };
}

// ---------------------------------------------------------------- บล็อกในแผง

type Drawn = { svg: string; h: number };

function drawBlock(b: Block, x: number, y: number, w: number, m: Measure): Drawn {
  switch (b.kind) {
    case "text": {
      const lines = wrap(b.text, w, 22, m);
      return { svg: textLines(lines, x, y + 24, 22, 34, C.sub), h: lines.length * 34 + 6 };
    }
    case "callout": {
      const c = tone(b.tone ?? "warn");
      const lines = wrap(b.text, w - 40, 20, m);
      const h = lines.length * 31 + 30;
      return {
        svg: `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${c.soft}" stroke="${c.main}" stroke-opacity="0.35"/>` +
          textLines(lines, x + 20, y + 36, 20, 31, c.text),
        h,
      };
    }
    case "list": {
      let svg = "";
      b.items.forEach((it, i) => {
        const yy = y + i * 46;
        const hl = it.highlight;
        svg += `<rect x="${x}" y="${yy}" width="${w}" height="38" rx="8" fill="${hl ? TONE.good.soft : "#f7f9fb"}"${hl ? ` stroke="${TONE.good.main}" stroke-opacity="0.5"` : ""}/>`;
        svg += one(fit(it.label, w * 0.6, 21, m, hl), x + 14, yy + 27, 21, hl ? TONE.good.text : C.ink, { bold: hl });
        svg += one(it.value, x + w - 14, yy + 27, hl ? 24 : 21, hl ? TONE.good.text : C.ink, { bold: true, anchor: "end" });
      });
      return { svg, h: b.items.length * 46 };
    }
    case "donut": {
      const size = 190, cx = x + size / 2, cy = y + size / 2 + 4, r = 76;
      const pct = Math.max(0, Math.min(100, b.percent));
      const circ = 2 * Math.PI * r;
      let svg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${C.track}" stroke-width="26"/>` +
        `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${TONE.good.main}" stroke-width="26" ` +
        `stroke-dasharray="${(circ * pct / 100).toFixed(1)} ${circ.toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"/>` +
        one(`${Number(pct.toFixed(1))}%`, cx, cy + 12, 40, C.ink, { bold: true, anchor: "middle" });
      if (b.center_label) svg += one(b.center_label, cx, cy + 42, 18, C.sub, { anchor: "middle" });
      const lx = x + size + 30, lw = w - size - 30;
      let ly = y + 10;
      (b.items ?? []).forEach((it, i) => {
        const c = tone(it.tone ?? SERIES[i % SERIES.length]);
        svg += `<circle cx="${lx + 8}" cy="${ly + 20}" r="7" fill="${c.main}"/>` +
          one(fit(it.label, lw * 0.62, 20, m), lx + 24, ly + 27, 20, C.ink) +
          one(it.value, lx + lw, ly + 27, 20, C.ink, { bold: true, anchor: "end" });
        ly += 40;
      });
      if (b.total) {
        svg += `<rect x="${lx}" y="${ly + 4}" width="${lw}" height="42" rx="8" fill="${TONE.good.soft}" stroke="${TONE.good.main}" stroke-opacity="0.5"/>` +
          one(fit(b.total.label, lw * 0.55, 20, m, true), lx + 12, ly + 32, 20, TONE.good.text, { bold: true }) +
          one(b.total.value, lx + lw - 12, ly + 33, 25, TONE.good.text, { bold: true, anchor: "end" });
        ly += 50;
      }
      return { svg, h: Math.max(size + 10, ly - y) };
    }
    case "bars": {
      let svg = "";
      b.items.forEach((it, i) => {
        const yy = y + i * 64;
        const c = tone(it.tone ?? SERIES[i % SERIES.length]);
        const pct = Math.max(0, Math.min(100, it.pct));
        svg += one(fit(it.label, w * 0.7, 21, m), x + 2, yy + 22, 21, C.ink) +
          one(it.value, x + w, yy + 22, 21, C.ink, { bold: true, anchor: "end" }) +
          `<rect x="${x}" y="${yy + 34}" width="${w}" height="14" rx="7" fill="${C.track}"/>` +
          `<rect x="${x}" y="${yy + 34}" width="${Math.max(14, (w * pct) / 100).toFixed(1)}" height="14" rx="7" fill="${c.main}"/>`;
      });
      return { svg, h: b.items.length * 64 };
    }
    case "tiles": {
      let svg = "", top = y;
      if (b.title) {
        const lines = wrap(b.title, w, 20, m, true, 2);
        svg += textLines(lines, x, y + 22, 20, 30, C.ink);
        top += lines.length * 30 + 10;
      }
      const n = Math.min(b.items.length, 3) || 1;
      const tw = (w - (n - 1) * 16) / n;
      const rows = Math.ceil(b.items.length / n);
      b.items.forEach((it, i) => {
        const tx = x + (i % n) * (tw + 16), ty = top + Math.floor(i / n) * 122;
        const c = tone(it.tone ?? "good");
        svg += `<rect x="${tx}" y="${ty}" width="${tw}" height="106" rx="12" fill="${c.soft}" stroke="${c.main}" stroke-opacity="0.35"/>` +
          one(fit(it.title, tw - 28, 20, m, true), tx + 14, ty + 30, 20, C.ink, { bold: true }) +
          one(fit(it.value, tw - 28, 24, m, true), tx + 14, ty + 62, 24, c.text, { bold: true }) +
          (it.sub ? one(fit(it.sub, tw - 28, 17, m), tx + 14, ty + 92, 17, C.sub) : "");
      });
      return { svg, h: top - y + rows * 122 - 16 };
    }
    case "alerts": {
      const cols = w > 900 ? 2 : 1;
      const aw = (w - (cols - 1) * 20) / cols;
      const laid = b.items.map((it) => {
        const t = wrap(it.title, aw - 44, 22, m, true, 2);
        const body = wrap(it.body, aw - 44, 19, m, false, 4);
        return { it, t, body, h: 24 + t.length * 32 + body.length * 29 + 14 };
      });
      let svg = "", yy = y;
      for (let i = 0; i < laid.length; i += cols) {
        const row = laid.slice(i, i + cols);
        const rh = Math.max(...row.map((r) => r.h));
        row.forEach((r, j) => {
          const ax = x + j * (aw + 20);
          const c = tone(r.it.tone ?? "warn");
          svg += `<rect x="${ax}" y="${yy}" width="${aw}" height="${rh}" rx="12" fill="${c.soft}" stroke="${c.main}" stroke-opacity="0.35"/>` +
            `<rect x="${ax}" y="${yy}" width="6" height="${rh}" rx="3" fill="${c.main}"/>` +
            textLines(r.t, ax + 24, yy + 38, 22, 32, c.text) +
            textLines(r.body, ax + 24, yy + 38 + r.t.length * 32, 19, 29, C.sub);
        });
        yy += rh + 18;
      }
      return { svg, h: yy - y - 18 };
    }
    case "table": {
      const cols = b.columns.length || 1;
      // ความกว้างคอลัมน์ตามความยาวข้อความที่ยาวที่สุดในคอลัมน์นั้น แต่ไม่แคบกว่าส่วนแบ่งขั้นต่ำ
      const need = b.columns.map((h, ci) =>
        Math.max(m(h, 19, true), ...b.rows.map((r) => m(String(r[ci] ?? ""), 19, false) + (ci === b.pill_column ? 30 : 0))) + 28
      );
      const total = need.reduce((a, v) => a + v, 0);
      const widths = need.map((v) => Math.max(w / cols * 0.55, (v / total) * w));
      const scale = w / widths.reduce((a, v) => a + v, 0);
      for (let i = 0; i < widths.length; i++) widths[i] *= scale;
      const xs = widths.map((_, i) => x + widths.slice(0, i).reduce((a, v) => a + v, 0));
      let svg = `<rect x="${x}" y="${y}" width="${w}" height="50" rx="8" fill="#eef1f6"/>`;
      b.columns.forEach((h, ci) => svg += one(fit(h, widths[ci] - 24, 19, m, true), xs[ci] + 14, y + 33, 19, C.sub, { bold: true }));
      let yy = y + 50;
      b.rows.forEach((row, ri) => {
        const hl = (b.highlight_rows ?? []).includes(ri);
        if (hl) svg += `<rect x="${x}" y="${yy}" width="${w}" height="50" fill="${TONE.warn.soft}"/>`;
        row.slice(0, cols).forEach((cell, ci) => {
          const v = String(cell ?? "");
          if (ci === b.pill_column && v) {
            const t: Tone = /macro|ใหญ่|ด่วน|สูง/i.test(v) ? "warn" : /ลด|ต่ำ|ไม่|ขาด/.test(v) ? "bad" : "info";
            svg += pill(fit(v, widths[ci] - 40, 17, m, true), xs[ci] + 14, yy + 32, t, m, 17).svg;
          } else {
            const color = /^[-−▼]\s?\d/.test(v) ? TONE.bad.text : /^[+▲]\s?\d/.test(v) ? TONE.good.text : C.ink;
            svg += one(fit(v, widths[ci] - 24, 19, m, hl && ci === 0), xs[ci] + 14, yy + 32, 19, color, { bold: hl && ci === 0 });
          }
        });
        svg += `<line x1="${x}" y1="${yy + 50}" x2="${x + w}" y2="${yy + 50}" stroke="${C.line}" stroke-width="1.5"/>`;
        yy += 50;
      });
      return { svg, h: yy - y };
    }
    case "steps": {
      const c = tone(b.tone ?? "good");
      let svg = "", yy = y;
      b.items.forEach((s, i) => {
        const lines = wrap(s, w - 70, 20, m, false, 4);
        svg += `<circle cx="${x + 18}" cy="${yy + 18}" r="17" fill="${c.main === TONE.good.main ? C.head1 : c.main}"/>` +
          one(String(i + 1), x + 18, yy + 25, 19, "#fff", { bold: true, anchor: "middle" }) +
          textLines(lines, x + 52, yy + 25, 20, 31, C.ink);
        yy += Math.max(44, lines.length * 31 + 16);
      });
      return { svg, h: yy - y - 8 };
    }
  }
}

function blockGap(): number {
  return 22;
}

// ---------------------------------------------------------------- แผงและส่วน

function panelHeight(p: Panel, w: number, m: Measure): number {
  return drawPanel(p, 0, 0, w, 0, m).h;
}

function drawPanel(p: Panel, x: number, y: number, w: number, minH: number, m: Measure): Drawn {
  const pad = 32;
  let inner = "", yy = y + pad;
  if (p.title || p.note) {
    let titleX = x + pad;
    if (p.badge) {
      const b = pill(p.badge, titleX, yy + 26, p.tone ?? "good", m, 17);
      inner += b.svg;
      titleX += b.w + 12;
    }
    const noteW = p.note ? Math.min(m(p.note, 18, false), w * 0.45) : 0;
    if (p.title) inner += one(fit(p.title, w - pad * 2 - noteW - 20 - (titleX - x - pad), 26, m, true), titleX, yy + 28, 26, C.ink, { bold: true });
    if (p.note) inner += one(fit(p.note, w * 0.45, 18, m), x + w - pad, yy + 26, 18, C.faint, { anchor: "end" });
    yy += 60;
  }
  p.blocks.forEach((b, i) => {
    const d = drawBlock(b, x + pad, yy, w - pad * 2, m);
    inner += d.svg;
    yy += d.h + (i < p.blocks.length - 1 ? blockGap() : 0);
  });
  const h = Math.max(minH, yy - y + pad);
  const t = p.tone ? tone(p.tone) : null;
  const frame = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${R}" fill="${t ? t.soft : C.card}" stroke="${t ? t.main : C.line}" stroke-opacity="${t ? 0.45 : 1}" stroke-width="2"/>`;
  return { svg: frame + inner, h };
}

function drawKpis(items: Extract<Section, { kind: "kpis" }>["items"], y: number, m: Measure): Drawn {
  const n = Math.min(Math.max(items.length, 1), 4);
  const w = (W - 2 * M - (n - 1) * GAP) / n;
  let svg = "", rowsH = 0;
  for (let r = 0; r < items.length; r += n) {
    const yy = y + rowsH;
    items.slice(r, r + n).forEach((it, i) => {
      const x = M + i * (w + GAP);
      const c = tone(it.tone ?? (i < 2 ? "good" : "warn"));
      svg += `<rect x="${x}" y="${yy}" width="${w}" height="152" rx="${R}" fill="${C.card}" stroke="${C.line}" stroke-width="2"/>` +
        `<path d="M${x + 14} ${yy + 1.5} H${x + w - 14}" stroke="${c.main}" stroke-width="6" stroke-linecap="round"/>` +
        one(fit(it.label, w - 48, 20, m, true), x + 24, yy + 44, 20, C.ink, { bold: true });
      const vw = m(String(it.value), 44, true);
      svg += one(fit(it.value, w - 48, 44, m, true), x + 24, yy + 100, 44, C.ink, { bold: true });
      if (it.suffix) svg += one(fit(it.suffix, w - 60 - vw, 22, m), x + 34 + vw, yy + 100, 22, C.faint);
      let sx = x + 24;
      if (it.sub) {
        const s = fit(it.sub, w - 48 - (it.tag ? m(it.tag, 16, true) + 34 : 0), 18, m);
        svg += one(s, sx, yy + 134, 18, C.sub);
        sx += m(s, 18, false) + 12;
      }
      if (it.tag) svg += pill(it.tag, sx, yy + 134, it.tone ?? "good", m, 16).svg;
    });
    rowsH += 152 + GAP;
  }
  return { svg, h: rowsH - GAP };
}

function drawHeader(h: DashboardSpec["header"], m: Measure): Drawn {
  const x = M, y = 40, w = W - 2 * M;
  const badgeW = h.badge || h.badge_lines?.length ? 260 : 0;
  const textW = w - 72 - (badgeW ? badgeW + 30 : 0);
  const title = wrap(h.title, textW, 42, m, true, 2);
  const sub = h.subtitle ? wrap(h.subtitle, textW, 20, m, false, 2) : [];
  let yy = y + 40;
  let inner = "";
  if (h.eyebrow) {
    inner += one(fit(h.eyebrow.toUpperCase(), textW, 17, m, true), x + 36, yy + 14, 17, "#8fe3d3", { bold: true });
    yy += 30;
  }
  inner += textLines(title, x + 36, yy + 40, 42, 54, "#ffffff");
  yy += title.length * 54 + 4;
  if (sub.length) {
    inner += textLines(sub, x + 36, yy + 26, 20, 30, "#d4ece9");
    yy += sub.length * 30 + 6;
  }
  let hh = Math.max(yy - y + 30, 150);
  if (badgeW) {
    const bx = x + w - badgeW - 36, lines = h.badge_lines ?? [];
    const bh = 30 + (h.badge ? 44 : 0) + lines.length * 28 + 16;
    const by = y + (hh - bh) / 2;
    inner += `<rect x="${bx}" y="${by}" width="${badgeW}" height="${bh}" rx="14" fill="#ffffff" fill-opacity="0.1" stroke="#ffffff" stroke-opacity="0.3"/>`;
    let ly = by + 22;
    if (h.badge) {
      const pw = Math.min(m(h.badge, 18, true) + 30, badgeW - 30);
      inner += `<rect x="${bx + (badgeW - pw) / 2}" y="${ly}" width="${pw}" height="34" rx="17" fill="#22c58b"/>` +
        one(fit(h.badge, pw - 20, 18, m, true), bx + badgeW / 2, ly + 23, 18, "#ffffff", { bold: true, anchor: "middle" });
      ly += 44;
    }
    lines.forEach((l, i) => inner += one(fit(l, badgeW - 24, 18, m), bx + badgeW / 2, ly + 22 + i * 28, 18, "#d4ece9", { anchor: "middle" }));
  }
  const bg = `<defs><linearGradient id="hg" x1="0" x2="1"><stop offset="0" stop-color="${C.head1}"/><stop offset="1" stop-color="${C.head2}"/></linearGradient></defs>` +
    `<rect x="${x}" y="${y}" width="${w}" height="${hh}" rx="${R}" fill="url(#hg)"/>`;
  return { svg: bg + inner, h: hh };
}

export function dashboardSvg(spec: DashboardSpec, m: Measure): { svg: string; height: number } {
  const head = drawHeader(spec.header, m);
  let body = head.svg;
  let y = 40 + head.h + GAP;
  for (const s of spec.sections) {
    if (s.kind === "kpis") {
      const d = drawKpis(s.items, y, m);
      body += d.svg;
      y += d.h + GAP;
    } else if (s.kind === "panel") {
      const d = drawPanel(s.panel, M, y, W - 2 * M, 0, m);
      body += d.svg;
      y += d.h + GAP;
    } else if (s.kind === "columns") {
      const ps = s.panels.slice(0, 3);
      const n = ps.length || 1;
      const w = (W - 2 * M - (n - 1) * GAP) / n;
      const h = Math.max(...ps.map((p) => panelHeight(p, w, m)));
      ps.forEach((p, i) => body += drawPanel(p, M + i * (w + GAP), y, w, h, m).svg);
      y += h + GAP;
    }
  }
  if (spec.footer?.left || spec.footer?.right) {
    body += `<line x1="${M}" y1="${y + 4}" x2="${W - M}" y2="${y + 4}" stroke="${C.line}" stroke-width="2"/>`;
    if (spec.footer.left) body += one(fit(spec.footer.left, W * 0.6, 18, m), M, y + 36, 18, C.faint);
    if (spec.footer.right) body += one(fit(spec.footer.right, W * 0.35, 18, m), W - M, y + 36, 18, C.faint, { anchor: "end" });
    y += 60;
  }
  const height = Math.ceil(y + 20);
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" font-family="Sarabun">` +
      `<rect width="100%" height="100%" fill="${C.bg}"/>${body}</svg>`,
    height,
  };
}

// ---------------------------------------------------------------- ตรวจข้อมูล

const BLOCK_KINDS = ["donut", "bars", "list", "tiles", "alerts", "table", "steps", "callout", "text"];

export function validateDashboard(spec: any): string | null {
  if (!spec?.header?.title) return "ต้องมี header.title";
  if (!Array.isArray(spec.sections) || !spec.sections.length) return "ต้องมี sections อย่างน้อย 1 ส่วน";
  if (spec.sections.length > 14) return "sections ได้ไม่เกิน 14 ส่วน";
  const checkPanel = (p: any, where: string): string | null => {
    if (!p || !Array.isArray(p.blocks) || !p.blocks.length) return `${where} ต้องมี blocks`;
    for (const b of p.blocks) {
      if (!BLOCK_KINDS.includes(b?.kind)) return `${where} มี block ชนิด "${b?.kind}" ที่ไม่รู้จัก ใช้ได้: ${BLOCK_KINDS.join(", ")}`;
      if (["bars", "list", "tiles", "alerts", "steps"].includes(b.kind) && !(Array.isArray(b.items) && b.items.length)) return `${where} block ${b.kind} ต้องมี items`;
      if (b.kind === "table" && !(Array.isArray(b.columns) && Array.isArray(b.rows))) return `${where} ตารางต้องมี columns และ rows`;
      if (b.kind === "table" && b.rows.length > 30) return `${where} ตารางยาวได้ไม่เกิน 30 แถว`;
      if (b.kind === "donut" && !Number.isFinite(Number(b.percent))) return `${where} donut ต้องมี percent เป็นตัวเลข`;
    }
    return null;
  };
  for (const [i, s] of spec.sections.entries()) {
    if (s?.kind === "kpis") {
      if (!Array.isArray(s.items) || !s.items.length) return `sections[${i}] kpis ต้องมี items`;
    } else if (s?.kind === "panel") {
      const e = checkPanel(s.panel, `sections[${i}]`);
      if (e) return e;
    } else if (s?.kind === "columns") {
      if (!Array.isArray(s.panels) || !s.panels.length) return `sections[${i}] columns ต้องมี panels`;
      for (const p of s.panels) {
        const e = checkPanel(p, `sections[${i}]`);
        if (e) return e;
      }
    } else return `sections[${i}] kind ต้องเป็น kpis, panel หรือ columns`;
  }
  return null;
}

// ตัวอักษรที่ฟอนต์ไม่มี (อีโมจิ ✓ ในชื่อคนหรือข้อความ) วาดออกมาเป็นกล่องเปล่า ตัดทิ้งก่อนจัดหน้า
export function stripMissing<T>(value: T, has: (ch: string) => boolean): T {
  const clean = (s: string) => [...s.replace(/\u0E33/g, "\u0E4D\u0E32")].filter((c) => /\s/.test(c) || has(c)).join("").replace(/\s{2,}/g, " ");
  const walk = (v: any): any =>
    typeof v === "string" ? clean(v) : Array.isArray(v) ? v.map(walk) : v && typeof v === "object"
      ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
  return walk(value);
}

// โมเดลชอบเขียนโครงต่างจากที่บอกนิดหน่อย รับไว้แทนที่จะปฏิเสธ
// columns:[...] แทน panels:[...] · panel ที่ใส่ title/blocks ตรง ๆ ไม่ห่อใน panel · ตัวเลขที่ไม่ได้ส่งเป็นข้อความ
export function normalizeDashboard(spec: any): any {
  if (!spec || typeof spec !== "object") return spec;
  // บล็อกที่ไม่บอก kind เดาจากหน้าตาข้อมูล
  const guessKind = (b: any): any => {
    if (!b || typeof b !== "object" || b.kind) return b;
    const items = Array.isArray(b.items) ? b.items : null;
    const kind = Array.isArray(b.rows) && Array.isArray(b.columns) ? "table"
      : b.percent != null ? "donut"
      : items?.every((i: any) => typeof i === "string") ? "steps"
      : items?.some((i: any) => i?.pct != null) ? "bars"
      : items?.some((i: any) => i?.body != null) ? "alerts"
      : items?.some((i: any) => i?.title != null) ? "tiles"
      : items ? "list"
      : typeof b.text === "string" ? (b.tone ? "callout" : "text") : undefined;
    return kind ? { ...b, kind } : b;
  };
  const fixPanel = (p: any) => p && Array.isArray(p.blocks) ? { ...p, blocks: p.blocks.map(guessKind) } : p;
  const sections = (Array.isArray(spec.sections) ? spec.sections : []).map((s: any) => {
    if (!s || typeof s !== "object") return s;
    if (s.kind === "columns" && !Array.isArray(s.panels) && Array.isArray(s.columns)) return { ...s, panels: s.columns };
    if (s.kind === "panel" && !s.panel && Array.isArray(s.blocks)) {
      const { kind: _k, ...rest } = s;
      return { kind: "panel", panel: rest };
    }
    if (!s.kind && Array.isArray(s.blocks)) return { kind: "panel", panel: s };
    return s;
  }).map((s: any) =>
    s?.kind === "panel" ? { ...s, panel: fixPanel(s.panel) }
    : s?.kind === "columns" && Array.isArray(s.panels) ? { ...s, panels: s.panels.map(fixPanel) } : s
  );
  // ช่องที่เป็นข้อความบนรูปถ้าโมเดลส่งมาเป็นตัวเลข ใส่ลูกน้ำให้และทำเป็นข้อความ ไม่งั้นวัดความกว้างผิดแล้วหน่วยทับตัวเลข
  // percent กับ pct เป็นตัวเลขจริงที่ใช้วาดสัดส่วน ไม่แปลง
  const fixNums = (v: any, key = ""): any => {
    if (typeof v === "number" && !["percent", "pct", "pill_column"].includes(key) && !/^\d+$/.test(key)) {
      return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
    }
    if (Array.isArray(v)) return key === "highlight_rows" ? v : v.map((x) => fixNums(x));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fixNums(x, k)]));
    return v;
  };
  return fixNums({ ...spec, sections });
}
