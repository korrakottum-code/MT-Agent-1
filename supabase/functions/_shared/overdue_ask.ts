// ถามเจ้าของงานที่เลยกำหนดให้กดปุ่มตอบ
//
// 8 ธ.ค. 2569 ตั้ม: "งานที่เลยกำหนดส่งมันไม่มีใครทำอะไรเลย บางคนทำเสร็จแต่ไม่อัพเดต
// แม้กระทั่งส่งมาให้ตั้ม ตั้มก็ไม่ได้เปิดอ่าน" ตอนนั้นงานค้าง 9 ใบ 8 ใบไม่มีใครแตะเลยตั้งแต่ก่อนถึงกำหนด
// ประกาศงานค้าง 09:00 แบบเดิมถูกปิดไปเมื่อ 6 ธ.ค. เพราะเป็นรายการยาวที่ไม่มีใครตอบ
// แบบนี้จึงถามทีละงาน ให้กดปุ่มเดียวจบ ไม่ต้องพิมพ์ และไม่ต้องผ่านตั้ม
//
// ใช้ buttons template ไม่ใช้ quick reply เพราะ quick reply หายทันทีที่มีคนพิมพ์อะไรในกลุ่ม
// ปุ่มส่งเป็น postback ตัวรับแชทตรวจว่าคนกดเป็นเจ้าของงานก่อนลงมือ

export const MAX_ASKS = 2; // ถามครั้งแรก แล้วถามซ้ำอีกครั้งเดียว
export const REASK_AFTER_MS = 47 * 3_600_000; // อีกราว 2 วัน เผื่อเวลารันคลาดกันนิดหน่อย
export const DELAY_DAYS = [1, 3, 7] as const;
const DELAY_LABEL: Record<number, string> = { 1: "พรุ่งนี้", 3: "อีก 3 วัน", 7: "สัปดาห์หน้า" };

export type OverdueAction =
  | { kind: "done"; taskId: string }
  | { kind: "later"; taskId: string }
  | { kind: "delay"; taskId: string; days: number }
  | { kind: "cancel"; taskId: string }
  | { kind: "cancel_ok"; taskId: string }
  | { kind: "keep"; taskId: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// รูปแบบ ot:<การกระทำ>:<รหัสงาน>[:<จำนวนวัน>] สั้นพอใส่ใน postback ที่จำกัด 300 ตัว
export function parseOverduePostback(data: string): OverdueAction | null {
  const [tag, kind, taskId, extra] = String(data ?? "").split(":");
  if (tag !== "ot" || !UUID.test(taskId ?? "")) return null;
  if (kind === "delay") {
    const days = Number(extra);
    return (DELAY_DAYS as readonly number[]).includes(days) ? { kind, taskId, days } : null;
  }
  if (["done", "later", "cancel", "cancel_ok", "keep"].includes(kind)) {
    return { kind, taskId } as OverdueAction;
  }
  return null;
}

function cut(s: string, n: number): string {
  const chars = [...s];
  return chars.length <= n ? s : chars.slice(0, n - 1).join("") + "…";
}

export function thaiDay(iso: string): string {
  return new Date(iso).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short" });
}

export function daysLate(dueIso: string, now: Date): number {
  return Math.max(1, Math.floor((now.getTime() - new Date(dueIso).getTime()) / 86_400_000));
}

// ปุ่มสามอันใต้คำถาม ข้อความของ buttons template ยาวได้ 160 ตัว ชื่องานยาวจึงต้องตัด
export function overdueButtons(t: { id: string; title: string; due_at: string }, creator: string | null, reask: boolean): any {
  const head = reask ? "ถามอีกรอบนะ " : "";
  const by = creator ? ` ${creator}สั่ง` : "";
  const tail = `\n(กำหนด ${thaiDay(t.due_at)}${by})`;
  const text = `${head}"${cut(t.title, 160 - head.length - tail.length - 2)}"${tail}`;
  return {
    type: "template",
    altText: cut(`งานเลยกำหนด: ${t.title}`, 400),
    template: {
      type: "buttons",
      text,
      actions: [
        { type: "postback", label: "✅ เสร็จแล้ว", data: `ot:done:${t.id}`, displayText: "เสร็จแล้ว" },
        { type: "postback", label: "📅 ขอเลื่อน", data: `ot:later:${t.id}`, displayText: "ขอเลื่อน" },
        { type: "postback", label: "❌ ไม่ต้องทำแล้ว", data: `ot:cancel:${t.id}`, displayText: "ไม่ต้องทำแล้ว" },
      ],
    },
  };
}

export function delayButtons(t: { id: string; title: string }): any {
  return {
    type: "template",
    altText: "เลื่อนไปวันไหนดี",
    template: {
      type: "buttons",
      text: cut(`เลื่อน "${t.title}" ไปวันไหนดี`, 160),
      actions: DELAY_DAYS.map((d) => ({
        type: "postback", label: DELAY_LABEL[d], data: `ot:delay:${t.id}:${d}`, displayText: `เลื่อนไป${DELAY_LABEL[d]}`,
      })),
    },
  };
}

// ยกเลิกงานต้องยืนยันหนึ่งครั้ง ตามกฎข้อ 4 ของแงว
export function cancelConfirm(t: { id: string; title: string }): any {
  return {
    type: "template",
    altText: "ยืนยันยกเลิกงาน",
    template: {
      type: "confirm",
      text: cut(`ยกเลิกงาน "${t.title}" เลยไหม`, 240),
      actions: [
        { type: "postback", label: "ยกเลิกเลย", data: `ot:cancel_ok:${t.id}`, displayText: "ยกเลิกเลย" },
        { type: "postback", label: "ไม่ยกเลิก", data: `ot:keep:${t.id}`, displayText: "ไม่ยกเลิก" },
      ],
    },
  };
}

// วันครบกำหนดใหม่ ตั้งเป็น 18:00 เวลาไทยของวันนั้น ไม่ใช้เวลาเดิมของงาน
// งานที่เลื่อนมาส่วนใหญ่ไม่มีเวลาที่แน่นอน และ 18:00 ทำให้ไม่ถูกถามซ้ำในเช้าวันเดียวกัน
export function newDueAt(days: number, now: Date): string {
  const bkk = new Date(now.getTime() + 7 * 3_600_000);
  const y = bkk.getUTCFullYear(), m = bkk.getUTCMonth(), d = bkk.getUTCDate() + days;
  return new Date(Date.UTC(y, m, d, 11, 0, 0)).toISOString();
}

// เที่ยงคืนของวันนี้ตามเวลาไทย งานที่ครบกำหนดก่อนเวลานี้ถือว่าเลยกำหนดมาแล้วอย่างน้อยหนึ่งวัน
export function startOfThaiToday(now: Date): Date {
  const bkk = new Date(now.getTime() + 7 * 3_600_000);
  return new Date(Date.UTC(bkk.getUTCFullYear(), bkk.getUTCMonth(), bkk.getUTCDate()) - 7 * 3_600_000);
}

export function dueForAsk(t: { overdue_ask_count?: number | null; overdue_asked_at?: string | null }, now: Date): boolean {
  const n = t.overdue_ask_count ?? 0;
  if (n >= MAX_ASKS) return false;
  if (!t.overdue_asked_at) return true;
  return now.getTime() - new Date(t.overdue_asked_at).getTime() >= REASK_AFTER_MS;
}

// งานหลายใบของคนเดียวกันรวมเป็นการ์ดเลื่อนข้าง ข้อความเดียว กินโควตาครั้งเดียว
// การ์ดไม่มีหัวข้อและรูป ข้อความในการ์ดยาวได้ 120 ตัว ทุกการ์ดต้องมีปุ่มเท่ากัน สูงสุด 10 การ์ด
export const MAX_CARDS = 10;

export function overdueCarousel(
  tasks: { id: string; title: string; due_at: string; creator?: string | null }[], now: Date,
): any {
  const list = tasks.slice(0, MAX_CARDS);
  return {
    type: "template",
    altText: cut(`งานเลยกำหนด ${list.length} งาน: ${list.map((t) => t.title).join(", ")}`, 400),
    template: {
      type: "carousel",
      columns: list.map((t, i) => {
        const head = `${i + 1}/${list.length} · เลยมา ${daysLate(t.due_at, now)} วัน\n`;
        const tail = `\n(กำหนด ${thaiDay(t.due_at)}${t.creator ? ` ${t.creator}สั่ง` : ""})`;
        return {
          text: `${head}"${cut(t.title, 120 - [...head].length - [...tail].length - 2)}"${tail}`,
          actions: overdueButtons(t, null, false).template.actions,
        };
      }),
    },
  };
}
