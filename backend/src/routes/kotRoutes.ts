import { Router, Request, Response } from 'express';
import { query } from '../config/db';
import { requireAuth } from '../middlewares/authMiddleware';
import { assertCanReadApp } from '../middlewares/authz';
import { kotLimiter } from '../middlewares/rateLimit';
import { isKotEnabled, fetchKotForDates } from '../services/kotService';
import { claimedIntervals } from '../services/claimDates';

/**
 * KOT（King of Time）勤怠の取得 — on demand, for one application.
 *
 * 申請後、承認者が情報を取得する: the approver pulls what the attendance system knows
 * about the applicant's claimed days, and reads it beside the claim. Nothing is stored
 * and nothing is judged — KOT stays the system of record and the human decides.
 *
 * ── AUTHORITY ────────────────────────────────────────────────────────────────
 * `assertCanReadApp` and nothing else. CLAUDE.md: one authority gate, never a second.
 * It admits the applicant as well as the approvers, which is correct — that is their
 * own attendance record, and they can already see it in KOT itself.
 *
 * The BUTTON is only rendered for an approver; that is presentation, not authority.
 */
const router = Router();
router.use(requireAuth);

/**
 * GET /api/kot/status — is the integration available at all?
 *
 * The approval panel asks this so it can omit the card entirely rather than render a
 * button that could only ever fail. Cheap, no external call. Mirrors
 * commuteRoutes' /status.
 */
router.get('/status', (_req: Request, res: Response): void => {
  res.json({ kot_enabled: isKotEnabled() });
});

/**
 * GET /api/kot/application/:id — KOT's records for the days this application claims.
 *
 * The dates come from `claimedIntervals`, the same resolver the duplicate check uses,
 * merging 稟議 and 精算 — so "which days does this application claim" has exactly one
 * implementation and the two features can never disagree about it.
 */
router.get('/application/:id', kotLimiter, async (req: Request, res: Response): Promise<void> => {
  if (!isKotEnabled()) {
    res.status(503).json({ error: 'KOT連携は設定されていません。' });
    return;
  }

  try {
    await assertCanReadApp(req.user!, String(req.params.id));

    const appRes = await query(
      `SELECT a.form_data, a.settlement_data, t.component_type,
              u.full_name AS applicant_name, u.kot_employee_code,
              COALESCE(v.schema_definition, t.schema_definition) AS schema_definition,
              COALESCE(v.settlement_schema, t.settlement_schema) AS settlement_schema
         FROM applications a
         JOIN form_templates t ON t.id = a.template_id
         JOIN users u          ON u.id = a.applicant_id
         LEFT JOIN form_template_versions v ON v.id = a.template_version_id
        WHERE a.id = $1`,
      [req.params.id],
    );
    if (appRes.rows.length === 0) {
      res.status(404).json({ error: '申請が見つかりません' });
      return;
    }
    const app = appRes.rows[0] as {
      form_data: Record<string, unknown> | null;
      settlement_data: Record<string, unknown> | null;
      component_type: string | null;
      applicant_name: string;
      kot_employee_code: string | null;
      schema_definition: { fields?: unknown[] } | null;
      settlement_schema: { fields?: unknown[] } | null;
    };

    /* Not an error: an admin simply has not linked this person yet. Say which person,
       so the fix is one click away rather than a hunt through the user list. */
    if (!app.kot_employee_code) {
      res.status(409).json({
        error: `${app.applicant_name} さんのKOT従業員コードが未設定です。管理者パネルで設定してください。`,
        reason: 'NOT_MAPPED',
      });
      return;
    }

    /* The version-locked schema, so an old application is read by the schema it was
       submitted under — the same rule the duplicate check follows. */
    const intervals = [
      ...claimedIntervals(app.schema_definition?.fields as never, app.form_data, app.component_type),
      ...claimedIntervals(app.settlement_schema?.fields as never, app.settlement_data, app.component_type),
    ];
    if (intervals.length === 0) {
      res.status(409).json({
        error: 'この申請には対象日が設定されていないため、勤怠を取得できません。',
        reason: 'NO_DATES',
      });
      return;
    }

    const result = await fetchKotForDates(app.kot_employee_code, intervals);
    res.json(result);
  } catch (err) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }

    /* The service throws English sentinels; Japanese is produced here. That is the
       house split — see fileRoutes' OCR endpoint and commuteRoutes' distance. */
    switch (e.message) {
      case 'KOT_DISABLED':
        res.status(503).json({ error: 'KOT連携は設定されていません。' });
        return;
      case 'KOT_RATE_LIMIT':
        res.status(429).json({
          error: 'KOT側のリクエスト上限に達しました。しばらく待ってから再度お試しください。',
        });
        return;
      case 'KOT_DATE_OUT_OF_RANGE':
        res.status(422).json({
          error: 'KOTが保持している期間（3年前〜1年後）外の日付のため取得できません。',
        });
        return;
      case 'KOT_EMPLOYEE_NOT_FOUND':
        res.status(409).json({
          error: 'KOTにこの従業員コードが見つかりません。管理者パネルで確認してください。',
          reason: 'NOT_MAPPED',
        });
        return;
      default:
        if (e.message === 'The operation was aborted.' || (err as Error).name === 'AbortError') {
          res.status(504).json({ error: 'KOTへの接続がタイムアウトしました。' });
          return;
        }
        console.error('[kot] fetch failed:', e.message);
        res.status(502).json({ error: '勤怠の取得に失敗しました。' });
    }
  }
});

export default router;
