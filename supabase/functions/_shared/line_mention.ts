// แท็กคนในไลน์กลุ่มจริง ๆ ไม่ใช่แค่พิมพ์ @ชื่อ เป็นตัวหนังสือ
//
// 4 ธ.ค. คลังขอให้แงวจี้งานหัวหน้าแต่ละฝ่ายในกลุ่ม HEAD และแท็กรายคน ตั้มถามว่าให้แงวแท็กคนได้ไหม
// เดิมแงวส่งแค่ข้อความธรรมดา คำว่า @ชื่อ ไม่เด้งแจ้งเตือนใคร
// LINE แท็กได้ผ่านข้อความแบบ textV2 ที่ใส่ {ตัวแปร} แล้วบอกว่าตัวแปรนั้นคือ userId ไหน
// แงวจึงเขียน @ชื่อ ตามรายชื่อพนักงานไปตามปกติ แล้วตรงนี้แปลงเป็นแท็กจริงตอนส่ง
// ใช้ได้เฉพาะในกลุ่ม และเฉพาะคนที่มีบัญชีไลน์จริงในระบบ ชื่อที่ไม่รู้จักปล่อยเป็นตัวหนังสือเหมือนเดิม

export type Person = { line_user_id: string; display_name: string | null };

// ชื่อไลน์หลายคนมีอีโมจิหรือสัญลักษณ์ แงวมักพิมพ์แค่ตัวหนังสือ จึงจับได้ทั้งชื่อเต็มและชื่อที่ตัดสัญลักษณ์ออก
export function coreName(name: string): string {
  return name.replace(/[\uFE00-\uFE0F\u200D]/g, "").replace(/[^\p{L}\p{N}\p{M} ]/gu, "").replace(/\s+/g, " ").trim();
}

export async function loadPeople(sb: any): Promise<Person[]> {
  const { data } = await sb.from("users").select("line_user_id, display_name")
    .eq("is_active", true).like("line_user_id", "U%");
  return (data ?? []).filter((u: any) => u.display_name);
}

const MAX_MENTIONS = 20;

// คืนข้อความแบบ textV2 ถ้ามีคนให้แท็ก ไม่มีก็คืนข้อความธรรมดา
export function lineTextMessage(text: string, to: string, people: Person[]): any {
  const plain = { type: "text", text };
  // แท็กได้แค่ในกลุ่ม (C) กับห้องแชทหลายคน (R) แชทส่วนตัวไม่มีใครให้แท็ก
  if (!/^[CR]/.test(to) || !text.includes("@") || people.length === 0) return plain;

  const aliases: { alias: string; id: string }[] = [];
  for (const p of people) {
    const full = String(p.display_name).trim();
    const core = coreName(full);
    if (full) aliases.push({ alias: full, id: p.line_user_id });
    if (core && core !== full && core.length >= 2) aliases.push({ alias: core, id: p.line_user_id });
  }
  // ชื่อยาวก่อน "Art" จะได้ไม่ไปกินชื่อ "Arthur"
  aliases.sort((a, b) => b.alias.length - a.alias.length);

  // วงเล็บปีกกาในข้อความเดิมจะชนกับตัวแปรของ textV2 เปลี่ยนเป็นตัวเต็มความกว้างซึ่งหน้าตาเหมือนกัน
  const safe = text.replace(/\{/g, "｛").replace(/\}/g, "｝");
  const substitution: Record<string, any> = {};
  let out = "";
  let i = 0;
  let n = 0;
  while (i < safe.length) {
    if (safe[i] === "@" && n < MAX_MENTIONS) {
      const rest = safe.slice(i + 1).replace(/^\s/, "");
      const skip = safe.length - i - 1 - rest.length;
      const hit = aliases.find((a) => rest.toLowerCase().startsWith(a.alias.toLowerCase()));
      if (hit) {
        const key = `m${n++}`;
        substitution[key] = { type: "mention", mentionee: { type: "user", userId: hit.id } };
        out += `{${key}}`;
        i += 1 + skip + hit.alias.length;
        continue;
      }
    }
    out += safe[i++];
  }
  if (n === 0) return plain;
  return { type: "textV2", text: out, substitution };
}
