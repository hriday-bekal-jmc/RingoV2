import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { pool, query } from '../config/db';
import { requireAuth } from '../middlewares/authMiddleware';
import { distanceLimiter } from '../middlewares/rateLimit';
import { validateBody } from '../middlewares/validate';
import { getCommuteDistanceKm, isMapsEnabled, type TravelMode } from '../services/mapsService';
import { payPeriodRange } from '../services/payPeriod';
import { countWorkingDays, countWorkingDaysBefore, loadCalendar } from '../services/workingDays';

const router = Router();
router.use(requireAuth);

/**
 * 通勤距離の自動計算.
 *
 * The address arrives in the BODY, never a query string: server.ts's morgan
 * sanitiser scrubs only URLs, so an address in a query string would be written to
 * the access log in clear.
 *
 * Nothing here persists the address. It is used for one lookup and dropped; the
 * only thing stored is the resulting number, in the application's own form_data —
 * the same place 住所変更届 already keeps an address, and not a new standing column
 * on `users`.
 */
const distanceSchema = z.object({
  address: z.string().trim().min(1).max(500),
  mode:    z.enum(['WALK', 'BICYCLE', 'DRIVE']).optional(),
});

// GET /commute/status — is the lookup available at all?
// The form asks this so it can show the manual-entry note instead of a button that
// would only ever fail. Cheap, no external call.
router.get('/status', (_req: Request, res: Response): void => {
  res.json({ maps_enabled: isMapsEnabled() });
});

router.post('/distance', distanceLimiter, validateBody(distanceSchema), async (req: Request, res: Response): Promise<void> => {
  const { address, mode } = req.body as { address: string; mode?: TravelMode };

  if (!isMapsEnabled()) {
    /* 503, not 500: the server is fine, the feature is switched off. The message is
       what the applicant sees, so it says what to do rather than what is missing. */
    res.status(503).json({
      error: '距離の自動取得は現在利用できません。通勤距離を手入力してください。',
      maps_enabled: false,
    });
    return;
  }

  try {
    /* The destination is the applicant's OWN 勤務地 office, not a parameter — a
       client that could name the destination could measure any two addresses it
       liked on the company's Google bill. */
    const office = await query(
      `SELECT w.name, w.office_address
         FROM users u JOIN work_locations w ON w.id = u.work_location_id
        WHERE u.id = $1`,
      [req.user!.id],
    );
    const officeAddress = office.rows[0]?.office_address as string | null | undefined;
    if (!officeAddress) {
      res.status(422).json({
        error: '勤務地の会社所在地が未設定のため距離を取得できません。管理者にご連絡ください。',
      });
      return;
    }

    const result = await getCommuteDistanceKm(address, officeAddress, mode ?? 'DRIVE');
    res.json({ ...result, office_name: office.rows[0].name });
  } catch (err) {
    const msg = (err as Error).message ?? '';
    if (msg === 'NO_ROUTE') {
      res.status(422).json({ error: '経路が見つかりませんでした。住所をご確認ください。' });
      return;
    }
    if ((err as Error).name === 'AbortError') {
      res.status(504).json({ error: '距離の取得がタイムアウトしました。手入力してください。' });
      return;
    }
    console.error('[commute] distance lookup failed:', err);
    res.status(502).json({ error: '距離の取得に失敗しました。手入力してください。' });
  }
});

/**
 * 所定労働日数 / 変更前の日数 for a 変更日 — the live preview of what the server will
 * compute on submit.
 *
 * These two fields became `computed` in migration 117, so without this the form
 * would show 0 until the application was saved. The numbers are DIVISORS in 支給額,
 * so an applicant watching them sit at 0 while filling the form in would reasonably
 * conclude it was broken.
 *
 * The same functions the write path uses, so the preview and the record cannot
 * disagree — the server still recomputes on submit and that value is the record.
 */
router.get('/workdays', async (req: Request, res: Response): Promise<void> => {
  const changeDate = typeof req.query.date === 'string' ? req.query.date : '';
  const range = payPeriodRange(changeDate);
  if (!range) { res.json({ scheduled_work_days: 0, days_before_change: 0 }); return; }

  const client = await pool.connect();
  try {
    const cal = await loadCalendar(client, range.start, range.end);
    res.json({
      scheduled_work_days: countWorkingDays(range.start, range.end, cal),
      days_before_change:  countWorkingDaysBefore(range.start, changeDate, cal),
      period_start: range.start,
      period_end:   range.end,
    });
  } catch (err) {
    console.error('[commute] workdays failed:', err);
    res.status(500).json({ error: '所定労働日数の取得に失敗しました' });
  } finally {
    client.release();
  }
});

/**
 * The 会社休日 rows in a span — the calendar the live 日数 preview counts against.
 *
 * `date_diff_excludes` is resolved server-side on every write, so this endpoint has
 * no authority over anything; it exists so the number on screen matches the number
 * that will be stored instead of sitting at the 暦日 figure until submit.
 *
 * Not the admin list: that one is admin-only and unbounded, and an applicant filling
 * in 休暇申請 has no business reading the whole table to count four days. Any
 * authenticated user may read a bounded span, which is what a form needs and all it
 * needs. Holidays are not personal data.
 *
 * Sent as entries rather than an object so the client builds a Map directly, and so
 * a date key can never collide with something in Object.prototype.
 */
router.get('/calendar', async (req: Request, res: Response): Promise<void> => {
  const from = typeof req.query.from === 'string' ? req.query.from : '';
  const to   = typeof req.query.to   === 'string' ? req.query.to   : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) {
    res.status(400).json({ error: '期間が不正です' });
    return;
  }

  const client = await pool.connect();
  try {
    const cal = await loadCalendar(client, from, to);
    res.json({ holidays: Array.from(cal.holidays), workdays: Array.from(cal.workdays) });
  } catch (err) {
    console.error('[commute] calendar failed:', err);
    res.status(500).json({ error: 'カレンダーの取得に失敗しました' });
  } finally {
    client.release();
  }
});

export default router;
