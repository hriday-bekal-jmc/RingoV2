import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { query, withTransaction } from '../../config/db';
import { getJsonCache, setJsonCache } from '../../services/cache';
import { validateBody } from '../../middlewares/validate';
import {
  ADMIN_REF_CACHE_TTL_SEC,
  adminRefCacheKey,
  invalidateAdminReferenceCache,
} from '../../services/adminReferenceCache';
import {
  createWorkLocationSchema, type CreateWorkLocationBody,
  updateWorkLocationSchema, type UpdateWorkLocationBody,
  upsertBandSchema,         type UpsertBandBody,
  createHolidaySchema,      type CreateHolidayBody,
} from '../../schemas/adminSchemas';
import { runHolidaySync, getHolidaySyncStatus } from '../../services/holidaySync';
import type pg from 'pg';

const router = Router();

// ─── 勤務地 と 距離別通勤手当 ──────────────────────────────────────────────────
// Modelled on rolesRouter / departmentsRouter: the admin types a NAME, the code is
// generated, and a location cannot be deleted while anyone still works there.
//
// Two tables, because 支給上限額 and the 45km band hold the same number today but
// govern different calculations — the cap limits 定期代 proration for 公共交通機関
// commuters, the bands pay 徒歩・自転車・車 commuters. See migration 113.
//
// No middleware here: adminRoutes applies requireAuth + requireAdmin +
// mutationLimiter once for every sub-router.

const CACHE = 'commute';

/** Opaque internal code — the admin only ever types the label. Same reasoning as
 *  generateRoleCode(): nothing in the app displays this value. */
function generateLocationCode(): string {
  return `LOC_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

// GET /work-locations — locations with their bands and a live user count.
router.get('/work-locations', async (_req: Request, res: Response): Promise<void> => {
  try {
    const cacheKey = adminRefCacheKey(CACHE);
    const cached = await getJsonCache<unknown[]>(cacheKey);
    if (cached) { res.json(cached); return; }

    /* Bands nested per location so the admin page and the user picker read one
       payload — it is a handful of rows, and two round trips to render one screen
       is the thing the reference cache exists to avoid. */
    const result = await query(
      `SELECT w.id, w.code, w.name, w.office_address, w.cap_yen::int AS cap_yen, w.sort_order,
              (SELECT COUNT(*)::int FROM users u
                WHERE u.work_location_id = w.id AND u.deleted_at IS NULL) AS user_count,
              COALESCE((
                SELECT json_agg(json_build_object(
                         'id',         b.id,
                         'min_km',     b.min_km::float8,
                         'max_km',     b.max_km::float8,
                         'amount_yen', b.amount_yen::int
                       ) ORDER BY b.min_km)
                  FROM commute_allowance_bands b WHERE b.location_id = w.id
              ), '[]'::json) AS bands
         FROM work_locations w
        ORDER BY w.sort_order, w.created_at`,
    );
    void setJsonCache(cacheKey, result.rows, ADMIN_REF_CACHE_TTL_SEC);
    res.json(result.rows);
  } catch (err) {
    console.error('[admin] work-locations list failed:', err);
    res.status(500).json({ error: '勤務地一覧の取得に失敗しました' });
  }
});

router.post('/work-locations', validateBody(createWorkLocationSchema), async (req: Request, res: Response): Promise<void> => {
  const { name, office_address, cap_yen } = req.body as CreateWorkLocationBody;
  try {
    const row = await withTransaction(async (client: pg.PoolClient) => {
      const r = await client.query(
        `INSERT INTO work_locations (code, name, office_address, cap_yen, sort_order)
         VALUES ($1, $2, $3, $4,
                 COALESCE((SELECT MAX(sort_order) + 1 FROM work_locations), 1))
         RETURNING id, code, name, office_address, cap_yen::int AS cap_yen, sort_order`,
        [generateLocationCode(), name, office_address ?? null, cap_yen ?? 0],
      );
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'WORK_LOCATION_CREATE', 'work_location', $2, $3::jsonb)`,
        [req.user!.id, r.rows[0].id, JSON.stringify({ name, cap_yen: cap_yen ?? 0 })],
      );
      return r.rows[0];
    });
    void invalidateAdminReferenceCache(CACHE);
    res.status(201).json(row);
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      res.status(409).json({ error: 'その勤務地名はすでに登録されています' }); return;
    }
    console.error('[admin] work-location create failed:', err);
    res.status(500).json({ error: '勤務地の作成に失敗しました' });
  }
});

router.patch('/work-locations/:id', validateBody(updateWorkLocationSchema), async (req: Request, res: Response): Promise<void> => {
  const body = req.body as UpdateWorkLocationBody;
  const sets: string[] = [];
  const params: unknown[] = [];
  /* Only what was actually sent, so a PATCH that renames a place cannot blank its
     address or zero its cap by omission — the same guard usersRouter uses for 日当. */
  if (body.name !== undefined)           { params.push(body.name);                 sets.push(`name=$${params.length}`); }
  if (body.office_address !== undefined) { params.push(body.office_address ?? null); sets.push(`office_address=$${params.length}`); }
  if (body.cap_yen !== undefined)        { params.push(body.cap_yen);              sets.push(`cap_yen=$${params.length}`); }
  if (sets.length === 0) { res.status(400).json({ error: '更新する項目がありません' }); return; }

  params.push(req.params.id);
  try {
    const r = await withTransaction(async (client: pg.PoolClient) => {
      const upd = await client.query(
        `UPDATE work_locations SET ${sets.join(', ')}, updated_at = NOW()
          WHERE id = $${params.length}
          RETURNING id, code, name, office_address, cap_yen::int AS cap_yen, sort_order`,
        params,
      );
      if (upd.rows.length === 0) return null;
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'WORK_LOCATION_UPDATE', 'work_location', $2, $3::jsonb)`,
        [req.user!.id, req.params.id, JSON.stringify(body)],
      );
      return upd.rows[0];
    });
    if (!r) { res.status(404).json({ error: '勤務地が見つかりません' }); return; }
    void invalidateAdminReferenceCache(CACHE);
    res.json(r);
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      res.status(409).json({ error: 'その勤務地名はすでに登録されています' }); return;
    }
    console.error('[admin] work-location update failed:', err);
    res.status(500).json({ error: '勤務地の更新に失敗しました' });
  }
});

router.delete('/work-locations/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    /* Refuse while anyone still works there. users.work_location_id is ON DELETE
       SET NULL, so deleting would not error — it would quietly un-assign people and
       drop them to a 0 cap. The bands go with it (ON DELETE CASCADE), which is
       correct: a rate for a place that no longer exists is not history worth keeping. */
    const inUse = await query(
      `SELECT COUNT(*)::int AS n FROM users WHERE work_location_id = $1 AND deleted_at IS NULL`,
      [req.params.id],
    );
    const n = inUse.rows[0].n as number;
    if (n > 0) {
      res.status(409).json({ error: `この勤務地には${n}名が登録されているため削除できません` });
      return;
    }
    const r = await withTransaction(async (client: pg.PoolClient) => {
      const del = await client.query(`DELETE FROM work_locations WHERE id = $1 RETURNING name`, [req.params.id]);
      if (del.rows.length === 0) return null;
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'WORK_LOCATION_DELETE', 'work_location', $2, $3::jsonb)`,
        [req.user!.id, req.params.id, JSON.stringify({ name: del.rows[0].name })],
      );
      return del.rows[0];
    });
    if (!r) { res.status(404).json({ error: '勤務地が見つかりません' }); return; }
    void invalidateAdminReferenceCache(CACHE);
    res.json({ message: '勤務地を削除しました' });
  } catch (err) {
    console.error('[admin] work-location delete failed:', err);
    res.status(500).json({ error: '勤務地の削除に失敗しました' });
  }
});

// ─── Bands ────────────────────────────────────────────────────────────────────

router.post('/work-locations/:id/bands', validateBody(upsertBandSchema), async (req: Request, res: Response): Promise<void> => {
  const { min_km, max_km, amount_yen } = req.body as UpsertBandBody;
  try {
    /* Upsert on (location_id, min_km): editing a band's amount and creating one are
       the same action from the UI's point of view, and the unique key is what stops
       two bands claiming the same start. */
    const r = await query(
      `INSERT INTO commute_allowance_bands (location_id, min_km, max_km, amount_yen)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (location_id, min_km)
       DO UPDATE SET max_km = EXCLUDED.max_km, amount_yen = EXCLUDED.amount_yen
       RETURNING id, min_km::float8 AS min_km, max_km::float8 AS max_km, amount_yen::int AS amount_yen`,
      [req.params.id, min_km, max_km ?? null, amount_yen],
    );
    void invalidateAdminReferenceCache(CACHE);
    res.status(201).json(r.rows[0]);
  } catch (err) {
    if ((err as { code?: string }).code === '23503') {
      res.status(404).json({ error: '勤務地が見つかりません' }); return;
    }
    console.error('[admin] band upsert failed:', err);
    res.status(500).json({ error: '通勤手当の保存に失敗しました' });
  }
});

/* ── Band ROWS ───────────────────────────────────────────────────────────────
   The 距離区分 are a shared scale: every 勤務地 uses the same six boundaries and
   only the AMOUNTS differ — which is exactly how the spec sheet is drawn. So the
   admin grid edits a ROW (a distance range) across all locations at once, and
   these three endpoints keep that atomic. Doing it as N per-location calls from
   the browser would leave the scale ragged if one failed halfway. */

// POST /bands/row — add the same new 区分 to every location, at 0 yen.
router.post('/bands/row', async (req: Request, res: Response): Promise<void> => {
  const { min_km, max_km } = req.body as { min_km?: number; max_km?: number | null };
  if (typeof min_km !== 'number' || min_km < 0) {
    res.status(400).json({ error: '下限距離が不正です' }); return;
  }
  if (max_km != null && (typeof max_km !== 'number' || max_km <= min_km)) {
    res.status(400).json({ error: '上限距離は下限距離より大きい必要があります' }); return;
  }
  try {
    await withTransaction(async (client: pg.PoolClient) => {
      await client.query(
        `INSERT INTO commute_allowance_bands (location_id, min_km, max_km, amount_yen)
         SELECT id, $1, $2, 0 FROM work_locations
         ON CONFLICT (location_id, min_km) DO NOTHING`,
        [min_km, max_km ?? null],
      );
    });
    void invalidateAdminReferenceCache(CACHE);
    res.status(201).json({ message: '区分を追加しました' });
  } catch (err) {
    console.error('[admin] band row add failed:', err);
    res.status(500).json({ error: '区分の追加に失敗しました' });
  }
});

// PATCH /bands/row/:minKm — change a 区分's range for every location at once.
router.patch('/bands/row/:minKm', async (req: Request, res: Response): Promise<void> => {
  const oldMin = Number(req.params.minKm);
  const { min_km, max_km } = req.body as { min_km?: number; max_km?: number | null };
  if (!Number.isFinite(oldMin) || typeof min_km !== 'number' || min_km < 0) {
    res.status(400).json({ error: '下限距離が不正です' }); return;
  }
  if (max_km != null && (typeof max_km !== 'number' || max_km <= min_km)) {
    res.status(400).json({ error: '上限距離は下限距離より大きい必要があります' }); return;
  }
  try {
    await withTransaction(async (client: pg.PoolClient) => {
      await client.query(
        `UPDATE commute_allowance_bands SET min_km = $1, max_km = $2 WHERE min_km = $3`,
        [min_km, max_km ?? null, oldMin],
      );
    });
    void invalidateAdminReferenceCache(CACHE);
    res.json({ message: '区分を更新しました' });
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      res.status(409).json({ error: 'その下限距離の区分はすでに存在します' }); return;
    }
    console.error('[admin] band row update failed:', err);
    res.status(500).json({ error: '区分の更新に失敗しました' });
  }
});

// DELETE /bands/row/:minKm — drop a 区分 from every location.
router.delete('/bands/row/:minKm', async (req: Request, res: Response): Promise<void> => {
  const minKm = Number(req.params.minKm);
  if (!Number.isFinite(minKm)) { res.status(400).json({ error: '下限距離が不正です' }); return; }
  try {
    const r = await query(`DELETE FROM commute_allowance_bands WHERE min_km = $1 RETURNING id`, [minKm]);
    if (r.rows.length === 0) { res.status(404).json({ error: '該当する区分がありません' }); return; }
    void invalidateAdminReferenceCache(CACHE);
    res.json({ message: '区分を削除しました' });
  } catch (err) {
    console.error('[admin] band row delete failed:', err);
    res.status(500).json({ error: '区分の削除に失敗しました' });
  }
});

router.delete('/bands/:bandId', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(`DELETE FROM commute_allowance_bands WHERE id = $1 RETURNING id`, [req.params.bandId]);
    if (r.rows.length === 0) { res.status(404).json({ error: '区分が見つかりません' }); return; }
    void invalidateAdminReferenceCache(CACHE);
    res.json({ message: '区分を削除しました' });
  } catch (err) {
    console.error('[admin] band delete failed:', err);
    res.status(500).json({ error: '区分の削除に失敗しました' });
  }
});

// ─── 会社休日カレンダー ────────────────────────────────────────────────────────
// Feeds services/workingDays.ts, which resolves 所定労働日数 and 変更前の日数 — both
// DIVISORS in 通勤変更届's 支給額. A wrong date here is a wrong payment, which is why
// migrations 106/107 refused to count weekdays and guess.

/**
 * GET /holidays/sync — when the 国民の祝日 sync last ran, and what it did.
 *
 * Exists so the admin can SEE that the cron is working. An invisible scheduled job that
 * silently stopped would show up first as a wrong 所定労働日数 in someone's 支給額.
 */
router.get('/holidays/sync', async (_req: Request, res: Response): Promise<void> => {
  res.json({ status: await getHolidaySyncStatus() });
});

/**
 * POST /holidays/sync — run it now.
 *
 * Same code path as the cron, so the button proves the scheduled run too. Admin-only
 * (this router is already behind requireAdmin) and under the mutation limiter; the body
 * is ignored entirely, so there is no input to validate — the years are computed.
 */
router.post('/holidays/sync', async (_req: Request, res: Response): Promise<void> => {
  try {
    const status = await runHolidaySync();
    if (!status.ok) {
      res.status(502).json({
        error: '祝日の同期に失敗しました。ネットワークまたは配信元をご確認ください。',
        status,
      });
      return;
    }
    res.json({ status });
  } catch (err) {
    console.error('[admin] holiday sync failed:', err);
    res.status(500).json({ error: '祝日の同期に失敗しました' });
  }
});

router.get('/holidays', async (req: Request, res: Response): Promise<void> => {
  /* Optional window so the admin page can show one year at a time; unbounded by
     default because the whole table is a few hundred rows. */
  const from = typeof req.query.from === 'string' ? req.query.from : null;
  const to   = typeof req.query.to   === 'string' ? req.query.to   : null;
  try {
    const r = await query(
      `SELECT to_char(holiday_date, 'YYYY-MM-DD') AS holiday_date, label, kind
         FROM company_holidays
        WHERE ($1::date IS NULL OR holiday_date >= $1::date)
          AND ($2::date IS NULL OR holiday_date <= $2::date)
        ORDER BY holiday_date`,
      [from, to],
    );
    res.json(r.rows);
  } catch (err) {
    console.error('[admin] holidays list failed:', err);
    res.status(500).json({ error: '休日一覧の取得に失敗しました' });
  }
});

router.post('/holidays', validateBody(createHolidaySchema), async (req: Request, res: Response): Promise<void> => {
  const { holiday_date, label, kind } = req.body as CreateHolidayBody;
  try {
    const r = await query(
      `INSERT INTO company_holidays (holiday_date, label, kind, created_by)
       VALUES ($1::date, $2, $3, $4)
       ON CONFLICT (holiday_date) DO UPDATE SET label = EXCLUDED.label, kind = EXCLUDED.kind
       RETURNING to_char(holiday_date, 'YYYY-MM-DD') AS holiday_date, label, kind`,
      [holiday_date, label, kind ?? 'COMPANY', req.user!.id],
    );
    void invalidateAdminReferenceCache(CACHE);
    res.status(201).json(r.rows[0]);
  } catch (err) {
    console.error('[admin] holiday create failed:', err);
    res.status(500).json({ error: '休日の登録に失敗しました' });
  }
});

router.delete('/holidays/:date', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(
      `DELETE FROM company_holidays WHERE holiday_date = $1::date RETURNING label`,
      [req.params.date],
    );
    if (r.rows.length === 0) { res.status(404).json({ error: '該当する休日がありません' }); return; }
    void invalidateAdminReferenceCache(CACHE);
    res.json({ message: '休日を削除しました' });
  } catch (err) {
    console.error('[admin] holiday delete failed:', err);
    res.status(500).json({ error: '休日の削除に失敗しました' });
  }
});

export default router;
