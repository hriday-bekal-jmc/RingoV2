import { Router, Request, Response } from 'express';
import fs from 'fs/promises';
import path from 'path';
import { pool } from '../../config/db';
import { invalidateNotificationCache } from '../../services/notificationCache';
import { invalidateAdminReferenceCache } from '../../services/adminReferenceCache';
import { planReminders } from '../../services/reminders';

const router = Router();

const VALID_EVENT_TYPES = new Set([
  'APP_SUBMITTED', 'APP_APPROVED', 'APP_RETURNED', 'APP_REJECTED',
  'SETTLEMENT_SUBMITTED', 'SETTLEMENT_APPROVED', 'STEP_ACTION_REQUIRED',
  'SETTLEMENT_AMOUNT_ADJUSTED',
  // 未処理リマインド (migration 138, services/reminders.ts)
  'REMINDER_APPROVER', 'REMINDER_APPLICANT',
]);

const NOTIFY_VARS_PATH = path.resolve(__dirname, '../../../../frontend/src/config/notificationVars.overrides.json');

// ─── Notification Templates ───────────────────────────────────────────────────

router.get('/notification-templates', async (_req: Request, res: Response): Promise<void> => {
  try {
    const r = await pool.query(
      `SELECT event_type, subject, body_html, is_active, updated_at
       FROM notification_templates ORDER BY event_type`,
    );
    res.json(r.rows);
  } catch (err) {
    console.error('[admin] notification-templates fetch failed:', err);
    res.status(500).json({ error: 'テンプレートの取得に失敗しました' });
  }
});

router.patch('/notification-templates/:eventType', async (req: Request, res: Response): Promise<void> => {
  const eventType = String(req.params.eventType);
  if (!VALID_EVENT_TYPES.has(eventType)) {
    res.status(400).json({ error: '無効なイベントタイプです' });
    return;
  }

  const { subject, body_html, is_active } = req.body as {
    subject?: string; body_html?: string; is_active?: boolean;
  };

  if (subject !== undefined && typeof subject !== 'string') {
    res.status(400).json({ error: 'subject must be a string' }); return;
  }
  if (body_html !== undefined && typeof body_html !== 'string') {
    res.status(400).json({ error: 'body_html must be a string' }); return;
  }
  if (is_active !== undefined && typeof is_active !== 'boolean') {
    res.status(400).json({ error: 'is_active must be a boolean' }); return;
  }

  try {
    const r = await pool.query(
      `INSERT INTO notification_templates (event_type, subject, body_html, is_active, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (event_type) DO UPDATE
         SET subject    = COALESCE($2, notification_templates.subject),
             body_html  = COALESCE($3, notification_templates.body_html),
             is_active  = COALESCE($4, notification_templates.is_active),
             updated_at = NOW()
       RETURNING event_type, subject, body_html, is_active, updated_at`,
      [eventType, subject ?? null, body_html ?? null, is_active ?? null],
    );

    invalidateNotificationCache(eventType);
    void invalidateAdminReferenceCache('notifications');
    res.json(r.rows[0]);
  } catch (err) {
    console.error('[admin] notification-template update failed:', err);
    res.status(500).json({ error: 'テンプレートの更新に失敗しました' });
  }
});

// ─── Notify var defs ──────────────────────────────────────────────────────────

router.get('/notify-var-defs', async (_req: Request, res: Response) => {
  try {
    const raw = await fs.readFile(NOTIFY_VARS_PATH, 'utf8');
    const parsed = JSON.parse(raw) as { vars?: unknown[] };
    res.json({ vars: Array.isArray(parsed.vars) ? parsed.vars : [] });
  } catch {
    res.json({ vars: [] }); // file missing → empty overrides, frontend uses hardcoded
  }
});

// ─── 未処理リマインド settings (services/reminders.ts) ────────────────────────

router.get('/reminder-settings', async (_req: Request, res: Response): Promise<void> => {
  try {
    const r = await pool.query(
      `SELECT to_char(send_time, 'HH24:MI') AS send_time, first_after_days, repeat_every_days,
              to_char(last_run_on, 'YYYY-MM-DD') AS last_run_on, updated_at
         FROM reminder_settings WHERE id = 1`,
    );
    res.json(r.rows[0] ?? null);
  } catch (err) {
    console.error('[admin] reminder-settings fetch failed:', err);
    res.status(500).json({ error: 'リマインド設定の取得に失敗しました' });
  }
});

router.put('/reminder-settings', async (req: Request, res: Response): Promise<void> => {
  const { send_time, first_after_days, repeat_every_days } = req.body as Record<string, unknown>;
  const days = (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 30;
  if (typeof send_time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(send_time)) {
    res.status(400).json({ error: '送信時刻は HH:MM で指定してください' }); return;
  }
  if (!days(first_after_days)) {
    res.status(400).json({ error: '初回通知は 1〜30 営業日で指定してください' }); return;
  }
  if (repeat_every_days !== null && !days(repeat_every_days)) {
    res.status(400).json({ error: '再通知は「しない」または 1〜30 営業日で指定してください' }); return;
  }
  try {
    await pool.query(
      `UPDATE reminder_settings
          SET send_time = $1::time, first_after_days = $2, repeat_every_days = $3,
              updated_at = NOW(), updated_by = $4
        WHERE id = 1`,
      [send_time, first_after_days, repeat_every_days, req.user!.id],
    );
    await pool.query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, 'REMINDER_SETTINGS_UPDATED', 'reminder_settings', NULL, $2::jsonb)`,
      [req.user!.id, JSON.stringify({ send_time, first_after_days, repeat_every_days })],
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[admin] reminder-settings save failed:', err);
    res.status(500).json({ error: 'リマインド設定の保存に失敗しました' });
  }
});

/** 対象者プレビュー — exactly what today's run would do, without sending. */
router.get('/reminders/preview', async (_req: Request, res: Response): Promise<void> => {
  const client = await pool.connect();
  try {
    res.json(await planReminders(client));
  } catch (err) {
    console.error('[admin] reminders preview failed:', err);
    res.status(500).json({ error: 'プレビューの取得に失敗しました' });
  } finally {
    client.release();
  }
});

export default router;
