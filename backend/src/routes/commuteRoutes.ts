import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { pool, query } from '../config/db';
import { requireAuth } from '../middlewares/authMiddleware';
import { distanceLimiter } from '../middlewares/rateLimit';
import { validateBody } from '../middlewares/validate';
import { getCommuteDistanceKm, getStraightDistanceKm, getStraightPoints, isMapsEnabled, type TravelMode } from '../services/mapsService';
import { inZone, type Zone } from '../services/housingZone';
import { commuteMapUrl } from '../services/mapsUrl';
import { payPeriodRange } from '../services/payPeriod';
import { buildComputeContext } from '../services/computeContext';
import { loadCalendar } from '../services/workingDays';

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
  /* 'STRAIGHT' = 直線距離 (住宅手当's エリア) — ignores mode and tolls. */
  basis:   z.enum(['ROUTE', 'STRAIGHT']).optional(),
  /* 有料道路を利用しない (通勤変更届, migration 139). Ignored unless mode is DRIVE. */
  avoid_tolls: z.boolean().optional(),
  /* 変更後の勤務地 (migration 142) — measure to THAT office. Only a real 勤務地 is
     accepted, so the destination is still always a company office. */
  location_id: z.string().uuid().optional(),
});

// GET /commute/work-locations — id + name of every 勤務地, for the 変更後の勤務地 select
// (and its label on the detail page). Names only: no caps, rates or addresses here.
router.get('/work-locations', async (_req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(`SELECT id, name FROM work_locations ORDER BY sort_order, created_at`);
    res.json(r.rows);
  } catch (err) {
    console.error('[commute] work-locations failed:', err);
    res.status(500).json({ error: '勤務地の取得に失敗しました' });
  }
});

// GET /commute/status — is the lookup available at all?
// The form asks this so it can show the manual-entry note instead of a button that
// would only ever fail. Cheap, no external call.
router.get('/status', (_req: Request, res: Response): void => {
  res.json({ maps_enabled: isMapsEnabled() });
});

/**
 * 住宅手当 エリア地図 for the form's mini map (直線距離 lookups only): the 勤務地's zone in the
 * rule version in effect today, where the home and the office are, and whether the home is
 * inside. Display only — the エリア that is SAVED is decided again in computeContext from
 * the submitted address, never from this answer. null = no map loaded for that 勤務地.
 * `link` only when the zone came from a My Maps URL (an uploaded file has nothing to open).
 */
async function housingZoneView(locationId: string, address: string, officeAddress: string) {
  const r = await query(
    `SELECT h.zone, h.zone_source FROM housing_allowance_rules h
      WHERE h.location_id = $1 AND h.zone IS NOT NULL
        AND h.version_id = (SELECT id FROM commute_rule_versions
                             WHERE effective_from <= CURRENT_DATE ORDER BY effective_from DESC LIMIT 1)`,
    [locationId],
  );
  const zone = r.rows[0]?.zone as Zone | undefined;
  if (!zone) return null;
  const { home, office } = await getStraightPoints(address, officeAddress);   // cached by the call just made
  const src = r.rows[0].zone_source as string | null;
  return {
    polygons: zone.polygons, home, office, inside: inZone(zone, home.lat, home.lng),
    link: src && /^https:\/\//.test(src) ? src : null,
  };
}

router.post('/distance', distanceLimiter, validateBody(distanceSchema), async (req: Request, res: Response): Promise<void> => {
  const { address, mode, avoid_tolls, location_id, basis } = req.body as {
    address: string; mode?: TravelMode; avoid_tolls?: boolean; location_id?: string; basis?: 'ROUTE' | 'STRAIGHT';
  };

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
    /* The destination is a COMPANY office, never a free parameter — a client that
       could name the destination could measure any two addresses it liked on the
       company's Google bill. Default: the applicant's own 勤務地; with location_id
       (変更後の勤務地) that 勤務地 — still only an office from work_locations. */
    const office = location_id
      ? await query(`SELECT id, name, office_address FROM work_locations WHERE id = $1`, [location_id])
      : await query(
        `SELECT w.id, w.name, w.office_address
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

    const result = basis === 'STRAIGHT'
      ? await getStraightDistanceKm(address, officeAddress)
      : await getCommuteDistanceKm(address, officeAddress, mode ?? 'DRIVE', avoid_tolls === true);
    res.json({
      ...result,
      ...(basis === 'STRAIGHT' ? { housing_zone: await housingZoneView(office.rows[0].id as string, address, officeAddress).catch(() => null) } : {}),
      office_name: office.rows[0].name,
      /* 経路地図 for the applicant to check — same builder the stored copy uses. */
      map_url: commuteMapUrl(address, officeAddress, mode ?? 'DRIVE', avoid_tolls === true),
    });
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
    /* Google refusing the KEY is an admin problem, not an applicant one, and the two
       look identical from a generic 502. The commonest cause by far is a key restricted
       to HTTP referrers: this call comes from the server with no Referer header, so
       Google reports 「Requests from referer <empty> are blocked」. A referrer
       restriction can never work server-side — it has to be IP-based or none. Saying so
       turns an afternoon of guessing into one console setting. */
    if (msg.includes('403') || msg.includes('PERMISSION_DENIED') || msg.includes('API key')) {
      console.error('[commute] Google rejected the API key — check its restrictions '
        + '(a server-side key must be IP-restricted or unrestricted, NOT referrer-restricted), '
        + 'and that Routes API is enabled:', msg.slice(0, 300));
      res.status(502).json({
        error: '距離の取得に失敗しました（APIキーの設定をご確認ください）。手入力してください。',
      });
      return;
    }
    console.error('[commute] distance lookup failed:', err);
    res.status(502).json({ error: '距離の取得に失敗しました。手入力してください。' });
  }
});

/**
 * The server-supplied formula variables for a half-filled form — what the write
 * path would compute if this draft were submitted right now.
 *
 * ── WHY THIS REPLACED GET /workdays ──────────────────────────────────────────
 * The old endpoint returned 所定労働日数 and 変更前の日数, and the form set them
 * directly onto their two fields. That could never work, and the reason is worth
 * writing down because it will catch the next person:
 *
 *   `scheduled_work_days` carries `formula: "_scheduled_work_days"`. On the client
 *   that variable does not exist, and evalFormula substitutes a missing variable
 *   with 0 — silently. ComputedNumberDisplay then persists that 0 on every render.
 *   So the fetch set 22 and the next render wrote 0 back over it, forever.
 *
 * The same trap emptied 支給額 (`Math.min(…, _commute_cap)` became `Math.min(x, 0)`)
 * and 通勤手当 (`_commute_allowance`).
 *
 * So the client is handed the CONTEXT, not the answers. Those `_`-prefixed fields
 * are already declared in the schema — 114 and 117 declared them precisely so the
 * whitelist would not strip them — which means seeding them makes every existing
 * formula evaluate on the client exactly as it does on the server, with no
 * per-field special case and no schema change.
 *
 * Built by buildComputeContext ITSELF, the same function all seven write paths
 * call. The preview cannot drift from the record because it is the same code.
 *
 * POST because the body is the draft's form data: whatever buildComputeContext
 * reads by name (today `change_date` and `home_distance`) is already in it, so
 * adding a third input to the context does not need this route changed.
 *
 * Nothing is persisted, and nothing here is authority — the server recomputes on
 * submit and the context overwrites client values regardless, so a tampered
 * response only misleads the person who tampered with it.
 */
router.post('/context', async (req: Request, res: Response): Promise<void> => {
  const data = (req.body && typeof req.body === 'object' && !Array.isArray(req.body))
    ? req.body as Record<string, unknown>
    : {};

  const client = await pool.connect();
  try {
    const ctx = await buildComputeContext(client, req.user!.id, data);
    /* _calendar is a Map and a Set — it would serialise to `{}` and it is not a
       formula variable anyway. Only the numbers go to the client. */
    const { _calendar, _daily_rates, ...numbers } = ctx;
    void _calendar; void _daily_rates;
    const range = payPeriodRange(data.change_date);
    res.json({ ...numbers, period_start: range?.start ?? null, period_end: range?.end ?? null });
  } catch (err) {
    console.error('[commute] context failed:', err);
    res.status(500).json({ error: '自動計算値の取得に失敗しました' });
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
