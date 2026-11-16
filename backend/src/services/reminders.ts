/**
 * 未処理リマインド — the 通知機能の変更 spec sheet.
 *
 *   承認者: 承認待ち or 確認待ち ≥1件 → 「未処理の承認待ちまたは確認待ちがあります」
 *   申請者: 未精算 or 差し戻し ≥1件  → 「未処理の未精算または差し戻しがあります」
 *   初回通知: the item has waited N 所定労働日 (admin, default 2)
 *   除外条件: the user used RINGO on the previous 所定労働日 (or since) — they saw it
 *   再通知:  admin — never / every working day / every N working days
 *   送信時刻: admin (JST), working days only
 *
 * One message per user per kind (a digest with the count), through the user's own
 * email / Chat settings (sendTemplateToUser). The wording lives in notification_templates
 * (REMINDER_APPROVER / REMINDER_APPLICANT), so admins edit it — and switch each kind
 * on or off — in the existing 通知 tab.
 *
 * Data (migration 138): approval_steps.pending_since and applications.status_changed_at
 * are stamped by triggers; users.last_seen_at by authMiddleware; reminder_log remembers
 * per ITEM when it was last included, so 「一度だけ」 and 「N営業日ごと」 are exact.
 *
 * All day logic is on JST calendar dates and the 所定労働日 calendar (workingDays.ts),
 * and is pure — reminders.test.ts pins it.
 */
import cron from 'node-cron';
import type pg from 'pg';
import { pool } from '../config/db';
import { env } from '../config/env';
import { isWorkingDay, countWorkingDays, loadCalendar, type Calendar } from './workingDays';
import { sendTemplateToUser } from './notificationService';

export type ReminderKind = 'APPROVER' | 'APPLICANT';

export interface ReminderSettings {
  send_time:         string;        // 'HH:MM' or 'HH:MM:SS'
  first_after_days:  number;
  repeat_every_days: number | null; // null = 再通知しない
}

// ── Pure day logic ───────────────────────────────────────────────────────────

/** A moment as its JST calendar date, YYYY-MM-DD. */
export const toJstYmd = (d: Date): string =>
  new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);

/** JST wall-clock time, HH:MM. */
export const toJstHm = (d: Date): string =>
  new Date(d.getTime() + 9 * 3600_000).toISOString().slice(11, 16);

export function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 所定労働日 strictly after `from`, up to and including `to`. Waiting since Monday,
 *  checked on Wednesday = 2 (Tue, Wed). */
export const workingDaysAfter = (from: string, to: string, cal: Calendar): number =>
  to <= from ? 0 : countWorkingDays(addDays(from, 1), to, cal);

/** The 所定労働日 before `today`. Bounded walk — a calendar with 60 days off in a row
 *  is broken data, not a schedule. */
export function previousWorkingDay(today: string, cal: Calendar): string {
  let d = addDays(today, -1);
  for (let i = 0; i < 60 && !isWorkingDay(d, cal); i++) d = addDays(d, -1);
  return d;
}

/** Is this item owed a reminder today? */
export function isDue(
  since: string, lastSent: string | null, today: string, cal: Calendar, s: ReminderSettings,
): boolean {
  if (workingDaysAfter(since, today, cal) < s.first_after_days) return false;
  if (!lastSent) return true;
  if (s.repeat_every_days == null) return false;
  return workingDaysAfter(lastSent, today, cal) >= s.repeat_every_days;
}

/** 除外条件: used RINGO on the previous 所定労働日 — or any day since, a weekend or
 *  this morning included; each of those also means they have seen their list. */
export const seenRecently = (lastSeen: string | null, today: string, cal: Calendar): boolean =>
  lastSeen != null && lastSeen >= previousWorkingDay(today, cal);

// ── Planning ─────────────────────────────────────────────────────────────────

interface OpenItem { kind: ReminderKind; user_id: string; item_id: string; since: string }
interface UserRow  { id: string; full_name: string; last_seen: string | null }

export interface PlannedReminder {
  kind:        ReminderKind;
  user_id:     string;
  user_name:   string;
  open:        number;   // all open items of this kind
  due:         string[]; // item ids owed a reminder today
  oldest_days: number;   // working days the oldest open item has waited
  skipped:     'seen' | null;
}

async function loadSettings(client: pg.PoolClient | typeof pool): Promise<ReminderSettings & { last_run_on: string | null }> {
  const r = await client.query(
    `SELECT to_char(send_time, 'HH24:MI') AS send_time, first_after_days, repeat_every_days,
            to_char(last_run_on, 'YYYY-MM-DD') AS last_run_on
       FROM reminder_settings WHERE id = 1`,
  );
  return r.rows[0] ?? { send_time: '09:00', first_after_days: 2, repeat_every_days: null, last_run_on: null };
}

async function loadOpenItems(client: pg.PoolClient): Promise<OpenItem[]> {
  const r = await client.query(
    `SELECT 'APPROVER' AS kind, s.approver_id AS user_id, s.id AS item_id,
            to_char(s.pending_since AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS since
       FROM approval_steps s
       JOIN applications a ON a.id = s.application_id
      WHERE s.status = 'PENDING' AND s.approver_id IS NOT NULL AND s.pending_since IS NOT NULL
        AND a.status NOT IN ('DRAFT', 'RETURNED', 'REJECTED', 'CANCELLED')
        AND a.archived_at IS NULL AND a.deleted_at IS NULL
     UNION ALL
     /* 未精算 (APPROVED = awaiting settlement input) and 差し戻し (RETURNED, either phase)
        — the 申請履歴 未精算 / 差し戻し buckets together. */
     SELECT 'APPLICANT', a.applicant_id, a.id,
            to_char(a.status_changed_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD')
       FROM applications a
      WHERE a.status IN ('APPROVED', 'RETURNED') AND a.status_changed_at IS NOT NULL
        AND a.archived_at IS NULL AND a.deleted_at IS NULL`,
  );
  return r.rows;
}

/**
 * Who is owed what today. Shared by the job and the admin 対象者プレビュー, so the
 * preview can never disagree with what is actually sent.
 */
export async function planReminders(client: pg.PoolClient, now = new Date()): Promise<{
  today: string; workingDay: boolean; settings: ReminderSettings; plan: PlannedReminder[];
}> {
  const today = toJstYmd(now);
  const settings = await loadSettings(client);
  const items = await loadOpenItems(client);

  const oldest = items.reduce((m, i) => (i.since < m ? i.since : m), today);
  const cal = await loadCalendar(client, addDays(oldest, -70), today);

  const logRows = (await client.query(
    `SELECT kind, user_id, item_id, to_char(last_sent_on, 'YYYY-MM-DD') AS last_sent FROM reminder_log`,
  )).rows as { kind: string; user_id: string; item_id: string; last_sent: string }[];
  const lastSent = new Map(logRows.map((l) => [`${l.kind}:${l.user_id}:${l.item_id}`, l.last_sent]));

  const userIds = [...new Set(items.map((i) => i.user_id))];
  const users = new Map<string, UserRow>(
    userIds.length === 0 ? [] : (await client.query(
      `SELECT id, full_name, to_char(last_seen_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS last_seen
         FROM users WHERE id = ANY($1::uuid[]) AND is_active = TRUE AND deleted_at IS NULL`,
      [userIds],
    )).rows.map((u: UserRow) => [u.id, u]),
  );

  const groups = new Map<string, OpenItem[]>();
  for (const i of items) {
    if (!users.has(i.user_id)) continue; // inactive / deleted users get nothing
    const k = `${i.kind}:${i.user_id}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }

  const plan: PlannedReminder[] = [];
  for (const group of groups.values()) {
    const { kind, user_id } = group[0];
    const u = users.get(user_id)!;
    const due = group
      .filter((i) => isDue(i.since, lastSent.get(`${kind}:${user_id}:${i.item_id}`) ?? null, today, cal, settings))
      .map((i) => i.item_id);
    if (due.length === 0) continue;
    plan.push({
      kind, user_id, user_name: u.full_name,
      open: group.length,
      due,
      oldest_days: Math.max(...group.map((i) => workingDaysAfter(i.since, today, cal))),
      skipped: seenRecently(u.last_seen, today, cal) ? 'seen' : null,
    });
  }
  plan.sort((a, b) => a.kind.localeCompare(b.kind) || b.oldest_days - a.oldest_days);
  return { today, workingDay: isWorkingDay(today, cal), settings, plan };
}

// ── The job ──────────────────────────────────────────────────────────────────

const TEMPLATE: Record<ReminderKind, string> = { APPROVER: 'REMINDER_APPROVER', APPLICANT: 'REMINDER_APPLICANT' };
const LIST_PATH: Record<ReminderKind, string> = { APPROVER: '/approvals', APPLICANT: '/history?status=UNSETTLED' };

export async function runReminders(now = new Date()): Promise<void> {
  const today = toJstYmd(now);
  const client = await pool.connect();
  try {
    /* Claim today atomically: one run per day, across restarts and instances. */
    const claim = await client.query(
      `UPDATE reminder_settings SET last_run_on = $1::date
        WHERE id = 1 AND (last_run_on IS NULL OR last_run_on < $1::date) AND $2::time >= send_time
        RETURNING id`,
      [today, toJstHm(now)],
    );
    if (claim.rowCount === 0) return;

    const { workingDay, plan } = await planReminders(client, now);
    if (!workingDay) { console.info(`[reminders] ${today} is not a 所定労働日 — nothing sent`); return; }

    /* Forget items that are no longer open: a request returned AGAIN later is a new
       wait, and must not be silenced by a reminder about its previous round. */
    await client.query(
      `DELETE FROM reminder_log l
        WHERE NOT EXISTS (SELECT 1 FROM approval_steps s WHERE l.kind = 'APPROVER' AND s.id = l.item_id AND s.status = 'PENDING')
          AND NOT EXISTS (SELECT 1 FROM applications a WHERE l.kind = 'APPLICANT' AND a.id = l.item_id AND a.status IN ('APPROVED', 'RETURNED'))`,
    );

    const tally = { sent: 0, seen: 0, inactive: 0, noChannel: 0, failed: 0 };
    for (const p of plan) {
      if (p.skipped === 'seen') { tally.seen++; continue; }
      const listUrl = `${env.FRONTEND_ORIGIN}${LIST_PATH[p.kind]}`;
      const result = await sendTemplateToUser(TEMPLATE[p.kind], p.user_id, {
        user_name:   p.user_name,
        count:       String(p.open),
        oldest_days: String(p.oldest_days),
        list_url:    listUrl,
        /* Aliases for a template saved through the old かんたん編集, which wrote the
           APPLICATION-event names (button {{app_url}}, 「{{applicant_name}} 様」). Migration 146
           rewrites those templates, but until it has run — or if an old frontend saves one
           again — the button would be dead. Filling the old names too makes that impossible.
           template_name / application_number stay empty: a reminder has no application, and
           the Chat card drops that footer line (isEmailFooterLine). */
        app_url:        listUrl,
        applicant_name: p.user_name,
      });
      if (result === 'sent') {
        tally.sent++;
        await client.query(
          `INSERT INTO reminder_log (kind, user_id, item_id, last_sent_on)
           SELECT $1, $2, unnest($3::uuid[]), $4::date
           ON CONFLICT (kind, user_id, item_id) DO UPDATE SET last_sent_on = EXCLUDED.last_sent_on`,
          [p.kind, p.user_id, p.due, today],
        );
      } else if (result === 'inactive') tally.inactive++;
      else if (result === 'no-channel') tally.noChannel++;
      else tally.failed++;
    }
    console.info(`[reminders] ${today}: sent=${tally.sent} skipped(seen)=${tally.seen} `
      + `inactive=${tally.inactive} no-channel=${tally.noChannel} failed=${tally.failed}`);
  } catch (err) {
    console.error('[reminders] run failed:', err);
  } finally {
    client.release();
  }
}

/** Ticks every 5 minutes; runReminders decides whether today's send time has come.
 *  ponytail: 5-minute granularity — a send time of 09:02 goes out at 09:05. */
export function scheduleReminders(): void {
  cron.schedule('*/5 * * * *', () => { void runReminders(); });
  console.log('[reminders] scheduled (checks every 5 min against 管理者設定の送信時刻)');
}
