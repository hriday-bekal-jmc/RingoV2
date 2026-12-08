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
import { fetchMyMapsKml, zoneFromKml, type Zone } from '../../services/housingZone';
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

/* ── 通勤ルールの改定 (migration 141) ──────────────────────────────────────────
   Caps and bands belong to a dated VERSION of the whole table. Every read and edit
   below is scoped to `?version=<id>`; without it, the version in effect today. */

const jstToday = (): string => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The version a request means: `?version=` if it exists, else the one in effect today. */
async function resolveVersion(db: { query: typeof query } | pg.PoolClient, raw: unknown): Promise<{ id: string; effective_from: string } | null> {
  if (typeof raw === 'string' && UUID_RE.test(raw)) {
    const r = await db.query(
      `SELECT id, to_char(effective_from, 'YYYY-MM-DD') AS effective_from FROM commute_rule_versions WHERE id = $1`, [raw]);
    if (r.rows[0]) return r.rows[0];
  }
  const r = await db.query(
    `SELECT id, to_char(effective_from, 'YYYY-MM-DD') AS effective_from FROM commute_rule_versions
      WHERE effective_from <= $1::date ORDER BY effective_from DESC LIMIT 1`, [jstToday()]);
  return r.rows[0] ?? null;
}

/** Opaque internal code — the admin only ever types the label. Same reasoning as
 *  generateRoleCode(): nothing in the app displays this value. */
function generateLocationCode(): string {
  return `LOC_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

// GET /work-locations — locations with their bands and a live user count.
// GET /commute-rule-versions — the dated versions, oldest first, with today's marked.
/**
 * Has a submitted application been CALCULATED with this version? Deletable until then.
 *
 * Used = a non-draft application of a form that reads the 通勤 rules (its schema names
 * _commute_cap / _commute_allowance / _old_allowance / _new_allowance), last written
 * after the version was created, whose rule date (変更日, else the submit date) is on or
 * after the version's 適用開始日. Deliberately generous — `updated_at` moves on any
 * status change too — so the answer errs toward "keep it": deleting a version that real
 * money was computed with would leave that money with no explaining rule.
 */
const VERSION_USED_SQL = `
  EXISTS (
    SELECT 1 FROM applications a
      JOIN form_templates t ON t.id = a.template_id
     WHERE a.status <> 'DRAFT'
       AND t.schema_definition::text ~ '"_(commute_cap|commute_allowance|old_allowance|new_allowance|housing_allowance)"'
       AND GREATEST(a.updated_at, a.submitted_at, a.created_at) >= v.created_at
       AND COALESCE(
             CASE WHEN a.form_data->>'change_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                  THEN (a.form_data->>'change_date')::date END,
             (COALESCE(a.submitted_at, a.created_at) AT TIME ZONE 'Asia/Tokyo')::date
           ) >= v.effective_from)`;

router.get('/commute-rule-versions', async (_req: Request, res: Response): Promise<void> => {
  try {
    const today = jstToday();
    const r = await query(
      `SELECT v.id, to_char(v.effective_from, 'YYYY-MM-DD') AS effective_from, ${VERSION_USED_SQL} AS used
         FROM commute_rule_versions v ORDER BY v.effective_from`);
    const current = [...r.rows].reverse().find((v: { effective_from: string }) => v.effective_from <= today)?.id ?? null;
    /* The very first version is the base the others are copied from — never deletable. */
    const first = r.rows[0]?.id;
    res.json({
      today,
      versions: r.rows.map((v: { id: string; effective_from: string; used: boolean }) => ({
        id: v.id, effective_from: v.effective_from,
        is_current: v.id === current, is_future: v.effective_from > today,
        deletable: v.id !== first && !v.used,
      })),
    });
  } catch (err) {
    console.error('[admin] rule versions list failed:', err);
    res.status(500).json({ error: '改定履歴の取得に失敗しました' });
  }
});

// POST /commute-rule-versions { effective_from } — a new version, starting as a copy of
// the version in effect just before that date, so the admin only edits what changes.
router.post('/commute-rule-versions', async (req: Request, res: Response): Promise<void> => {
  const { effective_from } = req.body as { effective_from?: unknown };
  if (typeof effective_from !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(effective_from)
      || Number.isNaN(Date.parse(`${effective_from}T00:00:00Z`))) {
    res.status(400).json({ error: '適用開始日を YYYY-MM-DD で指定してください' }); return;
  }
  try {
    const row = await withTransaction(async (client: pg.PoolClient) => {
      const prev = await client.query(
        `SELECT id FROM commute_rule_versions WHERE effective_from < $1::date ORDER BY effective_from DESC LIMIT 1`,
        [effective_from]);
      const ins = await client.query(
        `INSERT INTO commute_rule_versions (effective_from, created_by) VALUES ($1::date, $2)
         RETURNING id, to_char(effective_from, 'YYYY-MM-DD') AS effective_from`,
        [effective_from, req.user!.id]);
      const id = ins.rows[0].id as string;
      const from = prev.rows[0]?.id as string | undefined;
      if (from) {
        await client.query(
          `INSERT INTO commute_rule_caps (version_id, location_id, cap_yen)
           SELECT $1, location_id, cap_yen FROM commute_rule_caps WHERE version_id = $2`, [id, from]);
        await client.query(
          `INSERT INTO commute_allowance_bands (version_id, location_id, min_km, max_km, amount_yen)
           SELECT $1, location_id, min_km, max_km, amount_yen FROM commute_allowance_bands WHERE version_id = $2`, [id, from]);
        await client.query(
          `INSERT INTO housing_allowance_rules (version_id, location_id, near_yen, far_yen, zone, zone_source, zone_fetched_at)
           SELECT $1, location_id, near_yen, far_yen, zone, zone_source, zone_fetched_at
             FROM housing_allowance_rules WHERE version_id = $2`, [id, from]);
      } else {
        await client.query(
          `INSERT INTO commute_rule_caps (version_id, location_id, cap_yen)
           SELECT $1, id, cap_yen FROM work_locations`, [id]);
      }
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'COMMUTE_RULES_VERSION_CREATE', 'commute_rule_version', $2, $3::jsonb)`,
        [req.user!.id, id, JSON.stringify({ effective_from, copied_from: from ?? null })]);
      return ins.rows[0];
    });
    void invalidateAdminReferenceCache(CACHE);
    res.status(201).json(row);
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      res.status(409).json({ error: 'その適用開始日の改定はすでにあります' }); return;
    }
    console.error('[admin] rule version create failed:', err);
    res.status(500).json({ error: '改定の作成に失敗しました' });
  }
});

/* Only a FUTURE version can be removed: one that has taken effect is what submitted
   applications were calculated with. */
router.delete('/commute-rule-versions/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const v = await query(
      `SELECT to_char(v.effective_from, 'YYYY-MM-DD') AS effective_from, ${VERSION_USED_SQL} AS used,
              v.id = (SELECT id FROM commute_rule_versions ORDER BY effective_from LIMIT 1) AS is_first
         FROM commute_rule_versions v WHERE v.id = $1`,
      [req.params.id]);
    if (!v.rows[0]) { res.status(404).json({ error: '改定が見つかりません' }); return; }
    if (v.rows[0].is_first) {
      res.status(409).json({ error: '当初のルールは削除できません' }); return;
    }
    if (v.rows[0].used) {
      res.status(409).json({ error: 'この改定で計算された提出済みの申請があるため削除できません' }); return;
    }
    await withTransaction(async (client: pg.PoolClient) => {
      await client.query(`DELETE FROM commute_rule_versions WHERE id = $1`, [req.params.id]);
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'COMMUTE_RULES_VERSION_DELETE', 'commute_rule_version', $2, $3::jsonb)`,
        [req.user!.id, req.params.id, JSON.stringify({ effective_from: v.rows[0].effective_from })]);
    });
    void invalidateAdminReferenceCache(CACHE);
    res.json({ message: '改定を削除しました' });
  } catch (err) {
    console.error('[admin] rule version delete failed:', err);
    res.status(500).json({ error: '改定の削除に失敗しました' });
  }
});

router.get('/work-locations', async (req: Request, res: Response): Promise<void> => {
  try {
    const version = await resolveVersion({ query }, req.query.version);
    const cacheKey = `${adminRefCacheKey(CACHE)}:${version?.id ?? 'none'}`;
    const cached = await getJsonCache<unknown[]>(cacheKey);
    if (cached) { res.json(cached); return; }

    /* Bands nested per location so the admin page and the user picker read one
       payload — it is a handful of rows, and two round trips to render one screen
       is the thing the reference cache exists to avoid. */
    /* cap_yen and bands come from the requested rule VERSION (migration 141). */
    const result = await query(
      `SELECT w.id, w.code, w.name, w.office_address,
              COALESCE(c.cap_yen, 0)::int AS cap_yen, w.sort_order,
              (SELECT COUNT(*)::int FROM users u
                WHERE u.work_location_id = w.id AND u.deleted_at IS NULL) AS user_count,
              COALESCE((
                SELECT json_agg(json_build_object(
                         'id',         b.id,
                         'min_km',     b.min_km::float8,
                         'max_km',     b.max_km::float8,
                         'amount_yen', b.amount_yen::int
                       ) ORDER BY b.min_km)
                  FROM commute_allowance_bands b WHERE b.location_id = w.id AND b.version_id = $1
              ), '[]'::json) AS bands,
              /* 住宅手当 (153; エリア地図 160) — null fields = 未設定 */
              json_build_object('near_yen', h.near_yen, 'far_yen', h.far_yen, 'zone', h.zone,
                                'zone_source', h.zone_source, 'zone_fetched_at', h.zone_fetched_at) AS housing
         FROM work_locations w
         LEFT JOIN commute_rule_caps c ON c.location_id = w.id AND c.version_id = $1
         LEFT JOIN housing_allowance_rules h ON h.location_id = w.id AND h.version_id = $1
        ORDER BY w.sort_order, w.created_at`,
      [version?.id ?? null],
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
      /* A new place gets its cap in EVERY rule version, so whichever date a form
         resolves to, the place is capped (not silently 0). */
      await client.query(
        `INSERT INTO commute_rule_caps (version_id, location_id, cap_yen)
         SELECT id, $1, $2 FROM commute_rule_versions`,
        [r.rows[0].id, cap_yen ?? 0],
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
  if (sets.length === 0 && body.cap_yen === undefined) { res.status(400).json({ error: '更新する項目がありません' }); return; }

  params.push(req.params.id);
  try {
    const r = await withTransaction(async (client: pg.PoolClient) => {
      const upd = await client.query(
        `UPDATE work_locations SET ${sets.length ? sets.join(', ') + ',' : ''} updated_at = NOW()
          WHERE id = $${params.length}
          RETURNING id, code, name, office_address, cap_yen::int AS cap_yen, sort_order`,
        params,
      );
      if (upd.rows.length === 0) return null;
      /* 支給上限額 belongs to a rule VERSION (?version=, default: in effect today).
         work_locations.cap_yen follows only the version in effect today. */
      let version: { id: string; effective_from: string } | null = null;
      if (body.cap_yen !== undefined) {
        version = await resolveVersion(client, req.query.version);
        if (version) {
          await client.query(
            `INSERT INTO commute_rule_caps (version_id, location_id, cap_yen) VALUES ($1, $2, $3)
             ON CONFLICT (version_id, location_id) DO UPDATE SET cap_yen = EXCLUDED.cap_yen`,
            [version.id, req.params.id, body.cap_yen]);
          const current = await resolveVersion(client, undefined);
          if (current?.id === version.id) {
            await client.query(`UPDATE work_locations SET cap_yen = $1 WHERE id = $2`, [body.cap_yen, req.params.id]);
          }
        }
        upd.rows[0].cap_yen = body.cap_yen;
      }
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'WORK_LOCATION_UPDATE', 'work_location', $2, $3::jsonb)`,
        [req.user!.id, req.params.id, JSON.stringify({ ...body, rule_version: version?.effective_from ?? undefined })],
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

/* PUT /work-locations/:id/housing?version= { near_yen, far_yen } — 住宅手当 amounts for one
   勤務地 in one rule version. Each value a non-negative integer or null (= 未設定). The
   エリア地図 has its own endpoint below; this one never touches it. */
router.put('/work-locations/:id/housing', async (req: Request, res: Response): Promise<void> => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const val = (k: string): number | null | undefined => {
    const v = body[k];
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 10_000_000 ? n : undefined;
  };
  const near_yen = val('near_yen');
  const far_yen = val('far_yen');
  if (near_yen === undefined || far_yen === undefined) {
    res.status(400).json({ error: '金額は0以上の整数で入力してください（未設定は空欄）' }); return;
  }
  try {
    const out = await withTransaction(async (client: pg.PoolClient) => {
      const loc = await client.query(`SELECT id FROM work_locations WHERE id = $1`, [req.params.id]);
      if (!loc.rows[0]) return null;
      const version = await resolveVersion(client, req.query.version);
      if (!version) return null;
      await client.query(
        `INSERT INTO housing_allowance_rules (version_id, location_id, near_yen, far_yen)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (version_id, location_id)
         DO UPDATE SET near_yen = EXCLUDED.near_yen, far_yen = EXCLUDED.far_yen`,
        [version.id, req.params.id, near_yen, far_yen]);
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'HOUSING_ALLOWANCE_UPDATE', 'work_location', $2, $3::jsonb)`,
        [req.user!.id, req.params.id, JSON.stringify({ near_yen, far_yen, rule_version: version.effective_from })]);
      return { near_yen, far_yen };
    });
    if (!out) { res.status(404).json({ error: '勤務地が見つかりません' }); return; }
    void invalidateAdminReferenceCache(CACHE);
    res.json(out);
  } catch (err) {
    console.error('[admin] housing allowance update failed:', err);
    res.status(500).json({ error: '住宅手当の保存に失敗しました' });
  }
});

/* POST /work-locations/:id/housing-zone?version= — the 近距離 エリア地図 (migration 160).
   Body: { url } (My Maps link, server downloads the KML), { kml, filename } (uploaded
   export), or { clear: true }. Stores a SNAPSHOT of the polygons; re-run to 再取得.
   POST, not DELETE, for clear: blockDelegatedDeletes stops 管理者パネルアクセス from
   DELETE, and clearing a map is an everyday edit, not a deletion of a record. */
router.post('/work-locations/:id/housing-zone', async (req: Request, res: Response): Promise<void> => {
  const body = (req.body ?? {}) as { url?: unknown; kml?: unknown; filename?: unknown; clear?: unknown };
  let zone: Zone | null = null;
  let source: string | null = null;
  try {
    if (body.clear === true) {
      /* zone stays null */
    } else if (typeof body.url === 'string' && body.url.trim()) {
      zone = zoneFromKml(await fetchMyMapsKml(body.url));
      source = body.url.trim().slice(0, 1000);
    } else if (typeof body.kml === 'string' && body.kml.trim()) {
      zone = zoneFromKml(body.kml);
      source = `file:${typeof body.filename === 'string' ? body.filename.slice(0, 200) : 'upload.kml'}`;
    } else {
      res.status(400).json({ error: 'マイマップのリンクか KML ファイルを指定してください' }); return;
    }
  } catch (err) {
    res.status(422).json({ error: (err as Error).name === 'AbortError' ? '地図の取得がタイムアウトしました' : (err as Error).message });
    return;
  }
  try {
    const out = await withTransaction(async (client: pg.PoolClient) => {
      const loc = await client.query(`SELECT id FROM work_locations WHERE id = $1`, [req.params.id]);
      if (!loc.rows[0]) return null;
      const version = await resolveVersion(client, req.query.version);
      if (!version) return null;
      await client.query(
        `INSERT INTO housing_allowance_rules (version_id, location_id, zone, zone_source, zone_fetched_at)
         VALUES ($1, $2, $3::jsonb, $4, CASE WHEN $3::jsonb IS NULL THEN NULL ELSE NOW() END)
         ON CONFLICT (version_id, location_id)
         DO UPDATE SET zone = EXCLUDED.zone, zone_source = EXCLUDED.zone_source, zone_fetched_at = EXCLUDED.zone_fetched_at`,
        [version.id, req.params.id, zone ? JSON.stringify(zone) : null, source]);
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'HOUSING_ZONE_UPDATE', 'work_location', $2, $3::jsonb)`,
        [req.user!.id, req.params.id, JSON.stringify({
          source, polygons: zone?.polygons.map((p) => p.name) ?? null, rule_version: version.effective_from,
        })]);
      return { zone, zone_source: source };
    });
    if (!out) { res.status(404).json({ error: '勤務地が見つかりません' }); return; }
    void invalidateAdminReferenceCache(CACHE);
    res.json(out);
  } catch (err) {
    console.error('[admin] housing zone update failed:', err);
    res.status(500).json({ error: 'エリア地図の保存に失敗しました' });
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
    const version = await resolveVersion({ query }, req.query.version);
    if (!version) { res.status(409).json({ error: '通勤ルールの改定が見つかりません' }); return; }
    /* Upsert on (version, location, min_km): editing a band's amount and creating one
       are the same action from the UI's point of view, and the unique key is what stops
       two bands claiming the same start within one version. */
    const r = await query(
      `INSERT INTO commute_allowance_bands (version_id, location_id, min_km, max_km, amount_yen)
       VALUES ($5, $1, $2, $3, $4)
       ON CONFLICT (version_id, location_id, min_km)
       DO UPDATE SET max_km = EXCLUDED.max_km, amount_yen = EXCLUDED.amount_yen
       RETURNING id, min_km::float8 AS min_km, max_km::float8 AS max_km, amount_yen::int AS amount_yen`,
      [req.params.id, min_km, max_km ?? null, amount_yen, version.id],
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
    const version = await resolveVersion({ query }, req.query.version);
    if (!version) { res.status(409).json({ error: '通勤ルールの改定が見つかりません' }); return; }
    await withTransaction(async (client: pg.PoolClient) => {
      await client.query(
        `INSERT INTO commute_allowance_bands (version_id, location_id, min_km, max_km, amount_yen)
         SELECT $3, id, $1, $2, 0 FROM work_locations
         ON CONFLICT (version_id, location_id, min_km) DO NOTHING`,
        [min_km, max_km ?? null, version.id],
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
    const version = await resolveVersion({ query }, req.query.version);
    if (!version) { res.status(409).json({ error: '通勤ルールの改定が見つかりません' }); return; }
    await withTransaction(async (client: pg.PoolClient) => {
      await client.query(
        `UPDATE commute_allowance_bands SET min_km = $1, max_km = $2 WHERE min_km = $3 AND version_id = $4`,
        [min_km, max_km ?? null, oldMin, version.id],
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
    const version = await resolveVersion({ query }, req.query.version);
    if (!version) { res.status(409).json({ error: '通勤ルールの改定が見つかりません' }); return; }
    const r = await query(
      `DELETE FROM commute_allowance_bands WHERE min_km = $1 AND version_id = $2 RETURNING id`, [minKm, version.id]);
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
