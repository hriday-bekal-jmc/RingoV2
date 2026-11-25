// Form template management — admin can create/edit forms with full versioning.
//
// Versioning model:
//   - form_templates       — canonical row per template code (BUSINESS_TRIP, etc.)
//   - form_template_versions — every saved schema version, immutable
//   - applications.template_version_id — locks app to a version forever
//
// Admin edits → new version inserted, old version stays. Existing applications
// keep their old version intact. Rollback = mark an old version as active.

import { Router, Request, Response } from 'express';
import { query, withTransaction } from '../config/db';
import { requireAdmin, requireAuth, blockDelegatedDeletes } from '../middlewares/authMiddleware';
import { mutationLimiter } from '../middlewares/rateLimit';
import { invalidateTemplatesCache } from './templateRoutes';
import { invalidateAdminReferenceCache } from '../services/adminReferenceCache';
import { emitAll } from './sseRoutes';
import type pg from 'pg';

const router = Router();
router.use(requireAuth);
router.use(requireAdmin);
router.use(blockDelegatedDeletes);
router.use(mutationLimiter);

/**
 * 申請番号 prefix rules. There is deliberately NO default: `applications.application_number`
 * is globally unique while the counter is per template, so a shared default prefix made two
 * forms mint the same number and permanently broke submission for the second one. A prefix
 * must be given, and must be unique — enforced here and by a unique index (migration 091).
 */
function sanitizePrefix(raw: string | undefined | null): string {
  return (raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
}

/** The other template already using this prefix, if any. `exceptId` skips the row being edited. */
async function prefixOwner(prefix: string, exceptId: string | null): Promise<{ code: string; title_ja: string } | null> {
  const r = await query(
    `SELECT code, title_ja FROM form_templates
      WHERE app_number_prefix = $1 AND ($2::uuid IS NULL OR id <> $2::uuid) LIMIT 1`,
    [prefix, exceptId],
  );
  return r.rows[0] ?? null;
}

function prefixTakenMessage(prefix: string, owner: { code: string; title_ja: string }): string {
  return `プレフィックス「${prefix}」は既に「${owner.title_ja}」(${owner.code}) が使用しています。`
       + '申請番号は全フォーム共通で重複できないため、別の値を指定してください。';
}

/**
 * First free value in `base`, `base2`, `base3`… — used for the copied template's `code`
 * and `app_number_prefix`, both of which are globally unique.
 *
 * Probing rather than guessing matters most for the prefix: a copy that silently reused
 * the source's prefix would mint duplicate 申請番号 and wedge submission for the second
 * form, which is the exact outage the comment above describes. The suffix is applied
 * inside the length cap, so a 10-character prefix stays legal.
 */
async function firstFree(
  base: string,
  taken: (candidate: string) => Promise<boolean>,
  maxLen = Infinity,
): Promise<string | null> {
  for (let n = 1; n <= 50; n++) {
    const suffix = n === 1 ? '' : String(n);
    const candidate = base.slice(0, maxLen - suffix.length) + suffix;
    if (!(await taken(candidate))) return candidate;
  }
  return null; // 50 copies of one form: something is wrong, say so rather than loop.
}

// ── POST /admin/form-templates/:id/copy ── duplicate a template ──────────────
/**
 * 「コピー」 on a form card. Produces a NEW, INACTIVE template carrying the source's
 * current schema and routing, ready for the admin to rename.
 *
 * WHAT IS COPIED, AND WHY NOT MORE:
 *   - the template row, minus identity (code / prefix / title) and minus `is_protected`
 *     — an accidental copy must stay deletable, and protection is a property of the
 *     original, not of everything descended from it.
 *   - ONE version (v1) built from the source's ACTIVE schema. The source's version
 *     history belongs to the applications locked to it (applications.template_version_id);
 *     copying it would fabricate history this form never had.
 *   - its pattern links and approval conditions, or the copy would have no route and
 *     submission would fail the moment someone activated it.
 *   - NOT application_number_sequences: the copy starts its own numbering at 1.
 *
 * Created INACTIVE on purpose: until it is renamed and given a real prefix it would
 * otherwise appear to every employee in 新規申請 as a second 「〜のコピー」.
 */
router.post('/form-templates/:id/copy', async (req: Request, res: Response): Promise<void> => {
  try {
    const srcRes = await query(
      `SELECT t.*, COALESCE(v.schema_definition, t.schema_definition) AS active_schema,
              COALESCE(v.settlement_schema, t.settlement_schema) AS active_settlement
         FROM form_templates t
         LEFT JOIN form_template_versions v
                ON v.template_id = t.id AND v.is_active = TRUE
        WHERE t.id = $1`,
      [req.params.id],
    );
    if (srcRes.rows.length === 0) {
      res.status(404).json({ error: 'フォームが見つかりません' });
      return;
    }
    const src = srcRes.rows[0];

    const code = await firstFree(`${src.code}_COPY`, async (c) =>
      (await query(`SELECT 1 FROM form_templates WHERE code = $1`, [c])).rows.length > 0);
    const prefix = await firstFree(sanitizePrefix(src.app_number_prefix), async (p) =>
      (await prefixOwner(p, null)) !== null, 10);

    if (!code || !prefix) {
      res.status(409).json({
        error: 'コピーの作成に失敗しました。コードまたはプレフィックスの空きがありません。',
      });
      return;
    }

    const result = await withTransaction(async (client: pg.PoolClient) => {
      const t = await client.query(
        `INSERT INTO form_templates
           (code, title, title_ja, pattern_id, icon, icon_tone, gradient,
            description_ja, description_en, schema_definition, settlement_schema,
            component_type, is_active, is_protected, app_number_prefix, app_number_digits)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, FALSE, FALSE, $13,$14)
         RETURNING id, code, title_ja, app_number_prefix`,
        [
          code,
          `${src.title} (copy)`,
          `${src.title_ja}のコピー`,
          src.pattern_id, src.icon, src.icon_tone, src.gradient,
          src.description_ja, src.description_en,
          src.active_schema, src.active_settlement,
          src.component_type, prefix, src.app_number_digits,
        ],
      );
      const newId = t.rows[0].id;

      await client.query(
        `INSERT INTO form_template_versions
           (template_id, version_number, schema_definition, settlement_schema,
            is_active, notes, created_by)
         VALUES ($1, 1, $2, $3, TRUE, $4, $5)`,
        [newId, src.active_schema, src.active_settlement,
         `「${src.title_ja}」からコピー`, req.user!.id],
      );

      /* Routing, copied wholesale. SELECT-INTO rather than round-tripping the rows:
         the copy must be exact, and the sub-selects keep it one statement each. */
      await client.query(
        `INSERT INTO form_template_patterns (template_id, pattern_id, is_default, priority)
         SELECT $1, pattern_id, is_default, priority
           FROM form_template_patterns WHERE template_id = $2`,
        [newId, src.id],
      );
      /* EVERY column except id/template_id. Listing only the migration-071 columns
         silently dropped `skip_phase`, and `approval_conditions_target_check` requires
         exactly one of stop_at_slot_id / skip_phase to be set — so copying a form with a
         phase-skip rule failed outright. If this table gains a column, add it here. */
      await client.query(
        `INSERT INTO approval_conditions
           (template_id, pattern_id, user_id, condition_type, condition_value,
            stop_at_slot_id, skip_phase, amount_field_name, dept_scope)
         SELECT $1, pattern_id, user_id, condition_type, condition_value,
                stop_at_slot_id, skip_phase, amount_field_name, dept_scope
           FROM approval_conditions WHERE template_id = $2`,
        [newId, src.id],
      );

      return t.rows[0];
    });

    void invalidateTemplatesCache();
    void invalidateAdminReferenceCache('templates', 'routes');
    emitAll('TEMPLATE_UPDATED', { templateId: (result as { id: string }).id });
    res.status(201).json(result);
  } catch (err) {
    console.error('[admin/forms] copy failed:', err);
    res.status(500).json({ error: 'フォームのコピーに失敗しました' });
  }
});

// ── GET /admin/form-templates ── list all w/ active version summary ──────────
router.get('/form-templates', async (_req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(
      `SELECT
         t.id, t.code, t.title, t.title_ja, t.pattern_id, t.is_active,
         t.is_protected, t.component_type,
         t.icon, t.icon_tone, t.gradient, t.description_ja, t.description_en,
         t.app_number_prefix, t.app_number_digits,
         t.created_at, t.updated_at,
         v.id              AS active_version_id,
         v.version_number  AS active_version_number,
         v.created_at      AS active_version_created_at,
         (SELECT COUNT(*)::int FROM form_template_versions WHERE template_id = t.id) AS version_count,
         (SELECT COUNT(*)::int FROM applications WHERE template_id = t.id) AS application_count
       FROM form_templates t
       LEFT JOIN form_template_versions v
         ON v.template_id = t.id AND v.is_active = TRUE
       ORDER BY t.code`,
      [],
    );
    res.json(r.rows);
  } catch (err) {
    console.error('[admin/forms] list failed:', err);
    res.status(500).json({ error: 'フォーム一覧の取得に失敗しました' });
  }
});

// ── GET /admin/form-templates/:id ── single template with all versions ───────
router.get('/form-templates/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const tmpl = await query(
      `SELECT id, code, title, title_ja, pattern_id, is_active,
              is_protected, component_type,
              icon, icon_tone, gradient, description_ja, description_en,
              app_number_prefix, app_number_digits,
              created_at, updated_at
       FROM form_templates WHERE id = $1`,
      [req.params.id],
    );
    if (tmpl.rows.length === 0) {
      res.status(404).json({ error: 'テンプレートが見つかりません' });
      return;
    }

    // Departments allowed to use this template
    const depts = await query(
      `SELECT department_id FROM template_permissions WHERE template_id = $1`,
      [req.params.id],
    );

    const versions = await query(
      `SELECT
         v.id, v.version_number, v.schema_definition, v.settlement_schema,
         v.is_active, v.notes, v.created_at,
         (SELECT COUNT(*)::int FROM applications a WHERE a.template_version_id = v.id) AS application_count,
         u.full_name AS created_by_name
       FROM form_template_versions v
       LEFT JOIN users u ON u.id = v.created_by
       WHERE v.template_id = $1
       ORDER BY v.version_number DESC`,
      [req.params.id],
    );

    res.json({
      template:    tmpl.rows[0],
      versions:    versions.rows,
      // Allowed dept IDs — empty array means "all departments allowed"
      allowed_dept_ids: depts.rows.map((r: any) => r.department_id),
    });
  } catch (err) {
    console.error('[admin/forms] get failed:', err);
    res.status(500).json({ error: 'テンプレートの取得に失敗しました' });
  }
});

// ── POST /admin/form-templates ── create new template (with v1 schema) ───────
router.post('/form-templates', async (req: Request, res: Response): Promise<void> => {
  const {
    code, title, title_ja, pattern_id,
    icon, icon_tone, gradient, description_ja, description_en,
    schema_definition, settlement_schema, notes,
    app_number_prefix, app_number_digits,
  } = req.body as {
    code: string;
    title: string;
    title_ja: string;
    pattern_id: number;
    icon?: string;
    icon_tone?: string;
    gradient?: string;
    description_ja?: string;
    description_en?: string;
    schema_definition: unknown;
    settlement_schema?: unknown;
    notes?: string;
    app_number_prefix?: string;
    app_number_digits?: number;
  };

  // No default prefix. A shared fallback ('RNG') is what let two forms mint the same
  // 申請番号 and wedged submission permanently — see services/applicationNumber.ts.
  const cleanPrefix = sanitizePrefix(app_number_prefix);
  const cleanDigits = Math.max(4, Math.min(10, Number(app_number_digits ?? 6)));

  if (!code || !title_ja || !pattern_id || !schema_definition) {
    res.status(400).json({ error: 'code / title_ja / pattern_id / schema_definition は必須です' });
    return;
  }
  if (!cleanPrefix) {
    res.status(400).json({ error: '申請番号プレフィックスは必須です（英数字1〜10文字）' });
    return;
  }
  const taken = await prefixOwner(cleanPrefix, null);
  if (taken) {
    res.status(409).json({ error: prefixTakenMessage(cleanPrefix, taken) });
    return;
  }

  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      // Insert template
      const t = await client.query(
        `INSERT INTO form_templates
           (code, title, title_ja, pattern_id, icon, icon_tone, gradient, description_ja, description_en,
            schema_definition, settlement_schema, is_active, app_number_prefix, app_number_digits)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE, $12, $13)
         RETURNING id, code, title_ja, app_number_prefix, app_number_digits`,
        [
          code, title ?? title_ja, title_ja, pattern_id,
          icon ?? 'file', icon_tone ?? 'warm', gradient ?? 'from-slate-400 to-slate-500',
          description_ja ?? null, description_en ?? null,
          JSON.stringify(schema_definition),
          settlement_schema ? JSON.stringify(settlement_schema) : null,
          cleanPrefix, cleanDigits,
        ],
      );
      const templateId = t.rows[0].id;

      // Insert v1
      const v = await client.query(
        `INSERT INTO form_template_versions
           (template_id, version_number, schema_definition, settlement_schema, is_active, notes, created_by)
         VALUES ($1, 1, $2, $3, TRUE, $4, $5)
         RETURNING id, version_number`,
        [templateId, JSON.stringify(schema_definition), settlement_schema ? JSON.stringify(settlement_schema) : null, notes ?? 'Initial version', req.user!.id],
      );

      return { template: t.rows[0], version: v.rows[0] };
    });

    void invalidateTemplatesCache();
    void invalidateAdminReferenceCache('templates', 'routes');
    emitAll('TEMPLATE_UPDATED', { templateId: (result as { template: { id: string } }).template.id });
    res.status(201).json(result);
  } catch (err: unknown) {
    const e = err as { code?: string; message?: string };
    if (e.code === '23505') { // unique violation on code
      res.status(409).json({ error: 'このコードは既に使われています' });
      return;
    }
    console.error('[admin/forms] create failed:', err);
    res.status(500).json({ error: 'フォーム作成に失敗しました' });
  }
});

// ── PATCH /admin/form-templates/:id ── update title/code metadata only ───────
// (Schema edits go through /versions endpoint to keep history intact)
router.patch('/form-templates/:id', async (req: Request, res: Response): Promise<void> => {
  const { title, title_ja, is_active, pattern_id, icon, icon_tone, gradient, description_ja, description_en, app_number_prefix, app_number_digits } = req.body as {
    title?: string; title_ja?: string; is_active?: boolean; pattern_id?: number;
    icon?: string; icon_tone?: string; gradient?: string; description_ja?: string; description_en?: string;
    app_number_prefix?: string; app_number_digits?: number;
  };
  const sets: string[] = [];
  const vals: unknown[] = [];
  let idx = 1;
  if (title !== undefined)          { sets.push(`title = $${idx++}`);          vals.push(title); }
  if (title_ja !== undefined)       { sets.push(`title_ja = $${idx++}`);       vals.push(title_ja); }
  if (is_active !== undefined)      { sets.push(`is_active = $${idx++}`);      vals.push(is_active); }
  if (pattern_id !== undefined)     { sets.push(`pattern_id = $${idx++}`);     vals.push(pattern_id); }
  if (icon !== undefined)           { sets.push(`icon = $${idx++}`);           vals.push(icon); }
  if (icon_tone !== undefined)      { sets.push(`icon_tone = $${idx++}`);      vals.push(icon_tone); }
  if (gradient !== undefined)       { sets.push(`gradient = $${idx++}`);       vals.push(gradient); }
  if (description_ja !== undefined) { sets.push(`description_ja = $${idx++}`); vals.push(description_ja); }
  if (description_en !== undefined) { sets.push(`description_en = $${idx++}`); vals.push(description_en); }
  if (app_number_prefix !== undefined) {
    const clean = sanitizePrefix(app_number_prefix);
    if (!clean) {
      res.status(400).json({ error: '申請番号プレフィックスは必須です（英数字1〜10文字）' });
      return;
    }
    // Two forms sharing a prefix used to collide on the globally-unique application_number
    // and permanently break submission for the second one. Refuse it here instead.
    const taken = await prefixOwner(clean, String(req.params.id));
    if (taken) {
      res.status(409).json({ error: prefixTakenMessage(clean, taken) });
      return;
    }
    sets.push(`app_number_prefix = $${idx++}`); vals.push(clean);
  }
  if (app_number_digits !== undefined) {
    const d = Math.max(4, Math.min(10, Number(app_number_digits)));
    sets.push(`app_number_digits = $${idx++}`); vals.push(d);
  }
  if (sets.length === 0) {
    res.status(400).json({ error: '更新するフィールドがありません' });
    return;
  }
  vals.push(req.params.id);

  try {
    const r = await query(
      `UPDATE form_templates SET ${sets.join(', ')} WHERE id = $${idx}
       RETURNING id, code, title, title_ja, is_active, app_number_prefix, app_number_digits`,
      vals,
    );
    if (r.rows.length === 0) {
      res.status(404).json({ error: 'テンプレートが見つかりません' });
      return;
    }
    void invalidateTemplatesCache();
    void invalidateAdminReferenceCache('templates', 'routes');
    emitAll('TEMPLATE_UPDATED', { templateId: req.params.id });
    res.json(r.rows[0]);
  } catch (err) {
    console.error('[admin/forms] patch failed:', err);
    res.status(500).json({ error: 'テンプレートの更新に失敗しました' });
  }
});

// ── POST /admin/form-templates/:id/versions ── save new schema version ───────
// Admin edits form → creates new version + makes it active.
// Old applications keep their old version reference forever.
router.post('/form-templates/:id/versions', async (req: Request, res: Response): Promise<void> => {
  const { schema_definition, settlement_schema, notes } = req.body as {
    schema_definition: unknown;
    settlement_schema?: unknown;
    notes?: string;
  };

  if (!schema_definition) {
    res.status(400).json({ error: 'schema_definition は必須です' });
    return;
  }

  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      // Lock template row to prevent concurrent version inserts
      const tmpl = await client.query(
        `SELECT id FROM form_templates WHERE id = $1 FOR UPDATE`,
        [req.params.id],
      );
      if (tmpl.rows.length === 0) {
        throw Object.assign(new Error('テンプレートが見つかりません'), { status: 404 });
      }

      // Get next version number
      const maxRes = await client.query(
        `SELECT COALESCE(MAX(version_number), 0) AS max_v FROM form_template_versions WHERE template_id = $1`,
        [req.params.id],
      );
      const nextVersion = Number(maxRes.rows[0].max_v) + 1;

      // Deactivate all existing versions
      await client.query(
        `UPDATE form_template_versions SET is_active = FALSE WHERE template_id = $1`,
        [req.params.id],
      );

      // Insert new active version
      const v = await client.query(
        `INSERT INTO form_template_versions
           (template_id, version_number, schema_definition, settlement_schema, is_active, notes, created_by)
         VALUES ($1, $2, $3, $4, TRUE, $5, $6)
         RETURNING id, version_number, created_at`,
        [req.params.id, nextVersion, JSON.stringify(schema_definition), settlement_schema ? JSON.stringify(settlement_schema) : null, notes ?? null, req.user!.id],
      );

      // Sync form_templates.schema_definition to the new active version
      // (Keeps old code paths that read form_templates directly working)
      await client.query(
        `UPDATE form_templates
            SET schema_definition = $1,
                settlement_schema = $2,
                updated_at = NOW()
          WHERE id = $3`,
        [JSON.stringify(schema_definition), settlement_schema ? JSON.stringify(settlement_schema) : null, req.params.id],
      );

      return v.rows[0];
    });

    void invalidateTemplatesCache();
    void invalidateAdminReferenceCache('templates', 'routes');
    emitAll('TEMPLATE_UPDATED', { templateId: req.params.id });
    res.status(201).json(result);
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[admin/forms] new version failed:', err);
    res.status(500).json({ error: 'バージョン作成に失敗しました' });
  }
});

// ── POST /admin/form-templates/:id/versions/:vid/activate ── rollback to old ─
router.post('/form-templates/:id/versions/:vid/activate', async (req: Request, res: Response): Promise<void> => {
  try {
    await withTransaction(async (client: pg.PoolClient) => {
      const tmpl = await client.query(
        `SELECT id FROM form_templates WHERE id = $1 FOR UPDATE`,
        [req.params.id],
      );
      if (tmpl.rows.length === 0) {
        throw Object.assign(new Error('テンプレートが見つかりません'), { status: 404 });
      }

      const v = await client.query(
        `SELECT id, schema_definition, settlement_schema, version_number
         FROM form_template_versions
         WHERE id = $1 AND template_id = $2`,
        [req.params.vid, req.params.id],
      );
      if (v.rows.length === 0) {
        throw Object.assign(new Error('バージョンが見つかりません'), { status: 404 });
      }

      // Deactivate all
      await client.query(
        `UPDATE form_template_versions SET is_active = FALSE WHERE template_id = $1`,
        [req.params.id],
      );

      // Activate target
      await client.query(
        `UPDATE form_template_versions SET is_active = TRUE WHERE id = $1`,
        [req.params.vid],
      );

      // Sync canonical row
      await client.query(
        `UPDATE form_templates
            SET schema_definition = $1,
                settlement_schema = $2,
                updated_at = NOW()
          WHERE id = $3`,
        [JSON.stringify(v.rows[0].schema_definition), v.rows[0].settlement_schema ? JSON.stringify(v.rows[0].settlement_schema) : null, req.params.id],
      );
    });

    void invalidateTemplatesCache();
    void invalidateAdminReferenceCache('templates', 'routes');
    emitAll('TEMPLATE_UPDATED', { templateId: req.params.id });
    res.json({ message: 'バージョンを切り替えました' });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[admin/forms] activate failed:', err);
    res.status(500).json({ error: 'バージョン切替に失敗しました' });
  }
});

// ── PUT /admin/form-templates/:id/departments ── set allowed departments ─────
// Body: { department_ids: string[] }. Empty array = available to all departments.
router.put('/form-templates/:id/departments', async (req: Request, res: Response): Promise<void> => {
  const { department_ids } = req.body as { department_ids?: string[] };
  if (!Array.isArray(department_ids)) {
    res.status(400).json({ error: 'department_ids must be an array' });
    return;
  }
  try {
    await withTransaction(async (client: pg.PoolClient) => {
      await client.query(`DELETE FROM template_permissions WHERE template_id = $1`, [req.params.id]);
      for (const deptId of department_ids) {
        await client.query(
          `INSERT INTO template_permissions (template_id, department_id, requirement_level)
           VALUES ($1, $2, 'MUST')
           ON CONFLICT DO NOTHING`,
          [req.params.id, deptId],
        );
      }
    });
    void invalidateTemplatesCache();
    void invalidateAdminReferenceCache('templates', 'routes');
    emitAll('TEMPLATE_UPDATED', { templateId: req.params.id });
    res.json({ message: '部署設定を更新しました' });
  } catch (err) {
    console.error('[admin/forms] dept permissions failed:', err);
    res.status(500).json({ error: '部署設定の更新に失敗しました' });
  }
});

// ── DELETE /admin/form-templates/:id/versions/:vid ── delete old version ─────
// Blocked if version is currently active or any application references it.
router.delete('/form-templates/:id/versions/:vid', async (req: Request, res: Response): Promise<void> => {
  try {
    await withTransaction(async (client: pg.PoolClient) => {
      const v = await client.query(
        `SELECT is_active FROM form_template_versions
         WHERE id = $1 AND template_id = $2
         FOR UPDATE`,
        [req.params.vid, req.params.id],
      );
      if (v.rows.length === 0) {
        throw Object.assign(new Error('バージョンが見つかりません'), { status: 404 });
      }
      if (v.rows[0].is_active) {
        throw Object.assign(new Error('有効なバージョンは削除できません'), { status: 409 });
      }
      // Any application that still EXISTS (active or archived) pins this version's
      // schema, so it blocks deletion. To free a version, HARD-DELETE its apps
      // (removes the row); archiving only hides them from active queries.
      const refs = await client.query(
        `SELECT COUNT(*)::int AS n FROM applications WHERE template_version_id = $1`,
        [req.params.vid],
      );
      if (refs.rows[0].n > 0) {
        throw Object.assign(
          new Error(`このバージョンは ${refs.rows[0].n} 件の申請で使用されているため削除できません`),
          { status: 409 },
        );
      }
      await client.query(`DELETE FROM form_template_versions WHERE id = $1`, [req.params.vid]);
    });
    res.json({ message: 'バージョンを削除しました' });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[admin/forms] delete version failed:', err);
    res.status(500).json({ error: 'バージョン削除に失敗しました' });
  }
});

// ── DELETE /admin/form-templates/:id ── soft delete (default) ────────────────
// Sets is_active=FALSE. Pass ?hard=true to attempt full delete (blocked if any
// applications reference this template).
router.delete('/form-templates/:id', async (req: Request, res: Response): Promise<void> => {
  const hard = req.query.hard === 'true';
  try {
    // Protected templates cannot be hard-deleted (only deactivated)
    if (hard) {
      const protCheck = await query(
        `SELECT is_protected FROM form_templates WHERE id = $1`,
        [req.params.id],
      );
      if (protCheck.rows[0]?.is_protected) {
        res.status(403).json({ error: 'このフォームは保護されており削除できません。無効化のみ可能です。' });
        return;
      }
    }

    if (!hard) {
      const r = await query(
        `UPDATE form_templates SET is_active = FALSE WHERE id = $1 RETURNING id`,
        [req.params.id],
      );
      if (r.rows.length === 0) {
        res.status(404).json({ error: 'テンプレートが見つかりません' });
        return;
      }
      void invalidateTemplatesCache();
      void invalidateAdminReferenceCache('templates', 'routes');
      emitAll('TEMPLATE_UPDATED', { templateId: req.params.id });
      res.json({ message: 'テンプレートを無効化しました' });
      return;
    }

    // Hard delete — requires zero applications referencing this template
    await withTransaction(async (client: pg.PoolClient) => {
      const refs = await client.query(
        `SELECT COUNT(*)::int AS n FROM applications WHERE template_id = $1`,
        [req.params.id],
      );
      if (refs.rows[0].n > 0) {
        throw Object.assign(
          new Error(`このフォームは ${refs.rows[0].n} 件の申請で使用されているため削除できません（先に無効化のみ可能）`),
          { status: 409 },
        );
      }
      // ON DELETE CASCADE handles form_template_versions, template_permissions, approval_routes
      const r = await client.query(`DELETE FROM form_templates WHERE id = $1 RETURNING id`, [req.params.id]);
      if (r.rows.length === 0) {
        throw Object.assign(new Error('テンプレートが見つかりません'), { status: 404 });
      }
    });
    void invalidateTemplatesCache();
    void invalidateAdminReferenceCache('templates', 'routes');
    emitAll('TEMPLATE_UPDATED', { templateId: req.params.id });
    res.json({ message: 'テンプレートを完全削除しました' });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[admin/forms] delete failed:', err);
    res.status(500).json({ error: '削除に失敗しました' });
  }
});

export default router;
