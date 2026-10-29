/* ===========================================================================
   138: 未処理リマインド — 承認待ち・確認待ち / 未精算・差し戻し

   From the spec sheet (通知機能の変更):
     承認者: 承認待ち or 確認待ち ≥1件, waited 2 所定労働日, and NOT in RINGO on the
             previous 所定労働日 → 「未処理の承認待ちまたは確認待ちがあります」
     申請者: 未精算 or 差し戻し ≥1件, same rules → 「未処理の未精算または差し戻しがあります」
   Send time and 再通知 are set by an admin (管理者パネル → 通知 → リマインド設定).
   The job itself is services/reminders.ts.

   ── WHAT THIS ADDS ───────────────────────────────────────────────────────
   1. approval_steps.pending_since — when a step became 承認待ち. Stamped by a TRIGGER,
      not by app code: steps turn PENDING on submit, approve, return, resubmit and bulk
      paths, and a trigger is the one place none of them can forget.
   2. applications.status_changed_at — when an application entered its current status
      (未精算 = APPROVED, 差し戻し = RETURNED). Same trigger approach.
   3. users.last_seen_at — the last day the user used RINGO (authMiddleware, at most one
      write per user per day).
   4. reminder_settings — one row, admin-edited.
   5. reminder_log — per item, so 「一度だけ」 and 「N営業日ごと」 are both exact.
   6. Two notification_templates, seeded INACTIVE: deploying must not start mailing
      everyone with an old backlog. An admin checks 対象者プレビュー, then turns them on.

   Idempotent and re-runnable. Paste-safe: block comments only, no backslash
   meta-commands. Dollar-quoted bodies are single-line-safe.
   =========================================================================== */

BEGIN;

/* ── 1. approval_steps.pending_since ──────────────────────────────────────── */
ALTER TABLE approval_steps ADD COLUMN IF NOT EXISTS pending_since TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION ringo_stamp_pending_since() RETURNS trigger AS $fn$
BEGIN
  IF NEW.status = 'PENDING' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'PENDING') THEN
    NEW.pending_since := NOW();
  END IF;
  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_steps_pending_since ON approval_steps;
CREATE TRIGGER trg_steps_pending_since
  BEFORE INSERT OR UPDATE OF status ON approval_steps
  FOR EACH ROW EXECUTE FUNCTION ringo_stamp_pending_since();

/* Backfill the steps already waiting: the moment the previous step in the same
   application / stage / round was acted on, else when the stage was submitted. */
UPDATE approval_steps s
   SET pending_since = COALESCE(
         (SELECT MAX(p.acted_at) FROM approval_steps p
           WHERE p.application_id = s.application_id
             AND p.stage = s.stage
             AND p.step_order / 100 = s.step_order / 100
             AND p.step_order < s.step_order
             AND p.acted_at IS NOT NULL),
         CASE WHEN s.stage = 'SETTLEMENT' THEN a.settlement_submitted_at END,
         a.submitted_at, s.created_at, NOW())
  FROM applications a
 WHERE a.id = s.application_id
   AND s.status = 'PENDING'
   AND s.pending_since IS NULL;

/* ── 2. applications.status_changed_at ────────────────────────────────────── */
ALTER TABLE applications ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION ringo_stamp_status_changed_at() RETURNS trigger AS $fn$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
    NEW.status_changed_at := NOW();
  END IF;
  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_apps_status_changed_at ON applications;
CREATE TRIGGER trg_apps_status_changed_at
  BEFORE INSERT OR UPDATE OF status ON applications
  FOR EACH ROW EXECUTE FUNCTION ringo_stamp_status_changed_at();

/* Backfill: the last step action is when 承認済 / 差し戻し happened. */
UPDATE applications a
   SET status_changed_at = COALESCE(
         (SELECT MAX(s.acted_at) FROM approval_steps s WHERE s.application_id = a.id),
         a.updated_at, a.created_at, NOW())
 WHERE a.status_changed_at IS NULL;

/* ── 3. users.last_seen_at ───────────────────────────────────────────────── */
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;

/* ── 4. reminder_settings ────────────────────────────────────────────────── */
CREATE TABLE IF NOT EXISTS reminder_settings (
  id                SMALLINT    PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  send_time         TIME        NOT NULL DEFAULT '09:00',
  first_after_days  SMALLINT    NOT NULL DEFAULT 2
                                CHECK (first_after_days BETWEEN 1 AND 30),
  /* NULL = 再通知しない; 1 = 毎営業日; N = N営業日ごと */
  repeat_every_days SMALLINT    CHECK (repeat_every_days IS NULL OR repeat_every_days BETWEEN 1 AND 30),
  last_run_on       DATE,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by        UUID        REFERENCES users(id) ON DELETE SET NULL
);
INSERT INTO reminder_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

/* ── 5. reminder_log ─────────────────────────────────────────────────────── */
CREATE TABLE IF NOT EXISTS reminder_log (
  kind         TEXT NOT NULL CHECK (kind IN ('APPROVER', 'APPLICANT')),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id      UUID NOT NULL,
  last_sent_on DATE NOT NULL,
  PRIMARY KEY (kind, user_id, item_id)
);

/* ── 6. Templates (inactive until an admin turns them on) ─────────────────── */
INSERT INTO notification_templates (event_type, subject, body_html, is_active) VALUES
(
  'REMINDER_APPROVER',
  '【RINGO】未処理の承認待ちまたは確認待ちがあります（{{count}}件）',
  $HTML$<!DOCTYPE html>
<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#f7f3ef;font-family:'Helvetica Neue',Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f7f3ef;padding:40px 16px;">
<tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.07);">
  <tr><td style="background:#b83227;padding:24px 32px;">
    <p style="margin:0;color:#ffffff;font-size:22px;font-weight:700;">🍎 RINGO</p>
    <p style="margin:4px 0 0;color:#f5c5bc;font-size:12px;">稟議・精算管理システム</p>
  </td></tr>
  <tr><td style="padding:32px;">
    <p style="margin:0 0 8px;font-size:18px;font-weight:700;color:#2d2d2d;">⏰ 未処理の承認待ちまたは確認待ちがあります</p>
    <p style="margin:0 0 24px;font-size:14px;color:#6b6b6b;">{{user_name}} さん、あなたの対応を待っている申請が <strong>{{count}}件</strong> あります（{{oldest_days}}営業日以上お待ちのものを含みます）。</p>
    <a href="{{list_url}}" style="display:inline-block;background:#b83227;color:#ffffff;text-decoration:none;padding:12px 28px;border-radius:8px;font-size:14px;font-weight:600;">承認一覧を開く →</a>
  </td></tr>
  <tr><td style="background:#f7f3ef;padding:16px 32px;border-top:1px solid #ede8e3;">
    <p style="margin:0;color:#b0a89e;font-size:11px;">このメールはRINGOシステムから自動送信されています。</p>
  </td></tr>
</table>
</td></tr></table>
</body></html>$HTML$,
  FALSE
),
(
  'REMINDER_APPLICANT',
  '【RINGO】未処理の未精算または差し戻しがあります（{{count}}件）',
  $HTML$<!DOCTYPE html>
<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#f7f3ef;font-family:'Helvetica Neue',Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f7f3ef;padding:40px 16px;">
<tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.07);">
  <tr><td style="background:#b83227;padding:24px 32px;">
    <p style="margin:0;color:#ffffff;font-size:22px;font-weight:700;">🍎 RINGO</p>
    <p style="margin:4px 0 0;color:#f5c5bc;font-size:12px;">稟議・精算管理システム</p>
  </td></tr>
  <tr><td style="padding:32px;">
    <p style="margin:0 0 8px;font-size:18px;font-weight:700;color:#2d2d2d;">⏰ 未処理の未精算または差し戻しがあります</p>
    <p style="margin:0 0 24px;font-size:14px;color:#6b6b6b;">{{user_name}} さん、対応が必要な申請が <strong>{{count}}件</strong> あります（精算の入力、または差し戻された申請の修正・再申請）。</p>
    <a href="{{list_url}}" style="display:inline-block;background:#b83227;color:#ffffff;text-decoration:none;padding:12px 28px;border-radius:8px;font-size:14px;font-weight:600;">申請履歴を開く →</a>
  </td></tr>
  <tr><td style="background:#f7f3ef;padding:16px 32px;border-top:1px solid #ede8e3;">
    <p style="margin:0;color:#b0a89e;font-size:11px;">このメールはRINGOシステムから自動送信されています。</p>
  </td></tr>
</table>
</td></tr></table>
</body></html>$HTML$,
  FALSE
)
ON CONFLICT (event_type) DO NOTHING;

COMMIT;
