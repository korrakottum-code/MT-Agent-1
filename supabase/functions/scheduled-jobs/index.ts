// MT Agent 1 — Scheduled Jobs (MVP 0.2)
// ถูกเรียกโดย pg_cron: daily_summary (18:00), morning_reminder (09:00), weekly_summary (จันทร์ 09:00),
// due_reminders (ทุกนาที), extract_events (ทุก 3 ชม.) และ daily_context (ตี 2)
import { createClient } from "jsr:@supabase/supabase-js@2";
import { createMessage, DEFAULT_MODEL, type ModelSpec, resolveModel } from "../_shared/models.ts";
import { type Campaign, dayStatus, formatDaySummary, thaiTimeHHMM, thaiToday } from "../_shared/checkins.ts";
import {
  clearPushBlocked,
  describePushBlocked,
  getPushBlocked,
  isQuotaError,
  markPushBlocked,
  notifyAdmins,
  watchLineQuota,
} from "../_shared/line_delivery.ts";
import { OPEN_TASK_STATUSES, workReportDate } from "../_shared/work.ts";
import { lineTextMessage, loadPeople } from "../_shared/line_mention.ts";
import { daysLate, dueForAsk, MAX_ASKS, MAX_CARDS, overdueButtons, overdueCarousel, startOfThaiToday } from "../_shared/overdue_ask.ts";

const CRON_SECRET = Deno.env.get("CRON_SECRET") ?? "";
const CHANNEL_ACCESS_TOKEN = Deno.env.get("LINE_CHANNEL_ACCESS_TOKEN") ?? "";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

// งานอ่านแล้วสรุปไม่ต้องตัดสินใจแทนใคร ผิดนิดหน่อยก็แค่สรุปไม่คม จึงใช้รุ่นถูกได้
// ส่วนสรุปรายสัปดาห์ต้องร้อยเรื่องทั้งสัปดาห์ และรันแค่สัปดาห์ละครั้ง ค่าใช้จ่ายไม่มีนัย จึงแยกให้ตั้งรุ่นแพงกว่าได้
// ตั้งด้วย secret เป็นชื่อย่อเดียวกับที่ CHAT_MODEL ใช้ อ่านใหม่ทุกครั้งที่ job วิ่ง ย้ายค่ายได้ไม่ต้อง deploy
// ตั้งผิดหรือ secret ของค่ายนั้นหาย ให้ตกกลับไปที่ Anthropic แล้วเขียน log ไว้ ดีกว่างานเบื้องหลังเงียบหายไปเฉย ๆ
function jobSpec(envName: string, fallbackEnv?: string): ModelSpec {
  const key = (Deno.env.get(envName) ?? (fallbackEnv ? Deno.env.get(fallbackEnv) : "") ?? "").trim().toLowerCase();
  if (key) {
    const { spec, error } = resolveModel(key);
    if (spec) return spec;
    console.error(`${envName}="${key}" ใช้ไม่ได้ (${error}) — ใช้ ${DEFAULT_MODEL} แทน`);
  }
  return { provider: "anthropic", model: DEFAULT_MODEL, keyEnv: "ANTHROPIC_API_KEY" };
}

const specCheap = () => jobSpec("JOBS_MODEL", "CHAT_MODEL");
const specSmart = () => jobSpec("JOBS_MODEL_SMART", "JOBS_MODEL");

// ตัวกรองของ Gemini บล็อกทั้ง prompt ทิ้งได้ถ้าในแชทมีคำที่มันไม่ชอบ และตั้งค่าปิดไม่ได้
// 14 ต.ค. บล็อกตอนสรุปประจำวันกลุ่มที่สาม งานล้มทั้งงาน สองกลุ่มที่คุยกันเยอะที่สุดเลยไม่ได้สรุป
// ตัวหลักตอบไม่ได้ด้วยเหตุใดก็ตาม ให้ลองตัวสำรองหนึ่งครั้ง ใช้ secret ตัวเดียวกับฝั่งตอบแชท และต้องเป็นคนละค่าย
function backupSpec(primary: ModelSpec): ModelSpec | null {
  const key = (Deno.env.get("CHAT_FALLBACK_MODEL") ?? "luna").trim().toLowerCase();
  if (!key || key === "none") return null;
  const { spec } = resolveModel(key);
  if (!spec || spec.model === primary.model) return null;
  return spec;
}

async function askModel(spec: ModelSpec, params: any): Promise<{ response: any; spec: ModelSpec }> {
  try {
    return { response: await createMessage(spec, params), spec };
  } catch (e) {
    const backup = backupSpec(spec);
    if (!backup) throw e;
    console.error(`${spec.model} ตอบไม่ได้ (${(e as any)?.name ?? e}) — ลอง ${backup.model} แทน`);
    return { response: await createMessage(backup, params), spec: backup };
  }
}

// จำกัดให้ job ทำเฉพาะบางกลุ่ม ตั้งด้วย secret JOB_ONLY_GROUPS เป็นชื่อกลุ่มคั่นด้วยจุลภาค
// มีไว้เพื่อทดสอบ job ที่ยิงข้อความเข้ากลุ่มจริง โดยไม่ไปรบกวนห้องที่ไม่ได้ตั้งใจทดสอบ
// ปกติไม่ต้องตั้ง ถ้าไม่ตั้งคือทำครบทุกกลุ่มเหมือนเดิม อย่าลืมลบทิ้งหลังทดสอบเสร็จ
function onlyGroups(): string[] | null {
  const raw = (Deno.env.get("JOB_ONLY_GROUPS") ?? "").trim();
  if (!raw) return null;
  return raw.split(",").map((x) => x.trim()).filter(Boolean);
}

function pickGroups<T extends { group_name?: string | null }>(groups: T[]): T[] {
  const only = onlyGroups();
  if (!only) return groups;
  const picked = groups.filter((g) => only.includes(g.group_name ?? ""));
  console.log(`JOB_ONLY_GROUPS ตั้งไว้ ทำเฉพาะ ${picked.map((g) => g.group_name).join(", ") || "(ไม่ตรงสักกลุ่ม)"}`);
  return picked;
}

type PushResult = { ok: true } | { ok: false; status: number; detail: string; quota: boolean };

// คืนผลจริงเสมอ เดิมพังแล้วแค่พิมพ์ลง log ผู้เรียกทุกคนเลยนับว่าส่งสำเร็จ
// ตัวเตือนจึงถูกเลื่อนไปรอบถัดไปเงียบ ๆ ทั้งที่ไม่มีใครเห็นข้อความเลย
async function pushToGroup(to: string, text: string): Promise<PushResult> {
  const send = (message: any) => fetch("https://api.line.me/v2/bot/message/push", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${CHANNEL_ACCESS_TOKEN}`,
    },
    body: JSON.stringify({ to, messages: [message] }),
  });
  // @ชื่อ ในตัวเตือนกลายเป็นแท็กจริงในกลุ่ม LINE ไม่รับ (คนนั้นไม่อยู่ในกลุ่ม) ก็ส่งเป็นตัวหนังสือแทน
  // ยกเว้นโควตาหมด ส่งซ้ำก็ไม่ผ่าน
  const plain = { type: "text", text: text.slice(0, 4900) };
  const tagged = lineTextMessage(plain.text, to, await loadPeople(supabase));
  let res = await send(tagged);
  if (!res.ok && tagged.type === "textV2" && res.status !== 429) {
    console.error("LINE push with mentions failed, sending plain:", res.status, await res.text());
    res = await send(plain);
  }
  if (res.ok) {
    await clearPushBlocked(supabase);
    return { ok: true };
  }
  const detail = await res.text();
  const quota = isQuotaError(res.status, detail);
  console.error("LINE push failed:", res.status, detail);
  if (quota) await markPushBlocked(supabase, detail);
  // ลง audit ด้วย ไม่งั้นความล้มเหลวอยู่แค่ใน log ที่เก็บไม่กี่วันและไม่มีใครเปิดดู
  await supabase.from("audit_logs").insert({
    action: "scheduled_job", tool_name: "line_push",
    input: { to, preview: text.slice(0, 120) },
    result: { status: res.status, detail: detail.slice(0, 300), quota },
    status: "ERROR",
  });
  return { ok: false, status: res.status, detail, quota };
}

function thaiDate(d: Date): string {
  return d.toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" });
}

// เก็บยอด token ของงานเบื้องหลังด้วย จะได้เทียบได้ว่างานไหนกินเงินมากกว่ากัน
async function logTokenUsage(purpose: string, model: string, chatId: string | null, response: any) {
  const u = response?.usage ?? {};
  try {
    const { error } = await supabase.from("token_usage").insert({
      purpose,
      model,
      chat_id: chatId,
      input_tokens: u.input_tokens ?? 0,
      output_tokens: u.output_tokens ?? 0,
      cache_read_tokens: u.cache_read_input_tokens ?? 0,
      cache_write_tokens: u.cache_creation_input_tokens ?? 0,
      iterations: 1,
    });
    if (error) console.error("token usage log failed:", error.message);
  } catch (e) {
    console.error("token usage log failed:", e);
  }
}

// ---------------------------------------------------------------- daily summary (18:00)

async function dailySummary() {
  const { data: allActive } = await supabase.from("groups").select("*").eq("is_active", true);
  const groups = pickGroups(allActive ?? []);
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { data: users } = await supabase.from("users").select("id, line_user_id, display_name");
  const nameOf = new Map((users ?? []).map((u: any) => [u.line_user_id, u.display_name]));
  nameOf.set("bot", "MT Agent");
  const ownerOf = new Map((users ?? []).map((u: any) => [u.id, u.display_name]));

  // ทำทีละกลุ่ม กลุ่มไหนพังก็แค่กลุ่มนั้น เดิมโยนข้อผิดพลาดออกไปทั้งงาน กลุ่มที่เหลือเลยเงียบหมด
  const one = async (g: any) => {
    const { data: msgs } = await supabase.from("messages")
      .select("line_user_id, message_text, created_at")
      .eq("line_group_id", g.line_group_id)
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .limit(300);
    if (!msgs || msgs.length === 0) return; // กลุ่มเงียบทั้งวัน ไม่ต้องสรุป

    const { data: newTasks } = await supabase.from("tasks")
      .select("title, status, due_at").eq("group_id", g.id).gte("created_at", since);
    const { data: doneTasks } = await supabase.from("tasks")
      .select("title").eq("group_id", g.id).eq("status", "DONE").gte("completed_at", since);

    const transcript = msgs
      .map((m: any) => `${nameOf.get(m.line_user_id) ?? "?"}: ${m.message_text}`)
      .join("\n");

    const { response, spec } = await askModel(specCheap(), {
      max_tokens: 1024,
      system:
        `คุณคือ MT Agent สรุปประจำวันของ LINE Group ให้ทีม อ่านบทสนทนาแล้วสรุปเป็นภาษาไทย ` +
        `ห้ามใช้ markdown ใช้เลขข้อและขึ้นบรรทัดใหม่ เน้น: เรื่องสำคัญที่คุยกัน / การตัดสินใจ / งานที่เกิดขึ้น-เสร็จ / สิ่งที่ค้างต้องตามต่อ ` +
        `สั้น กระชับ ไม่เกิน 12 บรรทัด ข้ามเรื่องหยอกล้อไม่สำคัญ ข้อความจาก "MT Agent" คือคำตอบของบอทเอง ใช้เป็นข้อมูลประกอบผลลัพธ์ที่เกิดขึ้นจริง`,
      messages: [{
        role: "user",
        content:
          `บทสนทนาวันนี้:\n${transcript}\n\n` +
          `งานที่สร้างวันนี้: ${JSON.stringify(newTasks ?? [])}\n` +
          `งานที่เสร็จวันนี้: ${JSON.stringify(doneTasks ?? [])}`,
      }],
    });
    await logTokenUsage("daily_summary", spec.model, g.line_group_id, response);
    const summary = response.content
      .filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
    if (!summary) return;

    // สิ่งที่ extract_events จับได้วันนี้และยังไม่มีใครยืนยัน — ต่อท้ายแบบตรงไปตรงมา ไม่ให้โมเดลแต่งเพิ่ม
    const { data: newEvents } = await supabase.from("events")
      .select("type, title, due_at, owner_user_id")
      .eq("chat_id", g.line_group_id).eq("status", "NEW")
      .gte("created_at", since)
      .order("created_at", { ascending: true }).limit(10);
    let eventsBlock = "";
    if ((newEvents ?? []).length > 0) {
      const label: Record<string, string> = { TASK: "งาน", DECISION: "ข้อตกลง", DEADLINE: "กำหนดส่ง" };
      eventsBlock = "\n\n📌 แงวจับไว้ให้ (ยังไม่ได้สร้างเป็นงาน)\n" +
        (newEvents ?? []).map((e: any, i: number) => {
          const who = e.owner_user_id ? ownerOf.get(e.owner_user_id) : null;
          const due = e.due_at ? ` ครบ ${thaiDate(new Date(e.due_at))}` : "";
          return `${i + 1}. [${label[e.type] ?? e.type}] ${e.title}${who ? ` — ${who}` : ""}${due}`;
        }).join("\n") +
        '\n\nพิมพ์ "แงว ขอดูรายการที่จับไว้" เพื่อยืนยันหรือปัดทิ้ง';
    }

    const sent = await pushToGroup(g.line_group_id, `🌆 สรุปประจำวัน — ${g.group_name ?? "กลุ่ม"}\n\n${summary}${eventsBlock}`);
    if (!sent.ok) throw new Error(`ส่งเข้าไลน์ไม่ได้ (${sent.status}) ${sent.detail.slice(0, 120)}`);
    await supabase.from("audit_logs").insert({
      action: "scheduled_job", tool_name: "daily_summary",
      input: { group: g.line_group_id },
      result: { messages: msgs.length, pending_events: (newEvents ?? []).length }, status: "OK",
    });
  };

  const failed: string[] = [];
  for (const g of groups ?? []) {
    try {
      await one(g);
    } catch (e) {
      console.error(`daily_summary ${g.group_name} failed:`, e);
      failed.push(`${g.group_name ?? g.line_group_id}: ${String((e as any)?.message ?? e).slice(0, 160)}`);
      await supabase.from("audit_logs").insert({
        action: "scheduled_job", tool_name: "daily_summary",
        input: { group: g.line_group_id }, result: { error: String((e as any)?.message ?? e).slice(0, 500) }, status: "ERROR",
      });
    }
  }
  if (failed.length) {
    await notifyAdmins(supabase, pushToGroup, "daily_summary",
      `สรุปประจำวันส่งไม่ครบ ${failed.length} กลุ่ม\n${failed.join("\n")}`, 6 * 3600_000);
  }
}

// ---------------------------------------------------------------- morning reminder (09:00)

async function morningReminder() {
  const now = new Date();
  const in24h = new Date(now.getTime() + 24 * 3600_000);
  const { data: allActive } = await supabase.from("groups").select("*").eq("is_active", true);
  const groups = pickGroups(allActive ?? []);

  for (const g of groups ?? []) {
    const { data: tasks } = await supabase.from("tasks")
      .select("title, due_at, status, owner:users!tasks_owner_user_id_fkey(display_name)")
      .eq("group_id", g.id)
      .in("status", OPEN_TASK_STATUSES)
      .not("due_at", "is", null)
      .lte("due_at", in24h.toISOString())
      .order("due_at", { ascending: true });
    if (!tasks || tasks.length === 0) continue;

    const overdue = tasks.filter((t: any) => new Date(t.due_at) < now);
    const dueSoon = tasks.filter((t: any) => new Date(t.due_at) >= now);

    // 5 ธ.ค. ตั้มสั่งให้แท็กถามเจ้าของงานที่เลยกำหนดในกลุ่มที่มอบหมาย @ชื่อ จะกลายเป็นแท็กจริงตอนส่ง (pushToGroup)
    const who = (t: any) => t.owner?.display_name ? `@${t.owner.display_name}` : "ไม่มีเจ้าของ";
    let text = "🌅 เช้านี้มีงานต้องติดตาม\n";
    if (overdue.length > 0) {
      text += "\n🔴 เลยกำหนดแล้ว:\n" + overdue
        .map((t: any, i: number) => `${i + 1}. ${t.title} — ${who(t)} (ครบกำหนด ${thaiDate(new Date(t.due_at))})`)
        .join("\n") + "\n";
    }
    if (dueSoon.length > 0) {
      text += "\n🟡 ครบกำหนดภายใน 24 ชม.:\n" + dueSoon
        .map((t: any, i: number) => `${i + 1}. ${t.title} — ${who(t)} (ส่ง ${thaiDate(new Date(t.due_at))})`)
        .join("\n");
    }

    await pushToGroup(g.line_group_id, text.trim());
    await supabase.from("audit_logs").insert({
      action: "scheduled_job", tool_name: "morning_reminder",
      input: { group: g.line_group_id },
      result: { overdue: overdue.length, due_soon: dueSoon.length }, status: "OK",
    });
  }

  await personalOverdueNudge(now, in24h);
}

// งานที่ยังไม่ติ๊กในรายงานล่าสุด เตือนเฉพาะวันทำงาน และดูแค่รายงานของวันทำงานก่อนหน้า
// จันทร์จึงย้อนไปศุกร์ รายงานเก่ากว่านั้นอาจเสร็จไปแล้วโดยไม่มีใครรายงาน
// พักการอ่าน To do list ไว้ 10 พ.ย. 2569 เจ้าของอยากให้เก็บแค่งานที่สั่งในไลน์ เปิดคืนได้ที่ค่านี้
const WORK_REPORTS_ON = false;
const AUTO_SUMMARIES_ON = false;
// 6 ธ.ค. ตั้ม: ประกาศงานค้างตอน 09:00 "ไม่ต้องทำถ้าไม่ได้สั่ง ถ้าสั่งค่อยทำ"
// ปิดทั้งประกาศในกลุ่มและการทักเจ้าของงานส่วนตัว ใครอยากให้ตามงานให้สั่งแงวตั้งตัวเตือนเอง (create_reminder)
const AUTO_MORNING_ON = false;

async function pendingFromLatestReport(now: Date): Promise<Map<string, string[]>> {
  if (!WORK_REPORTS_ON) return new Map();
  const out = new Map<string, string[]>();
  const weekday = new Date(now.getTime() + 7 * 3600_000).getUTCDay();
  if (weekday === 0 || weekday === 6) return out;
  const back = weekday === 1 ? 3 : 1;
  const from = new Date(now.getTime() + 7 * 3600_000 - back * 24 * 3600_000).toISOString().slice(0, 10);
  const { data } = await supabase.from("work_reports")
    .select("line_user_id, items, work_date")
    .gte("work_date", from).order("work_date", { ascending: false });
  const seen = new Set<string>();
  for (const r of data ?? []) {
    if (seen.has(r.line_user_id)) continue;
    seen.add(r.line_user_id);
    const left = (r.items as any[]).filter((i) => i.state === "TODO").map((i) => String(i.text)).slice(0, 8);
    if (left.length) out.set(r.line_user_id, left);
  }
  return out;
}

// เตือนเจ้าของงานเป็นการส่วนตัว นอกเหนือจากที่ประกาศในกลุ่ม
// เดิมเตือนเฉพาะงานที่ผูกกับกลุ่ม งานที่สั่งในแชทส่วนตัวจึงไม่เคยถูกเตือนเลยสักครั้ง
// และการประกาศในกลุ่มอย่างเดียวทำให้ทุกคนเห็นแต่ไม่มีใครรู้สึกว่าเป็นของตัวเอง
async function personalOverdueNudge(now: Date, in24h: Date) {
  const { data: tasks } = await supabase.from("tasks")
    .select("title, due_at, status, owner_user_id, group_id")
    .in("status", OPEN_TASK_STATUSES)
    .not("due_at", "is", null)
    .not("owner_user_id", "is", null)
    .lte("due_at", in24h.toISOString())
    .order("due_at", { ascending: true });
  const carry = await pendingFromLatestReport(now);
  if ((!tasks || tasks.length === 0) && carry.size === 0) return;

  const { data: users } = await supabase.from("users")
    .select("id, line_user_id, display_name").eq("is_active", true);
  const byId = new Map((users ?? []).map((u: any) => [u.id, u]));
  const { data: groups } = await supabase.from("groups").select("id, group_name");
  const gname = new Map((groups ?? []).map((g: any) => [g.id, g.group_name]));

  const mine = new Map<string, any[]>();
  for (const t of tasks ?? []) {
    const u = byId.get(t.owner_user_id);
    // บัญชีที่ลงทะเบียนล่วงหน้าแต่ยังไม่ผูก LINE จริง ส่งหาไม่ได้
    if (!u || String(u.line_user_id).startsWith("pending:")) continue;
    if (!mine.has(u.line_user_id)) mine.set(u.line_user_id, []);
    mine.get(u.line_user_id)!.push(t);
  }
  for (const lineUserId of carry.keys()) if (!mine.has(lineUserId)) mine.set(lineUserId, []);

  for (const [lineUserId, rows] of mine) {
    const overdue = rows.filter((t: any) => new Date(t.due_at) < now);
    const soon = rows.filter((t: any) => new Date(t.due_at) >= now);
    const where = (t: any) => (t.group_id ? ` [${gname.get(t.group_id) ?? "กลุ่ม"}]` : "");
    let text = "🌅 งานของคุณที่ต้องดูวันนี้\n";
    if (overdue.length) {
      text += "\n🔴 เลยกำหนดแล้ว:\n" + overdue
        .map((t: any, i: number) => `${i + 1}. ${t.title}${where(t)} (ครบกำหนด ${thaiDate(new Date(t.due_at))})`)
        .join("\n") + "\n";
    }
    if (soon.length) {
      text += "\n🟡 ครบกำหนดภายใน 24 ชม.:\n" + soon
        .map((t: any, i: number) => `${i + 1}. ${t.title}${where(t)} (ส่ง ${thaiDate(new Date(t.due_at))})`)
        .join("\n") + "\n";
    }
    const left = carry.get(lineUserId) ?? [];
    if (left.length) {
      text += "\n📝 ค้างจาก To do list ล่าสุด:\n" + left.map((x, i) => `${i + 1}. ${x}`).join("\n") + "\n";
    }
    text += "\nปิดงานได้โดยพิมพ์บอกแงวว่างานไหนเสร็จแล้ว";
    await pushToGroup(lineUserId, text.trim());
  }

  await supabase.from("audit_logs").insert({
    action: "scheduled_job", tool_name: "overdue_nudge",
    input: {}, result: { people: mine.size, tasks: (tasks ?? []).length, carried: carry.size }, status: "OK",
  });
}

// ---------------------------------------------------------------- weekly summary (จันทร์ 09:00)

async function weeklySummary() {
  const since = new Date(Date.now() - 7 * 24 * 3600_000).toISOString();
  const { data: allActive } = await supabase.from("groups").select("*").eq("is_active", true);
  const groups = pickGroups(allActive ?? []);
  const { data: users } = await supabase.from("users").select("id, line_user_id, display_name");
  const nameOf = new Map((users ?? []).map((u: any) => [u.line_user_id, u.display_name]));
  nameOf.set("bot", "แงว");
  const ownerOf = new Map((users ?? []).map((u: any) => [u.id, u.display_name]));

  // ทำทีละกลุ่ม กลุ่มไหนพังก็แค่กลุ่มนั้น เดิมโยนข้อผิดพลาดออกไปทั้งงาน กลุ่มที่เหลือเลยเงียบหมด
  const one = async (g: any) => {
    const { data: msgs } = await supabase.from("messages")
      .select("line_user_id, message_text")
      .eq("line_group_id", g.line_group_id)
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .limit(600);
    if (!msgs || msgs.length < 5) return; // กลุ่มเงียบทั้งสัปดาห์ ข้าม

    const { data: tasks } = await supabase.from("tasks")
      .select("title, status, due_at, owner_user_id, completed_at")
      .eq("group_id", g.id).gte("created_at", since);
    const { data: done } = await supabase.from("tasks")
      .select("title, owner_user_id").eq("group_id", g.id)
      .eq("status", "DONE").gte("completed_at", since);
    const { data: overdue } = await supabase.from("tasks")
      .select("title, due_at, owner_user_id").eq("group_id", g.id)
      .in("status", OPEN_TASK_STATUSES).not("due_at", "is", null)
      .lt("due_at", new Date().toISOString());

    const withOwner = (rows: any[] | null) =>
      (rows ?? []).map((t: any) => ({ ...t, owner: ownerOf.get(t.owner_user_id) ?? "ไม่มีเจ้าของ" }));

    const transcript = msgs
      .map((m: any) => `${nameOf.get(m.line_user_id) ?? "?"}: ${m.message_text}`)
      .join("\n").slice(0, 60000);

    const { response, spec } = await askModel(specSmart(), {
      max_tokens: 1500,
      system:
        `คุณคือแงว สรุปภาพรวมประจำสัปดาห์ของทีมจากบทสนทนาและข้อมูลงาน ตอบภาษาไทย ` +
        `ห้ามใช้ markdown ใช้หัวข้อสั้นกับเลขข้อ ไม่เกิน 18 บรรทัด เนื้อหาต้องมี: ` +
        `เรื่องหลักที่ทีมโฟกัสสัปดาห์นี้ / การตัดสินใจสำคัญ / งานที่เสร็จ / งานที่ค้างและเลยกำหนด / สิ่งที่ควรตามต่อสัปดาห์หน้า ` +
        `เน้นสิ่งที่มีผลต่อการทำงานจริง ข้ามเรื่องเล่นและทักทาย`,
      messages: [{
        role: "user",
        content:
          `บทสนทนา 7 วันล่าสุด:\n${transcript}\n\n` +
          `งานที่สร้างสัปดาห์นี้: ${JSON.stringify(withOwner(tasks))}\n` +
          `งานที่เสร็จสัปดาห์นี้: ${JSON.stringify(withOwner(done))}\n` +
          `งานที่เลยกำหนดและยังค้าง: ${JSON.stringify(withOwner(overdue))}`,
      }],
    });
    await logTokenUsage("weekly_summary", spec.model, g.line_group_id, response);
    const summary = response.content
      .filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
    if (!summary) return;

    const sent = await pushToGroup(g.line_group_id, `📊 สรุปประจำสัปดาห์ — ${g.group_name ?? "กลุ่ม"}\n\n${summary}`);
    if (!sent.ok) throw new Error(`ส่งเข้าไลน์ไม่ได้ (${sent.status}) ${sent.detail.slice(0, 120)}`);
    await supabase.from("audit_logs").insert({
      action: "scheduled_job", tool_name: "weekly_summary",
      input: { group: g.line_group_id },
      result: { messages: msgs.length, done: (done ?? []).length, overdue: (overdue ?? []).length },
      status: "OK",
    });
  };

  const failed: string[] = [];
  for (const g of groups ?? []) {
    try {
      await one(g);
    } catch (e) {
      console.error(`weekly_summary ${g.group_name} failed:`, e);
      failed.push(`${g.group_name ?? g.line_group_id}: ${String((e as any)?.message ?? e).slice(0, 160)}`);
      await supabase.from("audit_logs").insert({
        action: "scheduled_job", tool_name: "weekly_summary",
        input: { group: g.line_group_id }, result: { error: String((e as any)?.message ?? e).slice(0, 500) }, status: "ERROR",
      });
    }
  }
  if (failed.length) {
    await notifyAdmins(supabase, pushToGroup, "weekly_summary",
      `สรุปประจำสัปดาห์ส่งไม่ครบ ${failed.length} กลุ่ม\n${failed.join("\n")}`, 6 * 3600_000);
  }
}

// ---------------------------------------------------------------- event extraction (ทุก 3 ชม.)
// อ่านบทสนทนาปกติที่ไม่มีใครสั่งบอท แล้วจับ งาน/ข้อตกลง/กำหนดส่ง เก็บเป็นข้อเสนอสถานะ NEW
// ห้ามสร้างเป็นงานจริงเอง ต้องมีคนยืนยันด้วย confirm_event เสมอ

const EVENT_CURSOR_KEY = "event_extraction_cursor";
// TASK = มีคนสั่งและมีคนรับปาก เท่านั้น อย่างอื่นที่น่าจำเป็น NOTE ซึ่งไม่ใช่คิวงาน
// เส้นแบ่งนี้มาจากเจ้าของงานเอง (9 ก.ย. 2569): "สั่งแล้วมีคนรับ" = งาน · "ถามแล้วตอบ" = แค่รู้ไว้
const EVENT_TYPES = ["TASK", "NOTE", "DECISION", "DEADLINE"];

const EXTRACT_TOOL = {
  name: "record_events",
  description: "บันทึกสิ่งที่จับได้จากบทสนทนา ถ้าอ่านแล้วไม่มีอะไรเข้าเกณฑ์เลย ให้ส่ง events เป็นลิสต์ว่าง",
  input_schema: {
    type: "object",
    properties: {
      events: {
        type: "array",
        items: {
          type: "object",
          properties: {
            type: {
              type: "string",
              enum: ["TASK", "NOTE"],
              description:
                "TASK = มีคนสั่งงานให้คนใดคนหนึ่งชัดเจน และคนนั้นรับปากแล้ว · " +
                "NOTE = อย่างอื่นทั้งหมดที่ควรจำไว้ ทั้งข้อตกลง ข้อมูล การยืนยัน และแผนที่ยังไม่มีคนรับ",
            },
            title: { type: "string", description: "สรุปสั้นไม่เกิน 80 ตัวอักษร อ่านแล้วเข้าใจโดยไม่ต้องย้อนดูแชท" },
            detail: { type: "string", description: "รายละเอียดเพิ่มเติมถ้ามี" },
            owner_name: { type: "string", description: "ชื่อเล่นคนที่ต้องรับผิดชอบ ถ้าไม่ชัดให้เว้นว่าง" },
            said_by_name: { type: "string", description: "ชื่อเล่นคนที่พูดเรื่องนี้" },
            due_at: { type: "string", description: "ISO 8601 +07:00 เฉพาะเมื่อมีกำหนดชัดเจน" },
            due_time_known: {
              type: "boolean",
              description: "true เมื่อมีคนบอกเวลาด้วย เช่น 15:00 บ่ายสาม เช้า เที่ยง เย็น สิ้นวัน · false เมื่อบอกแค่วัน",
            },
            confidence: { type: "number", description: "0–1 ความมั่นใจว่าเป็นเรื่องจริงจัง ไม่ใช่คุยเล่นหรือเดาเอง" },
            source_excerpt: { type: "string", description: "ข้อความต้นทางสั้น ๆ ที่ทำให้สรุปแบบนี้" },
          },
          required: ["type", "title", "confidence"],
        },
      },
    },
    required: ["events"],
  },
};

// ---------------------------------------------------------------------------
// อ่านบทสนทนาของเมื่อวานทั้งวัน แล้วเขียนบริบทไว้ให้ตัวเองอ่านพรุ่งนี้
//
// ประวัติแชทดิบบอกได้แค่ว่าใครพิมพ์อะไร ไม่ได้บอกว่าตกลงกันว่าอะไร ใครรับงานไหนไป
// เรื่องไหนยังค้างคำตอบ และเคยพลาดอะไรที่ห้ามพลาดซ้ำ พอเช้าวันใหม่บริบทพวกนี้หายหมด
// คนในกลุ่มจึงต้องเล่าซ้ำทุกเช้า สรุปคืนละครั้งแล้วใช้ทั้งวันถูกกว่าไล่อ่านย้อนหลังทุกข้อความ
// ---------------------------------------------------------------------------
const CONTEXT_MAX_CHARS = 900;

async function dailyContext() {
  const now = new Date();
  // วันที่ของเมื่อวานตามเวลาไทย งานนี้ตั้งให้วิ่งตอนตีสอง จึงสรุปของวันก่อนหน้าเสมอ
  const bkkNow = new Date(now.getTime() + 7 * 3600_000);
  const dayEnd = new Date(Date.UTC(bkkNow.getUTCFullYear(), bkkNow.getUTCMonth(), bkkNow.getUTCDate()) - 7 * 3600_000);
  const dayStart = new Date(dayEnd.getTime() - 24 * 3600_000);
  const forDate = new Date(dayStart.getTime() + 7 * 3600_000).toISOString().slice(0, 10);

  const { data: users } = await supabase.from("users")
    .select("line_user_id, display_name").eq("is_active", true);
  const nameOf = new Map((users ?? []).map((u: any) => [u.line_user_id, u.display_name]));
  nameOf.set("bot", "แงว");

  const { data: allActive } = await supabase.from("groups").select("*").eq("is_active", true);
  const groups = pickGroups(allActive ?? []);
  const groupNameOf = new Map((groups ?? []).map((g: any) => [g.line_group_id, g.group_name]));

  // แชทส่วนตัวก็ต้องมีบริบทเหมือนกัน จึงไล่จากแชทที่มีคนพิมพ์จริงเมื่อวาน ไม่ใช่จากรายชื่อกลุ่ม
  const { data: active } = await supabase.from("messages")
    .select("line_group_id")
    .gte("created_at", dayStart.toISOString())
    .lt("created_at", dayEnd.toISOString())
    .neq("line_user_id", "bot");
  const chatIds = [...new Set((active ?? []).map((r: any) => r.line_group_id).filter(Boolean))];

  let written = 0;
  for (const chatId of chatIds) {
    try {
      // ถ้าตั้ง JOB_ONLY_GROUPS ไว้ ให้ทำเฉพาะกลุ่มที่ระบุ แชทส่วนตัวข้ามไปตอนทดสอบ
      if (onlyGroups() && !groupNameOf.has(chatId)) continue;

      const { data: msgs } = await supabase.from("messages")
        .select("line_user_id, message_text, created_at")
        .eq("line_group_id", chatId)
        .gte("created_at", dayStart.toISOString())
        .lt("created_at", dayEnd.toISOString())
        .order("created_at", { ascending: true }).limit(500);
      const human = (msgs ?? []).filter((m: any) => m.line_user_id !== "bot");
      if (human.length < 5) continue; // คุยกันไม่กี่คำ ไม่มีบริบทให้เก็บ

      const transcript = (msgs ?? [])
        .map((m: any) => `${nameOf.get(m.line_user_id) ?? "?"}: ${String(m.message_text ?? "").slice(0, 300)}`)
        .join("\n").slice(0, 24000);

      const { response: res, spec } = await askModel(specCheap(), {
        max_tokens: 700,
        system: "คุณกำลังเขียนโน้ตไว้ให้ตัวเองอ่านพรุ่งนี้ ไม่ได้เขียนรายงานให้คนอ่าน\n" +
          "สรุปจากบทสนทนาเมื่อวานให้สั้นที่สุดเท่าที่ยังใช้งานได้ ภาษาไทย ไม่เกิน " + CONTEXT_MAX_CHARS + " ตัวอักษร\n" +
          "เขียนเป็นบรรทัดสั้น ๆ ขึ้นต้นด้วยขีด เอาเฉพาะสี่อย่างนี้\n" +
          "1. ตกลงกันว่าอะไร ใครสั่ง ใครรับ\n" +
          "2. ใครกำลังทำอะไรค้างอยู่\n" +
          "3. คำถามที่ถามไว้แล้วยังไม่มีใครตอบ\n" +
          "4. เรื่องที่พลาดหรือเข้าใจผิดกัน ซึ่งพรุ่งนี้ไม่ควรพลาดซ้ำ\n" +
          "ห้ามเดาสิ่งที่ไม่ได้พูดกันจริง ถ้าหมวดไหนไม่มีก็ข้ามไป ห้ามเขียนคำนำหรือคำลงท้าย",
        messages: [{ role: "user", content: `บทสนทนาเมื่อวานของแชทนี้:\n\n${transcript}` }],
      });
      await logTokenUsage("daily_context", spec.model, chatId, res);
      const summary = (res.content ?? [])
        .filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n").trim()
        .slice(0, CONTEXT_MAX_CHARS);
      if (!summary) continue;

      await supabase.from("chat_context").upsert({
        chat_id: chatId,
        for_date: forDate,
        summary,
        message_count: human.length,
      }, { onConflict: "chat_id,for_date" });
      written++;
    } catch (e) {
      console.error(`เขียนบริบทของ ${chatId} ไม่สำเร็จ`, e);
    }
  }
  console.log(`daily_context: เขียนบริบทของวันที่ ${forDate} ไป ${written} แชท`);
}

async function extractEvents() {
  const runStart = new Date();
  const { data: cursorRow } = await supabase.from("org_settings")
    .select("value").eq("key", EVENT_CURSOR_KEY).maybeSingle();
  const since = cursorRow?.value ?? new Date(runStart.getTime() - 24 * 3600_000).toISOString();

  const { data: allActive } = await supabase.from("groups").select("*").eq("is_active", true);
  const groups = pickGroups(allActive ?? []);
  const { data: users } = await supabase.from("users")
    .select("id, line_user_id, display_name").eq("is_active", true);
  const nameOf = new Map((users ?? []).map((u: any) => [u.line_user_id, u.display_name]));
  nameOf.set("bot", "แงว");

  // จับคู่ชื่อเล่นที่โมเดลตอบกลับมากับพนักงานจริง ถ้าไม่ชัดให้เป็น null ดีกว่าเดาผิดคน
  const findUser = (name?: string): string | null => {
    const n = String(name ?? "").trim().toLowerCase();
    if (!n) return null;
    const hits = (users ?? []).filter((u: any) => {
      const d = String(u.display_name ?? "").trim().toLowerCase();
      return d.length > 0 && (d.includes(n) || n.includes(d));
    });
    return hits.length === 1 ? hits[0].id : null;
  };

  let totalSaved = 0;
  for (const g of groups ?? []) {
    try {
      const { data: msgs } = await supabase.from("messages")
        .select("line_user_id, message_text, created_at")
        .eq("line_group_id", g.line_group_id)
        .gte("created_at", since).lt("created_at", runStart.toISOString())
        .order("created_at", { ascending: true }).limit(400);
      const human = (msgs ?? []).filter((m: any) => m.line_user_id !== "bot");
      if (human.length < 3) {
        // คุยกันไม่กี่คำ ยังไม่พอให้สรุปอะไร แต่เรื่องที่จับไว้ตอนกลางคืนยังต้องถามตอนเช้า
        await askMissingTaskInfo(g, runStart).catch((e) => console.error("ask failed", e));
        continue;
      }

      const { data: known } = await supabase.from("events")
        .select("type, title").eq("chat_id", g.line_group_id)
        .order("created_at", { ascending: false }).limit(60);

      // งานที่ถูกสร้างผ่านบอทไปแล้ว ไม่ต้องจับซ้ำให้คนต้องมานั่งปัดทิ้งเอง
      const { data: existingTasks } = await supabase.from("tasks")
        .select("title, status").eq("group_id", g.id)
        .order("created_at", { ascending: false }).limit(40);

      const transcript = (msgs ?? [])
        .map((m: any) => `[${thaiDate(new Date(m.created_at))}] ${nameOf.get(m.line_user_id) ?? "?"}: ${m.message_text}`)
        .join("\n").slice(0, 60000);
      const nowIso = new Date(runStart.getTime() + 7 * 3600_000).toISOString().replace("Z", "+07:00");

      const { response, spec } = await askModel(specCheap(), {
        max_tokens: 2000,
        system:
          `คุณคือแงว อ่านบทสนทนาในกลุ่มงานแล้วบันทึกสิ่งที่ควรจำไว้ แบ่งเป็นสองแบบเท่านั้น\n\n` +
          `TASK — งานที่ "มีคนสั่ง และมีคนรับ" ครบทั้งสองฝั่งในบทสนทนา\n` +
          `- ต้องเห็นชัดว่าใครสั่ง สั่งให้ใคร ให้ทำอะไร และคนนั้นตอบรับแล้ว (เช่น "ครับ" "โอเค" "ได้ค่ะ" "รับทราบ" "เดี๋ยวจัดการ")\n` +
          `- ตัวอย่างที่เป็น TASK: "ทอง พรุ่งนี้ขึ้นแอดภาพ A นะ" แล้วทองตอบ "โอเคครับ"\n` +
          `- ถ้าสั่งแล้วยังไม่มีใครตอบรับ ให้เป็น NOTE ไม่ใช่ TASK\n` +
          `- ถ้าไม่รู้ว่าใครต้องทำ ให้เป็น NOTE ไม่ใช่ TASK\n\n` +
          `NOTE — ทุกอย่างที่เหลือที่ควรจำไว้ใช้ตอบคำถามภายหลัง แต่ไม่ใช่คิวงานของใคร\n` +
          `- คำถามที่ได้คำตอบแล้ว เช่น "พรุ่งนี้เราขึ้นแอดใช่มั้ย" แล้วทองตอบ "ใช่" — อันนี้คือรู้ไว้เฉย ๆ ห้ามทำเป็น TASK\n` +
          `- ข้อตกลง มติ ตัวเลข กำหนดการ สถานะงาน การแจ้งให้ทราบ การลา\n` +
          `- แผนหรือไอเดียที่ยังไม่มีใครรับปาก\n` +
          `- การปรึกษากัน ถกกัน เสนอความเห็น หรือชั่งใจว่าจะเอาทางไหนดี — ต่อให้คุยกันยาวและจบด้วยความเห็นตรงกัน ก็ยังเป็น NOTE\n` +
          `  ตราบใดที่ไม่มีประโยคที่สั่งให้ใครไปทำ และไม่มีคนนั้นรับปาก มันไม่ใช่งาน\n` +
          `- หัวหน้าพูดว่า "ที่มองเห็นหลัก ๆ คือ..." หรือ "น่าจะทำแบบนี้" คือการวางแนวคิด ไม่ใช่การมอบหมาย\n\n` +
          `เกณฑ์ที่ใช้กับทั้งสองแบบ:\n` +
          `- จับเฉพาะที่ชัดเจนพอจะเอาไปใช้ต่อได้ ห้ามเดาหรือแต่งเติมสิ่งที่ไม่มีใครพูด\n` +
          `- ตัวเลขและวันที่ ต้องมีคนพิมพ์ไว้จริงเท่านั้น ห้ามคำนวณเองหรืออนุมานเอง\n` +
          `- ข้ามการทักทาย คุยเล่น แซว บ่น และคำถามที่ยังไม่มีใครตอบ\n` +
          `- ข้อความของ "แงว" คือคำตอบของบอทเอง ใช้เป็นบริบทได้ แต่ห้ามเอามาเป็นเรื่องที่จับ\n` +
          `- เรื่องที่อยู่ในรายการ "จับไปแล้ว" หรือ "มีในระบบแล้ว" ห้ามจับซ้ำ แม้จะถูกพูดถึงอีกครั้ง\n` +
          `- ข้ามคำสั่งที่คนพูดกับแงวโดยตรงและการตั้งค่าระบบ (ตั้งชื่อกลุ่ม เปลี่ยนสิทธิ์ ตั้งเตือน สร้างงานผ่านบอท) เพราะระบบบันทึกไว้ให้แล้ว\n` +
          `- due_at ใส่เฉพาะเมื่อมีคนระบุกำหนดไว้ชัดเจน ถ้าไม่มีให้เว้นว่าง อย่าเดาวันเอง ถ้าบอกแค่วันไม่บอกเวลา ให้ใส่ due_time_known=false\n` +
          `- ปีในวันที่ต้องเป็น ค.ศ. เท่านั้น (ปีนี้คือ ${new Date(runStart.getTime() + 7 * 3600_000).getUTCFullYear()}) ห้ามใช้ พ.ศ. เด็ดขาด\n\n` +
          `เวลาปัจจุบัน: ${nowIso}\n` +
          `คนในองค์กร: ${(users ?? []).map((u: any) => u.display_name).filter(Boolean).join(", ")}`,
        tools: [EXTRACT_TOOL],
        tool_choice: { type: "tool", name: "record_events" },
        messages: [{
          role: "user",
          content:
            `กลุ่ม: ${g.group_name ?? "ไม่มีชื่อ"}\n\n` +
            `จับไปแล้ว (ห้ามซ้ำ):\n${(known ?? []).map((e: any) => `- [${e.type}] ${e.title}`).join("\n") || "(ยังไม่มี)"}\n\n` +
            `มีในระบบแล้ว (ห้ามซ้ำ):\n${(existingTasks ?? []).map((t: any) => `- ${t.title} [${t.status}]`).join("\n") || "(ยังไม่มี)"}\n\n` +
            `บทสนทนาที่ต้องอ่าน:\n${transcript}`,
        }],
      });

      await logTokenUsage("extract_events", spec.model, g.line_group_id, response);

      const call = (response.content ?? []).find((b: any) => b.type === "tool_use");
      const found = (call?.input?.events ?? []).filter((e: any) =>
        EVENT_TYPES.includes(e?.type) && String(e?.title ?? "").trim().length > 0 &&
        Number(e?.confidence) >= 0.6);
      if (found.length === 0) continue;

      // กันวันที่เพี้ยน โดยเฉพาะกรณีโมเดลเผลอตอบเป็น พ.ศ. (2569) ซึ่งจะกลายเป็นกำหนดส่งอีก 543 ปี
      const minDue = runStart.getTime() - 365 * 24 * 3600_000;
      const maxDue = runStart.getTime() + 5 * 365 * 24 * 3600_000;
      const rows = found.slice(0, 20).map((e: any) => {
        const d = e.due_at ? new Date(e.due_at) : null;
        const due = d && !isNaN(d.getTime()) && d.getTime() >= minDue && d.getTime() <= maxDue ? d : null;
        return {
          chat_id: g.line_group_id,
          group_id: g.id,
          type: e.type,
          title: String(e.title).trim().slice(0, 200),
          detail: e.detail ? String(e.detail).slice(0, 1000) : null,
          owner_user_id: findUser(e.owner_name),
          said_by_user_id: findUser(e.said_by_name),
          due_at: due ? due.toISOString() : null,
          due_time_known: due ? e.due_time_known === true : null,
          confidence: Math.min(1, Math.max(0, Number(e.confidence))),
          source_excerpt: e.source_excerpt ? String(e.source_excerpt).slice(0, 500) : null,
        };
      });
      const { data: inserted, error: insErr } = await supabase.from("events")
        .upsert(rows, { onConflict: "chat_id,type,title", ignoreDuplicates: true })
        .select("id, type, title, detail, source_excerpt, owner_user_id, said_by_user_id, group_id, due_at, due_time_known, confidence");
      if (insErr) throw new Error(insErr.message);
      totalSaved += (inserted ?? []).length;

      // ตั้มตกลง 9 พ.ย. ว่าสั่งแล้วรับแล้วให้เปิดใบงานเลย และ 10 พ.ย. ว่าต้องมั่นใจครบทุกข้อก่อน
      // ใครสั่ง ใครรับ งานอะไร ส่งเมื่อไหร่ ขาดข้อไหนไม่เปิด แงวถามในกลุ่มแทน (askMissingTaskInfo)
      let autoOpened = 0;
      for (const ev of inserted ?? []) {
        if (!isCompleteTask(ev)) continue;
        const { data: task, error: taskErr } = await supabase.from("tasks").insert({
          title: ev.title,
          description: ev.detail ?? ev.source_excerpt ?? null,
          owner_user_id: ev.owner_user_id,
          created_by_user_id: ev.said_by_user_id ?? ev.owner_user_id,
          group_id: ev.group_id,
          due_at: ev.due_at,
          monday_code: `${ev.title} ${ev.source_excerpt ?? ""}`.match(MONDAY_CODE)?.[0] ?? null,
        }).select("id").single();
        if (taskErr) {
          console.error("เปิดใบงานจากแชทไม่สำเร็จ", ev.id, taskErr.message);
          continue;
        }
        await supabase.from("events").update({
          status: "CONVERTED", task_id: task.id, reviewed_at: new Date().toISOString(),
        }).eq("id", ev.id);
        autoOpened++;
      }

      const asked = await askMissingTaskInfo(g, runStart);

      await supabase.from("audit_logs").insert({
        action: "scheduled_job", tool_name: "extract_events",
        input: { group: g.line_group_id, messages: human.length },
        result: { detected: found.length, saved: (inserted ?? []).length, auto_opened: autoOpened, asked }, status: "OK",
      });
    } catch (e) {
      console.error(`extract_events failed for ${g.line_group_id}:`, e);
      await supabase.from("audit_logs").insert({
        action: "scheduled_job", tool_name: "extract_events",
        input: { group: g.line_group_id }, result: { error: String(e) }, status: "ERROR",
      });
    }
  }

  // เลื่อน cursor หลังวนครบทุกกลุ่ม และใช้เวลาเริ่มรัน จะได้ไม่มีช่วงข้อความหายไประหว่างทาง
  await supabase.from("org_settings").upsert({
    key: EVENT_CURSOR_KEY,
    value: runStart.toISOString(),
    updated_at: new Date().toISOString(),
  });
  console.log(`extract_events: saved ${totalSaved} new events since ${since}`);
}

// ต่ำกว่านี้ยังรอคนยืนยัน 30 วันล่าสุด TASK ที่จับได้มีความมั่นใจเฉลี่ย 0.94
const AUTO_OPEN_CONFIDENCE = 0.9;

// "วันศุกร์ 14 พ.ย." ใช้ถามเวลาเมื่อรู้แค่วันส่ง
function thaiDay(iso: string): string {
  return new Date(iso).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", weekday: "long", day: "numeric", month: "short" });
}

// เปิดใบงานเองได้เฉพาะเมื่อรู้ครบ ใครสั่ง ใครรับ งานอะไร ส่งเมื่อไหร่ และมั่นใจว่าเป็นงานจริง
function isCompleteTask(ev: any): boolean {
  return ev.type === "TASK" && Boolean(ev.owner_user_id) && Boolean(ev.said_by_user_id) &&
    Boolean(ev.due_at) && ev.due_time_known === true && String(ev.title ?? "").trim().length > 0 &&
    Number(ev.confidence) >= AUTO_OPEN_CONFIDENCE;
}

// ถามได้เฉพาะเวลาทำงาน ข้อความในกลุ่มตอนตีสองรบกวนทุกคน เรื่องที่จับได้กลางคืนจะถูกถามรอบเช้า
const ASK_FROM_HOUR = 8;
const ASK_UNTIL_HOUR = 20;
const ASK_LOOKBACK_MS = 24 * 3600_000;
const ASK_MAX_ITEMS = 5;

// งานที่ยังไม่ครบ ถามรวมเป็นข้อความเดียวต่อกลุ่ม คนตอบกลับข้อความนี้ แงวในแชทจะเปิดงานให้ตามกฎ 14.5
async function askMissingTaskInfo(g: any, now: Date): Promise<number> {
  const hour = new Date(now.getTime() + 7 * 3600_000).getUTCHours();
  if (hour < ASK_FROM_HOUR || hour >= ASK_UNTIL_HOUR) return 0;
  const { data: pending } = await supabase.from("events")
    .select("id, type, title, owner_user_id, said_by_user_id, due_at, due_time_known, confidence")
    .eq("chat_id", g.line_group_id).eq("type", "TASK").eq("status", "NEW")
    .is("asked_at", null).is("task_id", null)
    .gte("created_at", new Date(now.getTime() - ASK_LOOKBACK_MS).toISOString())
    .order("created_at", { ascending: true }).limit(ASK_MAX_ITEMS);
  const items = (pending ?? []).filter((ev: any) => !isCompleteTask(ev));
  if (items.length === 0) return 0;

  const lines = items.map((ev: any, i: number) => {
    const missing: string[] = [];
    if (!ev.said_by_user_id) missing.push("ใครสั่ง");
    if (!ev.owner_user_id) missing.push("ใครรับ");
    if (!ev.due_at) missing.push("ส่งวันไหน กี่โมง");
    else if (ev.due_time_known !== true) missing.push(`ส่ง${thaiDay(ev.due_at)}กี่โมง`);
    const ask = missing.length ? `ยังไม่รู้ว่า${missing.join(" ")}` : "ใช่งานจริงไหม";
    return `${i + 1}. ${ev.title} — ${ask}`;
  });
  const text = "แงวเห็นงานในแชทแต่ยังไม่ครบ ขอเช็คก่อนเปิดงานค่ะ\n\n" + lines.join("\n") +
    "\n\nตอบกลับข้อความนี้บอกแงวได้เลย ถ้าไม่ใช่งานก็บอกได้ค่ะ";
  const sent = await pushToGroup(g.line_group_id, text);
  // ส่งไม่ออกก็ยังจดว่าถามแล้ว ไม่งั้นรอบหน้าจะถามซ้ำเรื่อย ๆ ตอนโควตาหมด
  await supabase.from("events").update({ asked_at: new Date().toISOString() })
    .in("id", items.map((ev: any) => ev.id));
  if (!(sent as any)?.ok) console.error("ถามงานที่ยังไม่ครบไม่สำเร็จ", g.line_group_id, sent);
  return items.length;
}
// รหัสงานที่ทีมพิมพ์กัน เช่น PF02-0639 PH00-0298 ใช้แสดงคู่กับใบงาน ไม่ได้เอาไปแก้อะไรใน Monday
const MONDAY_CODE = /\b[A-Z]{2}\d{2}-\d{4}\b/;

// ---------------------------------------------------------------- To do list รายคน (พร้อม extract_events)

const WORK_CURSOR_KEY = "work_report_cursor";
const WORK_FIRST_RUN_DAYS = 14;
const WORK_BATCH = 20;
const WORK_MAX_PER_RUN = 60;
// กรองก่อนส่งให้โมเดล ข้อความส่วนใหญ่ในกลุ่มไม่ใช่รายงานงาน โมเดลตัดสินรอบสุดท้ายอีกทีว่าใช่จริงไหม
const WORK_REPORT_HINT = /to\s*-?\s*do|สรุปงาน|งานวันนี้/i;

const WORK_TOOL = {
  name: "record_work_reports",
  description: "บันทึกรายงานงานประจำวันของแต่ละข้อความ",
  input_schema: {
    type: "object",
    properties: {
      reports: {
        type: "array",
        items: {
          type: "object",
          properties: {
            index: { type: "number", description: "เลขข้อความในวงเล็บเหลี่ยม" },
            person_name: { type: "string", description: "ชื่อเจ้าของรายการตามที่เขียนในข้อความ เช่น วิว ถ้าไม่ได้เขียนให้เว้นไว้" },
            items: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  text: { type: "string", description: "งานหนึ่งรายการ คงถ้อยคำเดิม ตัดเครื่องหมายนำหน้าออก" },
                  state: { type: "string", enum: ["DONE", "TODO"] },
                },
                required: ["text", "state"],
              },
            },
          },
          required: ["index", "items"],
        },
      },
    },
    required: ["reports"],
  },
};

// คนที่พิมพ์ในกลุ่มแต่ไม่เคยเรียกแงวยังไม่มีแถวใน users ต้องลงชื่อให้ ไม่งั้นรายงานจะไม่มีเจ้าของ
async function ensureReportAuthor(lineUserId: string, lineGroupId: string): Promise<string | null> {
  const { data: known } = await supabase.from("users").select("id").eq("line_user_id", lineUserId).maybeSingle();
  if (known) return known.id;
  const res = await fetch(`https://api.line.me/v2/bot/group/${lineGroupId}/member/${lineUserId}`, {
    headers: { Authorization: `Bearer ${CHANNEL_ACCESS_TOKEN}` },
  });
  const profile = res.ok ? await res.json() : null;
  const { data: created, error } = await supabase.from("users")
    .upsert({ line_user_id: lineUserId, display_name: profile?.displayName ?? null, role: "EMPLOYEE" }, { onConflict: "line_user_id" })
    .select("id").single();
  if (error) {
    console.error("ลงชื่อเจ้าของรายงานไม่สำเร็จ", error.message);
    return null;
  }
  return created.id;
}

async function extractWorkReports() {
  const runStart = new Date();
  const { data: cursorRow } = await supabase.from("org_settings").select("value").eq("key", WORK_CURSOR_KEY).maybeSingle();
  const since = cursorRow?.value ?? new Date(runStart.getTime() - WORK_FIRST_RUN_DAYS * 24 * 3600_000).toISOString();

  const { data: allActive } = await supabase.from("groups").select("id, line_group_id, group_name").eq("is_active", true);
  const groups = pickGroups(allActive ?? []);
  const groupByLine = new Map(groups.map((g: any) => [g.line_group_id, g]));
  if (groups.length === 0) return;

  const { data: rows, error } = await supabase.from("messages")
    .select("line_message_id, line_user_id, line_group_id, message_text, created_at")
    .in("line_group_id", groups.map((g: any) => g.line_group_id))
    .neq("line_user_id", "bot").eq("message_type", "text")
    .gt("created_at", since).order("created_at", { ascending: true }).limit(3000);
  if (error) throw new Error(error.message);

  const matching = (rows ?? []).filter((m: any) =>
    String(m.message_text ?? "").length >= 60 && WORK_REPORT_HINT.test(m.message_text)
  );
  const todo = matching.slice(0, WORK_MAX_PER_RUN);
  // รอบแรกย้อนหลังหลายวัน ทำไม่หมดให้จำจุดที่ค้างไว้ รอบถัดไปทำต่อ
  const nextCursor = matching.length > todo.length ? todo[todo.length - 1].created_at : runStart.toISOString();

  let saved = 0;
  for (let i = 0; i < todo.length; i += WORK_BATCH) {
    const batch = todo.slice(i, i + WORK_BATCH);
    const { response, spec } = await askModel(specCheap(), {
      max_tokens: 6000,
      system:
        `อ่านข้อความจากกลุ่มงาน แล้วบันทึกเฉพาะข้อความที่เป็นรายงานงานประจำวันของคนคนหนึ่ง เช่น To do list\n` +
        `ข้อความที่แค่พูดถึงคำว่าสรุปงาน คุยกัน หรือสั่งงานคนอื่น ไม่ใช่รายงาน ให้ข้าม\n` +
        `state = DONE ถ้ามีเครื่องหมายว่าเสร็จ เช่น ✅ หรือเขียนว่าเสร็จแล้ว\n` +
        `state = TODO ถ้าอยู่ใต้หัวข้อสิ่งที่ยังต้องทำ มีเครื่องหมาย ❌ หรือไม่มีเครื่องหมายว่าเสร็จ\n` +
        `ไม่ต้องบันทึกบรรทัดที่เป็นแค่ชื่อคน วันที่ หรือหัวข้อ ห้ามเพิ่มงานที่ไม่ได้เขียนไว้`,
      tools: [WORK_TOOL],
      tool_choice: { type: "tool", name: "record_work_reports" },
      messages: [{
        role: "user",
        content: batch.map((m: any, n: number) => `[${n}]\n${String(m.message_text).slice(0, 2500)}`).join("\n\n"),
      }],
    });
    await logTokenUsage("work_reports", spec.model, null, response);

    const call = (response.content ?? []).find((b: any) => b.type === "tool_use");
    for (const r of call?.input?.reports ?? []) {
      const m = batch[Number(r.index)];
      if (!m) continue;
      const g: any = groupByLine.get(m.line_group_id);
      const items = (Array.isArray(r.items) ? r.items : [])
        .filter((x: any) => String(x?.text ?? "").trim() && ["DONE", "TODO"].includes(x?.state))
        .map((x: any) => ({ text: String(x.text).trim().slice(0, 300), state: x.state }));
      if (!g || items.length === 0) continue;
      const userId = await ensureReportAuthor(m.line_user_id, m.line_group_id);
      const { error: upErr } = await supabase.from("work_reports").upsert({
        user_id: userId,
        line_user_id: m.line_user_id,
        written_name: r.person_name ? String(r.person_name).trim().slice(0, 60) : null,
        group_id: g.id,
        line_message_id: m.line_message_id,
        work_date: workReportDate(m.created_at),
        items,
        posted_at: m.created_at,
      }, { onConflict: "line_user_id,group_id,work_date" });
      if (upErr) throw new Error(upErr.message);
      saved++;
    }
  }

  // เลื่อนจุดอ่านหลังทำครบทุกชุด ถ้าโมเดลพังกลางทาง รอบหน้าอ่านซ้ำได้ เขียนทับแถวเดิมไม่ซ้ำ
  await supabase.from("org_settings").upsert({
    key: WORK_CURSOR_KEY, value: nextCursor, updated_at: new Date().toISOString(),
  });
  await supabase.from("audit_logs").insert({
    action: "scheduled_job", tool_name: "work_reports",
    input: { since }, result: { candidates: matching.length, read: todo.length, saved }, status: "OK",
  });
}

// ---------------------------------------------------------------- due reminders (ทุกนาที)

// รอบถัดไปของการเตือนซ้ำ คิดจากเวลาเดิมของวันถัดไป ไม่ใช่จากเวลาที่ส่งจริง
// ถ้าคิดจากเวลาส่ง เวลาเตือนจะคืบไปเรื่อย ๆ วันละไม่กี่วินาที สุดท้ายเพี้ยนไปเป็นชั่วโมง
function nextOccurrence(from: Date, rule: string): Date | null {
  const next = new Date(from.getTime());
  const bump = (days: number) => next.setUTCDate(next.getUTCDate() + days);
  if (rule === "daily") bump(1);
  else if (rule === "weekly") bump(7);
  else if (rule === "weekdays") {
    bump(1);
    // วันในสัปดาห์คิดตามเวลาไทย เพราะคนอ่านเตือนอยู่ที่ไทย
    while ([0, 6].includes(new Date(next.getTime() + 7 * 3600_000).getUTCDay())) bump(1);
  } else if (/^days:[0-6](,[0-6])*$/.test(rule)) {
    // เลือกวันเอง เช่น days:1,3,5 = จันทร์ พุธ ศุกร์ (0 = อาทิตย์ ตามเวลาไทย)
    // 22 ต.ค. ทีมขอเตือนเช็กลิสต์ จันทร์ พุธ ศุกร์ ตอนนั้นมีแค่ทุกวัน/วันทำงาน/ทุกสัปดาห์ แงวเลยต้องตั้งแยกสามตัว
    const days = rule.slice(5).split(",").map(Number);
    bump(1);
    while (!days.includes(new Date(next.getTime() + 7 * 3600_000).getUTCDay())) bump(1);
  } else return null;
  // ถ้าเครื่องหยุดไปหลายวัน อย่ายิงย้อนหลังรัว ๆ ให้ข้ามมาที่รอบถัดไปที่ยังไม่ถึง
  while (next.getTime() <= Date.now()) {
    const after = nextOccurrence(next, rule);
    if (!after) return next;
    next.setTime(after.getTime());
  }
  return next;
}

// ส่งไม่ออกแล้วลองใหม่ทุกชั่วโมง ไม่ใช่ทุกนาที โควตาหมดทีเป็นวัน ๆ ยิงทุกนาทีก็ได้ 429 กลับมาเปล่า ๆ
const RETRY_AFTER_MS = 60 * 60_000;
// ตัวเตือนครั้งเดียวที่ส่งไม่ออกนานเกินนี้ ถึงส่งได้ก็ไม่มีประโยชน์แล้ว
const GIVE_UP_AFTER_MS = 7 * 24 * 3600_000;
// จองค้างนานเกินนี้ถือว่ารอบนั้นตายกลางทาง ให้รอบอื่นหยิบต่อได้
const CLAIM_STALE_MS = 5 * 60_000;
// ช้ากว่าเวลาที่ตั้งไว้เกินนี้ ต้องบอกคนอ่านว่าข้อความมาช้า ไม่ใช่ทำเหมือนตรงเวลา
const LATE_NOTE_MS = 10 * 60_000;

function thaiShort(iso: string): string {
  return new Date(iso).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" });
}

// จองตัวเตือนก่อนส่ง cron ยิงทุกนาที แต่ตัวเตือนแบบ AGENT คิดนานหลายสิบวินาที
// ถ้าไม่จอง รอบถัดไปจะหยิบอันเดิมแล้วส่งซ้ำ
async function claimReminder(id: string): Promise<boolean> {
  const stale = new Date(Date.now() - CLAIM_STALE_MS).toISOString();
  const now = new Date().toISOString();
  const { data } = await supabase.from("reminders")
    .update({ claimed_at: now }).eq("id", id).eq("status", "PENDING")
    .or(`claimed_at.is.null,claimed_at.lt.${stale}`)
    .select("id");
  return (data ?? []).length > 0;
}

// ให้ตัวรับแชทคิดเนื้อหาให้ ตัวเตือนแบบนี้เก็บ "คำสั่ง" ไม่ใช่ข้อความสำเร็จรูป
// เช่น "สรุปสถานะเช็กลิสต์ 5 ข้อของสาขาที่จะเปิดใน 14 วัน" ต้องคิดใหม่ทุกเช้าจากข้อมูลวันนั้น
// 2 พ.ย. ตัวรับแชทตอบ 502 กลับมาในสองวินาที ยังไม่ทันเริ่มคิด แล้วตัวเตือนรายสัปดาห์ก็ข้ามไปสัปดาห์หน้าเลย
// ล้มเร็วแบบนี้คือฝั่ง Supabase สะดุดตอนปลุกตัวรัน เรียกซ้ำอีกนิดก็ผ่าน
// ลองซ้ำเฉพาะที่ล้มเร็ว ถ้าคิดไปนานแล้วค่อยล้มจะไม่ลองซ้ำ เดี๋ยวงานรอบนี้เกินเวลาของตัวมันเอง
const COMPOSE_RETRY_WAITS_MS = [3_000, 10_000];
const COMPOSE_FAST_FAIL_MS = 15_000;

async function composeAgentReminder(
  reminderId: string,
): Promise<{ ok: true; text: string } | { ok: true; skip: true } | { ok: false; error: string }> {
  for (let attempt = 0; ; attempt++) {
    const started = Date.now();
    let failure: string;
    let retryable: boolean;
    try {
      const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/line-webhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-cron-key": CRON_SECRET },
        body: JSON.stringify({ compose_reminder: { reminder_id: reminderId } }),
        signal: AbortSignal.timeout(120_000),
      });
      const out = await res.json().catch(() => ({}));
      if (res.ok && out.skip) return { ok: true, skip: true };
      if (res.ok && out.answer) return { ok: true, text: String(out.answer) };
      failure = String(out.error ?? `คิดเนื้อหาไม่สำเร็จ (${res.status})`);
      // 404 409 และ 500 ที่มีคำอธิบายมาด้วย คือตัวรับแชทตอบเองว่าทำไม่ได้ ลองซ้ำก็ได้ผลเดิม
      retryable = !out.error && [502, 503, 504, 546].includes(res.status);
    } catch (e) {
      failure = `คิดเนื้อหาไม่สำเร็จ: ${String(e).slice(0, 160)}`;
      retryable = !(e instanceof DOMException && e.name === "TimeoutError");
    }
    const quick = Date.now() - started < COMPOSE_FAST_FAIL_MS;
    if (!retryable || !quick || attempt >= COMPOSE_RETRY_WAITS_MS.length) return { ok: false, error: failure };
    console.error(`คิดเนื้อหาตัวเตือน ${reminderId} ไม่สำเร็จรอบ ${attempt + 1} ลองใหม่:`, failure);
    await new Promise((r) => setTimeout(r, COMPOSE_RETRY_WAITS_MS[attempt]));
  }
}

async function dueReminders() {
  const now = Date.now();
  const { data: due } = await supabase.from("reminders")
    .select("id, chat_id, message, kind, repeat_rule, repeat_count, repeat_until, remind_at, task_id, fail_count, last_failed_at")
    .eq("status", "PENDING")
    .lte("remind_at", new Date(now).toISOString())
    .order("remind_at", { ascending: true })
    .limit(50);
  if (!due || due.length === 0) return;

  let sent = 0, repeated = 0, stopped = 0, failed = 0, gaveUp = 0, skipped = 0;
  for (const r of due) {
    if (r.last_failed_at && now - new Date(r.last_failed_at).getTime() < RETRY_AFTER_MS) continue;
    if (!(await claimReminder(r.id))) continue;

    // งานที่ผูกไว้ปิดแล้ว ไม่ต้องเตือนอีก นี่คือความหมายของ "จนกว่าจะบอกว่าเสร็จ"
    let taskDone = false;
    if (r.task_id) {
      const { data: t } = await supabase.from("tasks").select("status").eq("id", r.task_id).maybeSingle();
      taskDone = ["DONE", "CANCELLED"].includes(String(t?.status ?? ""));
    }
    if (taskDone) {
      // ตารางนี้อนุญาตสถานะแค่ PENDING SENT CANCELLED เคยเขียน DONE ลงไปแล้วมันเงียบ ๆ ไม่ผ่าน
      // เพราะไม่ได้เช็ค error ตอนนี้เช็คแล้วและเขียนค่าที่ตารางรับจริง
      const { error } = await supabase.from("reminders")
        .update({ status: "CANCELLED", claimed_at: null }).eq("id", r.id);
      if (error) console.error("หยุดเตือนซ้ำไม่สำเร็จ", r.id, error.message);
      else stopped++;
      continue;
    }

    const next = r.repeat_rule ? nextOccurrence(new Date(r.remind_at), String(r.repeat_rule)) : null;
    const pastEnd = Boolean(r.repeat_until && next && next.getTime() > new Date(r.repeat_until).getTime());
    const hasNext = Boolean(next && !pastEnd);

    // ส่งไม่ออก: เตือนซ้ำให้ข้ามไปรอบถัดไป ไม่ให้กองสะสมแล้วระเบิดออกมาทีเดียวตอนโควตากลับ
    // เตือนครั้งเดียวเก็บไว้ลองใหม่ ส่งช้าแต่บอกว่าช้า ดีกว่าหายเงียบ
    const recordFailure = async (reason: string, quota = false) => {
      failed++;
      // แจ้งตั้มในแชทส่วนตัว โควตาหมดแจ้งวันละครั้งพอ (ส่งไม่ออกอยู่แล้ว จะไปรอแนบตอนเขาทักมา)
      // ส่วนตัวเตือนที่พังด้วยเหตุอื่นแจ้งรายตัว ไม่เกินหกชั่วโมงครั้ง
      try {
        if (quota) {
          const b = await getPushBlocked(supabase);
          await notifyAdmins(supabase, pushToGroup, "quota_exhausted",
            b ? describePushBlocked(b) : "โควตาข้อความ LINE ของเดือนนี้หมด", 24 * 3600_000);
        } else {
          const { data: g } = await supabase.from("groups").select("group_name")
            .eq("line_group_id", r.chat_id).maybeSingle();
          await notifyAdmins(supabase, pushToGroup, `reminder_${r.id}`,
            `ตัวเตือน "${String(r.message).slice(0, 80)}" ใน${g?.group_name ? `กลุ่ม ${g.group_name}` : "แชทส่วนตัว"} ` +
              `ส่งไม่ออก: ${reason}`,
            6 * 3600_000);
        }
      } catch (e) {
        console.error("แจ้ง ADMIN ไม่สำเร็จ:", e);
      }
      const tooOld = !r.repeat_rule && now - new Date(r.remind_at).getTime() > GIVE_UP_AFTER_MS;
      const patch: Record<string, unknown> = {
        last_error: reason,
        last_failed_at: new Date().toISOString(),
        fail_count: (r.fail_count ?? 0) + 1,
        claimed_at: null,
      };
      if (hasNext) patch.remind_at = next!.toISOString();
      else if (r.repeat_rule || tooOld) {
        patch.status = "CANCELLED";
        gaveUp++;
      }
      const { error } = await supabase.from("reminders").update(patch).eq("id", r.id);
      if (error) console.error("บันทึกว่าส่งไม่ออกไม่สำเร็จ", r.id, error.message);
    };

    let body: string;
    if (r.kind === "AGENT") {
      const composed = await composeAgentReminder(r.id);
      if (!composed.ok) {
        await recordFailure(composed.error);
        continue;
      }
      // คนตั้งสั่งไว้ว่ากรณีนี้ไม่ต้องส่ง ถือว่ารอบนี้ทำเสร็จ เลื่อนไปรอบถัดไปตามปกติ ไม่นับว่าพัง
      if ("skip" in composed) {
        skipped++;
        const clear = { last_error: null, last_failed_at: null, claimed_at: null, fail_count: 0 };
        if (hasNext) {
          await supabase.from("reminders").update({
            ...clear, remind_at: next!.toISOString(), repeat_count: (r.repeat_count ?? 0) + 1,
          }).eq("id", r.id);
        } else {
          await supabase.from("reminders").update({ ...clear, status: "SENT", sent_at: new Date().toISOString() }).eq("id", r.id);
        }
        continue;
      }
      body = composed.text;
    } else {
      body = String(r.message);
    }
    // 5 ธ.ค. ตัวเตือนตอนเช้าของตั้มขึ้นต้นว่า "⏰ ⏰ ⏰ ⏰" โมเดลเห็นรอบก่อน ๆ ในประวัติแชทแล้วเลียนแบบ ⏰ มาเอง
    const late = now - new Date(r.remind_at).getTime() > LATE_NOTE_MS;
    const text = (late ? `(ตัวเตือนนี้ควรส่งตั้งแต่ ${thaiShort(r.remind_at)} แต่ตอนนั้นส่งไม่ออก)\n` : "") + `⏰ ${body.replace(/^(\s*⏰\s*)+/u, "")}`;

    const res = await pushToGroup(r.chat_id, text);
    if (!res.ok) {
      await recordFailure(res.quota ? "โควตาข้อความ LINE ของเดือนนี้หมด" : `LINE ตอบ ${res.status}`, res.quota);
      continue;
    }
    sent++;
    // เก็บลงประวัติแชทด้วย แงวจะได้รู้ว่าตัวเองเพิ่งเตือนอะไรไป ตอนมีคนถามต่อ
    await supabase.from("messages").insert({
      line_user_id: "bot", line_group_id: r.chat_id, message_text: text, message_type: "bot",
    });

    const clear = { last_error: null, last_failed_at: null, claimed_at: null, sent_at: new Date().toISOString() };
    if (hasNext) {
      await supabase.from("reminders").update({
        ...clear, remind_at: next!.toISOString(), repeat_count: (r.repeat_count ?? 0) + 1,
      }).eq("id", r.id);
      repeated++;
    } else {
      await supabase.from("reminders").update({ ...clear, status: "SENT" }).eq("id", r.id);
    }
  }
  await supabase.from("audit_logs").insert({
    action: "scheduled_job", tool_name: "due_reminders",
    input: {},
    result: { sent, repeated, failed, skipped, gave_up: gaveUp, stopped_because_task_done: stopped },
    status: failed > 0 ? "ERROR" : "OK",
  });
}

// ---------------------------------------------------------------- checkin summary (ทุก 5 นาที)

// สรุปปิดวันของการเช็กชื่อ ส่งตามเวลาที่แต่ละเรื่องตั้งไว้ วันละครั้ง
// บอทคู่แข่งรับปากในทุกข้อความว่า "เดี๋ยวสรุปยอดปิดวันให้ตอนเย็น" แล้วไม่เคยส่ง เพราะไม่มีนาฬิกา
// ของเราส่งด้วย cron ไม่ต้องพึ่งโมเดล และตัวเลขมาจากตารางเช็กชื่อตรง ๆ
// รอบเก็บข้อมูลที่ถึงเส้นตาย สรุปเข้าแชทนั้นครั้งเดียวว่าใครส่งแล้ว ใครยังขาด
// คนสั่งเปิดรอบพร้อมเส้นตายคือสั่งให้สรุปแล้ว จึงไม่ขัดกับที่ตั้มไม่อยากให้แงวโพสต์เองโดยไม่มีใครสั่ง
async function collectionDue() {
  const now = new Date().toISOString();
  const { data } = await supabase.from("collections").select("id, chat_id, name, units, due_at")
    .eq("active", true).not("due_at", "is", null).lte("due_at", now).is("due_summary_sent_at", null);
  for (const c of data ?? []) {
    // จองก่อนส่ง กัน cron สองรอบซ้อนแล้วส่งซ้ำ
    const { data: claimed } = await supabase.from("collections").update({ due_summary_sent_at: now })
      .eq("id", c.id).is("due_summary_sent_at", null).select("id");
    if (!claimed?.length) continue;
    const { data: entries } = await supabase.from("collection_entries").select("unit").eq("collection_id", c.id);
    const got = new Set((entries ?? []).map((e: any) => e.unit));
    const missing = (c.units ?? []).filter((u: string) => !got.has(u));
    const text = `⏰ ครบกำหนดส่ง "${c.name}"\nส่งแล้ว ${got.size}/${(c.units ?? []).length} สาขา` +
      (missing.length
        ? `\n\nยังไม่ได้ส่ง ${missing.length} สาขา:\n${missing.map((u: string) => `• ${u}`).join("\n")}\n\nรบกวนส่งด้วยนะคะ 🙏`
        : "\n\nครบทุกสาขาแล้ว ขอบคุณทุกคนค่า 🎉");
    const res = await pushToGroup(c.chat_id, text);
    if (!res.ok) {
      if (!res.quota) await supabase.from("collections").update({ due_summary_sent_at: null }).eq("id", c.id);
      continue;
    }
    await supabase.from("messages").insert({ line_user_id: "bot", line_group_id: c.chat_id, message_text: text, message_type: "bot" });
  }
}

// ---------------------------------------------------------------- ถามเจ้าของงานที่เลยกำหนด (09:00)
// 8 ธ.ค. ตั้มเลือกให้ถามทีละงานแบบกดปุ่ม ทักส่วนตัวถ้าเจ้าของงานแอดแงวเป็นเพื่อนแล้ว
// ไม่งั้นถามในกลุ่มที่สั่งงานพร้อมแท็กชื่อ ตัวรับแชทยอมให้เฉพาะเจ้าของงาน คนสั่ง หรือ ADMIN กด

async function isFriend(lineUserId: string): Promise<boolean> {
  const res = await fetch(`https://api.line.me/v2/bot/profile/${lineUserId}`, {
    headers: { Authorization: `Bearer ${CHANNEL_ACCESS_TOKEN}` },
  });
  await res.body?.cancel();
  return res.ok;
}

async function pushMessages(to: string, messages: any[]): Promise<{ ok: boolean; status?: number; detail?: string }> {
  const res = await fetch("https://api.line.me/v2/bot/message/push", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${CHANNEL_ACCESS_TOKEN}` },
    body: JSON.stringify({ to, messages }),
  });
  if (res.ok) {
    await res.body?.cancel();
    await clearPushBlocked(supabase);
    return { ok: true };
  }
  const detail = await res.text();
  if (isQuotaError(res.status, detail)) await markPushBlocked(supabase, detail);
  return { ok: false, status: res.status, detail: detail.slice(0, 300) };
}

async function overdueAsk(onlyTaskIds?: string[]) {
  if (await getPushBlocked(supabase)) return; // โควตาหมด ถามไปก็ไม่ถึง รอบหน้าค่อยถาม
  const now = new Date();
  let q = supabase.from("tasks")
    .select("id, title, due_at, owner_user_id, created_by_user_id, group_id, overdue_ask_count, overdue_asked_at")
    .in("status", OPEN_TASK_STATUSES).not("owner_user_id", "is", null).not("due_at", "is", null)
    .lt("due_at", startOfThaiToday(now).toISOString()).lt("overdue_ask_count", MAX_ASKS)
    .order("due_at", { ascending: true }).limit(60);
  if (onlyTaskIds?.length) q = q.in("id", onlyTaskIds);
  const { data: tasks } = await q;
  const todo = (tasks ?? []).filter((t: any) => dueForAsk(t, now));
  if (!todo.length) return;

  const { data: users } = await supabase.from("users").select("id, line_user_id, display_name, is_active");
  const byId = new Map((users ?? []).map((u: any) => [u.id, u]));
  const { data: groups } = await supabase.from("groups").select("id, line_group_id, is_active");
  const gById = new Map((groups ?? []).map((g: any) => [g.id, g]));
  const people = await loadPeople(supabase);
  const friend = new Map<string, boolean>();
  const log: any[] = [];

  // 8 ธ.ค. ตั้มเลือกแบบการ์ด: งานของคนเดียวกันที่ส่งไปที่เดียวกันรวมเป็นข้อความเดียว เลื่อนดูทีละการ์ด
  // งานเดียวใช้กล่องปุ่มธรรมดา เกินสิบงานส่งสิบงานก่อน ที่เหลือไม่นับว่าถามแล้ว รอบเช้าถัดไปถามต่อ
  const buckets = new Map<string, { to: string; via: string; owner: any; tasks: any[] }>();
  for (const t of todo) {
    const owner = byId.get(t.owner_user_id);
    if (!owner?.is_active || !String(owner.line_user_id).startsWith("U")) continue;
    if (!friend.has(owner.line_user_id)) friend.set(owner.line_user_id, await isFriend(owner.line_user_id));
    let to = "", via = "unreachable";
    if (friend.get(owner.line_user_id)) {
      to = owner.line_user_id; via = "dm";
    } else {
      const g = t.group_id ? gById.get(t.group_id) : null;
      if (g && g.is_active !== false && g.line_group_id) { to = g.line_group_id; via = "group"; }
    }
    const key = via === "unreachable" ? `x:${t.id}` : `${owner.id}:${to}`;
    if (!buckets.has(key)) buckets.set(key, { to, via, owner, tasks: [] });
    buckets.get(key)!.tasks.push(t);
  }

  for (const bk of buckets.values()) {
    const { owner, via } = bk;
    const batch = bk.tasks.slice(0, MAX_CARDS);
    const withCreator = batch.map((t: any) => {
      const c = byId.get(t.created_by_user_id);
      return { ...t, creator: c && c.id !== owner.id ? c.display_name : null };
    });
    const reask = batch.every((t: any) => (t.overdue_ask_count ?? 0) > 0) ? "ถามอีกรอบนะ " : "";
    const n = batch.length;
    const what = n === 1 ? `งานนี้เลยกำหนดมา ${daysLate(batch[0].due_at, now)} วันแล้ว ตอนนี้เป็นยังไงบ้าง กดปุ่มข้างล่างได้เลย`
      : `มีงานเลยกำหนด ${n} งาน เลื่อนดูทีละการ์ด แล้วกดปุ่มของแต่ละงานได้เลย`;
    const body = n === 1 ? overdueButtons(withCreator[0], withCreator[0].creator, reask !== "") : overdueCarousel(withCreator, now);
    let res: any = { ok: false };
    if (via === "dm") {
      res = await pushMessages(bk.to, [{ type: "text", text: `🐱 ${reask}${owner.display_name ?? ""} ${what}` }, body]);
    } else if (via === "group") {
      const intro = lineTextMessage(`🐱 ${reask}@${owner.display_name} ${what} (เจ้าของงานกดได้คนเดียว)`, bk.to, people);
      res = await pushMessages(bk.to, [intro, body]);
    }
    if (res.ok) {
      // เก็บลงประวัติแชท ถ้าเจ้าของงานพิมพ์ตอบแทนการกดปุ่ม แงวจะรู้ว่ากำลังพูดถึงงานไหน
      await supabase.from("messages").insert({
        line_user_id: "bot", line_group_id: bk.to, message_type: "bot",
        message_text: `🐱 ${reask}@${owner.display_name} ${what}\n` +
          batch.map((t: any, i: number) => `${i + 1}. ${t.title} (กำหนด ${thaiDate(new Date(t.due_at))})`).join("\n") +
          "\n[ปุ่ม: เสร็จแล้ว / ขอเลื่อน / ไม่ต้องทำแล้ว]",
      });
    }
    if (via === "unreachable" || res.ok) {
      // ทักไม่ถึงก็นับว่าถามแล้ว จะได้ขึ้นในสรุปวันจันทร์ให้ตั้มรู้ ไม่วนพยายามทุกเช้า
      for (const t of batch) {
        await supabase.from("tasks").update({
          overdue_ask_count: (t.overdue_ask_count ?? 0) + 1, overdue_asked_at: now.toISOString(), overdue_asked_via: via,
        }).eq("id", t.id);
      }
    }
    log.push({
      tasks: batch.map((t: any) => t.id), owner: owner.display_name, via, ok: res.ok,
      ...(res.ok ? {} : { status: res.status, detail: res.detail }),
    });
    if (res.status === 429) break;
  }
  await supabase.from("audit_logs").insert({
    action: "scheduled_job", tool_name: "overdue_ask", input: onlyTaskIds?.length ? { only_task_ids: onlyTaskIds } : {},
    result: { asked: log }, status: log.some((l) => l.via !== "unreachable" && !l.ok) ? "ERROR" : "OK",
  });
}

// วันจันทร์ ส่งตั้ม (ADMIN) ข้อความเดียว เฉพาะงานที่ถามแล้วยังไม่มีใครตอบ
async function overdueDigest() {
  const { data: rows } = await supabase.from("tasks")
    .select("title, due_at, owner_user_id, overdue_asked_via")
    .in("status", OPEN_TASK_STATUSES).not("overdue_asked_at", "is", null)
    .lt("due_at", new Date().toISOString()).order("due_at", { ascending: true }).limit(40);
  if (!rows?.length) return;
  const { data: users } = await supabase.from("users").select("id, line_user_id, display_name, role, is_active");
  const byId = new Map((users ?? []).map((u: any) => [u.id, u]));
  const now = new Date();
  const lines = rows.map((t: any) =>
    `• ${byId.get(t.owner_user_id)?.display_name ?? "?"} ${t.title} (เลยมา ${daysLate(t.due_at, now)} วัน` +
    `${t.overdue_asked_via === "unreachable" ? " ทักไม่ถึง ยังไม่แอดแงวและไม่มีกลุ่ม" : ""})`
  );
  const text = `งานที่ถามแล้วยังไม่ตอบ ${rows.length} งาน\n${lines.join("\n")}`.slice(0, 4900);
  const admins = (users ?? []).filter((u: any) => u.role === "ADMIN" && u.is_active && String(u.line_user_id).startsWith("U"));
  for (const a of admins) await pushToGroup(a.line_user_id, text);
  await supabase.from("audit_logs").insert({
    action: "scheduled_job", tool_name: "overdue_digest", input: {},
    result: { tasks: rows.length, to: admins.map((a: any) => a.display_name) }, status: "OK",
  });
}

async function checkinSummary() {
  const today = thaiToday();
  const nowHHMM = thaiTimeHHMM();
  const { data } = await supabase.from("checkin_campaigns")
    .select("id, chat_id, name, units, target_count, summary_time, active, last_summary_on")
    .eq("active", true);
  let sent = 0;
  for (const c of (data ?? []) as Campaign[]) {
    if (c.last_summary_on === today) continue;
    if (nowHHMM < String(c.summary_time ?? "18:00").slice(0, 5)) continue;
    // จองวันไว้ก่อนส่ง กัน cron สองรอบซ้อนกันแล้วส่งซ้ำ
    const { data: claimed } = await supabase.from("checkin_campaigns")
      .update({ last_summary_on: today }).eq("id", c.id)
      .neq("last_summary_on", today).select("id");
    if (!claimed || claimed.length === 0) {
      // แถวที่ last_summary_on เป็น NULL ไม่ผ่าน neq — จองด้วยเงื่อนไข is null แทน
      const { data: claimedNull } = await supabase.from("checkin_campaigns")
        .update({ last_summary_on: today }).eq("id", c.id).is("last_summary_on", null).select("id");
      if (!claimedNull || claimedNull.length === 0) continue;
    }
    const s = await dayStatus(supabase, c, today);
    const text = formatDaySummary(c, s, { closing: true });
    const res = await pushToGroup(c.chat_id, text);
    if (!res.ok) {
      // โควตาหมดลองซ้ำทุก 5 นาทีก็ได้ 429 กลับมาทั้งวัน ปล่อยให้เป็นวันที่ส่งไม่ออก
      // (ลง audit แล้วและแงวรู้สถานะโควตา ตอบความจริงได้) ส่วนพังชั่วคราวแบบอื่นคืนการจองให้ลองรอบหน้า
      if (!res.quota) {
        await supabase.from("checkin_campaigns").update({ last_summary_on: null }).eq("id", c.id);
      }
      continue;
    }
    await supabase.from("messages").insert({
      line_user_id: "bot", line_group_id: c.chat_id, message_text: text, message_type: "bot",
    });
    sent++;
  }
  await supabase.from("audit_logs").insert({
    action: "scheduled_job", tool_name: "checkin_summary",
    input: { at: nowHHMM }, result: { sent }, status: "OK",
  });
}

// ---------------------------------------------------------------- entry

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("MT Agent scheduled-jobs alive");
  if (!CRON_SECRET || req.headers.get("x-cron-key") !== CRON_SECRET) {
    return new Response("unauthorized", { status: 401 });
  }

  const { job, only_task_id, task_ids } = await req.json().catch(() => ({ job: null, only_task_id: null, task_ids: null }));
  try {
    // 4 ธ.ค. ตั้ม: "สรุปประจำวันไม่มีคนอ่านหรอก ทำเฉพาะที่คนสั่งก็พอ แอบอ่านเงียบ ๆ พอ"
    // ปิดสรุปแชทตอนเย็นกับสรุปรายสัปดาห์ที่แงวโพสต์เองโดยไม่มีใครสั่ง ตัวเตือนที่คนตั้งไว้ยังส่งตามปกติ
    if (job === "daily_summary" || job === "weekly_summary") {
      if (AUTO_SUMMARIES_ON) await (job === "daily_summary" ? dailySummary() : weeklySummary());
    }
    else if (job === "morning_reminder") {
      if (AUTO_MORNING_ON) await morningReminder();
      await overdueAsk().catch((e) => console.error("overdue_ask failed:", e));
      // วันจันทร์ตามเวลาไทย cron นี้รัน 02:00 UTC = 09:00 ไทย วันเดียวกัน
      if (new Date().getUTCDay() === 1) await overdueDigest().catch((e) => console.error("overdue_digest failed:", e));
      // ไม่มีรายงานตัวเลขอัตโนมัติ ตั้มย้ำ 8 ธ.ค. ว่าไม่ได้สั่ง ใครอยากได้ทุกเช้าให้สั่งแงวตั้งตัวเตือนแบบ live (กฎ 29.6)
    }
    else if (job === "overdue_ask") {
      // ใช้ลองด้วยมือกับงานที่ระบุ (task_ids) งานจริงรันพร้อม 09:00 ข้างบน ไม่ระบุงานจะไม่ทำอะไร กันยิงทั้งบริษัทโดยไม่ตั้งใจ
      const ids = Array.isArray(task_ids) ? task_ids.map(String).slice(0, 20) : only_task_id ? [String(only_task_id)] : [];
      if (ids.length) await overdueAsk(ids);
    }
    else if (job === "due_reminders") {
      await dueReminders();
      // เฝ้าโควตาไปด้วย ข้างในจำกัดเองให้ดูชั่วโมงละครั้ง ไม่ต้องเพิ่ม cron
      // พังก็ห้ามลากตัวเตือนพังตาม จึงแยกไว้นอกสุด
      try {
        await watchLineQuota(supabase, CHANNEL_ACCESS_TOKEN, pushToGroup);
      } catch (e) {
        console.error("เฝ้าโควตา LINE ไม่สำเร็จ:", e);
      }
    }
    else if (job === "extract_events") {
      await extractEvents();
      // แยกกันพัง อ่านรายงานไม่ได้ต้องไม่ทำให้รอบจับงานถูกนับว่าล้มเหลว
      if (WORK_REPORTS_ON) await extractWorkReports().catch(async (e) => {
        console.error("work_reports failed:", e);
        await supabase.from("audit_logs").insert({
          action: "scheduled_job", tool_name: "work_reports", input: {}, result: { error: String(e) }, status: "ERROR",
        });
      });
    }
    else if (job === "daily_context") await dailyContext();
    else if (job === "checkin_summary") {
      await checkinSummary();
      // รอบเก็บข้อมูลใช้ cron ห้านาทีตัวเดียวกัน ไม่ต้องเพิ่ม cron ใหม่ พังแยกกัน
      await collectionDue().catch((e) => console.error("collection_due failed:", e));
    }
    else return new Response("unknown job", { status: 400 });
    return new Response("OK");
  } catch (e) {
    console.error(`job ${job} failed:`, e);
    return new Response("error", { status: 500 });
  }
});
