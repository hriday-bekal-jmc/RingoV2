import { Router, Request, Response } from 'express';
import { query, withTransaction } from '../../config/db';
import { getJsonCache, setJsonCache } from '../../services/cache';
import { validateBody } from '../../middlewares/validate';
import {
  ADMIN_REF_CACHE_TTL_SEC,
  adminRefCacheKey,
} from '../../services/adminReferenceCache';
import { invalidateRoutePreviews, invalidateTemplateChainPreviews } from '../applicationRoutes';
import { emitAll } from '../sseRoutes';
import { allowedStagesForWorkflow } from '../../services/approvalChainService';
import {
  upsertTemplatePatternsSchema, type UpsertTemplatePatternsBody,
  upsertConditionsSchema, type UpsertConditionsBody,
} from '../../schemas/adminSchemas';

const router = Router();

// ─── Templates ────────────────────────────────────────────────────────────────

router.get('/templates', async (_req: Request, res: Response): Promise<void> => {
  try {
    const cacheKey = adminRefCacheKey('templates');
    const cached = await getJsonCache<unknown[]>(cacheKey);
    if (cached) { res.json(cached); return; }

    const result = await query(`SELECT id, code, title_ja FROM form_templates ORDER BY created_at`);
    void setJsonCache(cacheKey, result.rows, ADMIN_REF_CACHE_TTL_SEC);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'テンプレート一覧の取得に失敗しました' });
  }
});

// ─── Template patterns ────────────────────────────────────────────────────────

router.get('/templates/:id/patterns', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(
      `SELECT ftp.id, ftp.pattern_id, ap.name AS pattern_name, ftp.is_default, ftp.priority
       FROM form_template_patterns ftp
       JOIN approval_patterns ap ON ap.id = ftp.pattern_id
       WHERE ftp.template_id = $1
       ORDER BY ftp.is_default DESC, ftp.priority DESC`,
      [req.params.id],
    );
    res.json(r.rows);
  } catch (err) {
    console.error('[admin] template patterns get failed:', err);
    res.status(500).json({ error: 'テンプレートのパターン取得に失敗しました' });
  }
});

router.put('/templates/:id/patterns', validateBody(upsertTemplatePatternsSchema), async (req: Request, res: Response): Promise<void> => {
  const { patterns } = req.body as UpsertTemplatePatternsBody;
  try {
    await withTransaction(async (client) => {
      await client.query(`DELETE FROM form_template_patterns WHERE template_id = $1`, [req.params.id]);
      for (const { pattern_id, is_default, priority } of patterns) {
        await client.query(
          `INSERT INTO form_template_patterns (template_id, pattern_id, is_default, priority)
           VALUES ($1, $2, $3, $4)`,
          [req.params.id, pattern_id, is_default, priority],
        );
      }
    });
    void invalidateRoutePreviews(String(req.params.id));          // legacy route cache
    void invalidateTemplateChainPreviews(String(req.params.id));  // the cache the preview actually reads
    emitAll('ROUTE_CHANGED'); // form's pattern changed → push live refresh to everyone using it

    // Warn (don't block) if any assigned pattern carries slots for a phase this
    // form doesn't run — those steps are silently dropped at submission.
    const wfRes = await query(`SELECT pattern_id FROM form_templates WHERE id = $1`, [req.params.id]);
    const allowed = allowedStagesForWorkflow(Number((wfRes.rows[0] as { pattern_id?: number } | undefined)?.pattern_id ?? 3));
    const bad = await query(
      `SELECT DISTINCT ap.name, s.slot_type
       FROM form_template_patterns ftp
       JOIN approval_pattern_slots aps ON aps.pattern_id = ftp.pattern_id
       JOIN approval_slots s ON s.id = aps.slot_id
       JOIN approval_patterns ap ON ap.id = ftp.pattern_id
       WHERE ftp.template_id = $1 AND s.slot_type <> ALL($2::text[])`,
      [req.params.id, allowed],
    );
    let warning: string | undefined;
    if (bad.rows.length > 0) {
      const names  = [...new Set(bad.rows.map((r: any) => r.name))].join('、');
      const stages = [...new Set(bad.rows.map((r: any) => r.slot_type))].join('/');
      warning = `このフォームでは実行されない段階（${stages}）を含むパターンがあります：${names}。該当ステップは無視されます。`;
    }
    res.json({ message: 'パターンを更新しました', warning });
  } catch (err) {
    console.error('[admin] template patterns upsert failed:', err);
    res.status(500).json({ error: 'パターンの更新に失敗しました' });
  }
});

/**
 * Number fields a condition can compare against, per phase, with the schema's declared
 * amount_field flagged. Powers the 「何と比較するか」 line in the condition editor: an AMOUNT
 * rule silently reads ONE field, and an admin cannot verify a threshold without being told
 * which. Deliberately tiny — the form-builder detail payload would be far heavier.
 */
router.get('/templates/:id/amount-fields', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(
      `SELECT phase, f->>'name' AS name, f->>'label' AS label,
              COALESCE(f->>'amount_field','false') = 'true' AS is_amount_field
         FROM (
           SELECT 'RINGI' AS phase,
                  COALESCE(v.schema_definition, ft.schema_definition) AS s
             FROM form_templates ft
             LEFT JOIN form_template_versions v ON v.template_id = ft.id AND v.is_active = TRUE
            WHERE ft.id = $1
           UNION ALL
           SELECT 'SETTLEMENT',
                  COALESCE(v.settlement_schema, ft.settlement_schema)
             FROM form_templates ft
             LEFT JOIN form_template_versions v ON v.template_id = ft.id AND v.is_active = TRUE
            WHERE ft.id = $1
         ) src, jsonb_path_query(src.s, 'strict $.fields[*] ? (@.type != "repeat_group").** ? (@.type == "number")', '{}', true) f
        WHERE jsonb_typeof(src.s->'fields') = 'array'`,
      [req.params.id],
    );
    res.json(r.rows);
  } catch (err) {
    console.error('[admin] template amount fields get failed:', err);
    res.status(500).json({ error: '金額項目の取得に失敗しました' });
  }
});

/**
 * 重複チェック対象フォーム — every form carrying a marked 利用日, with its field(s).
 *
 * The pool is flat: every listed form is compared against every other listed form, so
 * this list IS the relationship. It exists because the alternative — opening each form
 * in the builder to see whether its dates are marked — makes "which forms are checked
 * against which" unanswerable at a glance.
 *
 * Reads the ACTIVE version, same as /amount-fields: that is the schema a new
 * application will be submitted under, which is what an admin is configuring.
 */
router.get('/claim-date-forms', async (_req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(
      `WITH src AS (
         SELECT ft.code, ft.title_ja, ft.component_type, 'RINGI' AS phase,
                COALESCE(v.schema_definition, ft.schema_definition) AS s
           FROM form_templates ft
           LEFT JOIN form_template_versions v ON v.template_id = ft.id AND v.is_active = TRUE
          WHERE ft.is_active
         UNION ALL
         SELECT ft.code, ft.title_ja, ft.component_type, 'SETTLEMENT',
                COALESCE(v.settlement_schema, ft.settlement_schema)
           FROM form_templates ft
           LEFT JOIN form_template_versions v ON v.template_id = ft.id AND v.is_active = TRUE
          WHERE ft.is_active
       ), leaves AS (
         /* top level */
         SELECT code, title_ja, component_type, phase, f
           FROM src, jsonb_array_elements(src.s->'fields') AS a(f)
          WHERE jsonb_typeof(src.s->'fields') = 'array'
            AND jsonb_typeof(a.f->'fields') IS DISTINCT FROM 'array'
         UNION ALL
         /* one level down — field_group and repeat_group children */
         SELECT code, title_ja, component_type, phase, kid
           FROM src, jsonb_array_elements(src.s->'fields') AS a(f),
                jsonb_array_elements(a.f->'fields') AS b(kid)
          WHERE jsonb_typeof(src.s->'fields') = 'array'
            AND jsonb_typeof(a.f->'fields') = 'array'
       )
       SELECT code, title_ja, component_type, phase,
              f->>'name'       AS name,
              f->>'label'      AS label,
              f->>'claim_date' AS role
         FROM leaves
        WHERE f->>'type' = 'date' AND f->>'claim_date' IS NOT NULL
        ORDER BY title_ja, phase, name`,
    );
    res.json(r.rows);
  } catch (err) {
    console.error('[admin] claim-date forms get failed:', err);
    res.status(500).json({ error: '重複チェック対象の取得に失敗しました' });
  }
});

// ─── Template conditions ──────────────────────────────────────────────────────

router.get('/templates/:id/conditions', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(
      `SELECT ac.id, ac.pattern_id, ap.name AS pattern_name,
              ac.user_id, u.full_name AS user_name,
              ac.condition_type, ac.condition_value,
              ac.stop_at_slot_id, s.label_ja AS stop_at_label,
              s.slot_type AS stop_at_slot_type,
              ac.skip_phase, ac.amount_field_name, ac.dept_scope
       FROM approval_conditions ac
       LEFT JOIN approval_patterns ap ON ap.id = ac.pattern_id
       /* LEFT: a skip-phase rule has no stop slot, and an INNER JOIN would hide it. */
       LEFT JOIN approval_slots s ON s.id = ac.stop_at_slot_id
       LEFT JOIN users u ON u.id = ac.user_id
       WHERE ac.template_id = $1
       ORDER BY s.sort_order NULLS FIRST, ac.user_id NULLS LAST`,
      [req.params.id],
    );
    res.json(r.rows);
  } catch (err) {
    console.error('[admin] template conditions get failed:', err);
    res.status(500).json({ error: '条件の取得に失敗しました' });
  }
});

router.put('/templates/:id/conditions', validateBody(upsertConditionsSchema), async (req: Request, res: Response): Promise<void> => {
  const { conditions } = req.body as UpsertConditionsBody;
  try {
    await withTransaction(async (client) => {
      await client.query(`DELETE FROM approval_conditions WHERE template_id = $1`, [req.params.id]);
      for (const c of conditions) {
        await client.query(
          `INSERT INTO approval_conditions
             (template_id, pattern_id, user_id, condition_type, condition_value,
              stop_at_slot_id, skip_phase, amount_field_name, dept_scope)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            req.params.id,
            // NULL = applies to every pattern this template uses (migration 098).
            c.pattern_id ?? null,
            c.user_id ?? null,
            c.condition_type,
            c.condition_value,
            // Exactly one of these is set; the DB CHECK enforces it too.
            c.stop_at_slot_id ?? null,
            c.skip_phase ?? null,
            // Only meaningful for AMOUNT rules; NULL = the schema's amount_field.
            c.condition_type.startsWith('AMOUNT') ? (c.amount_field_name ?? null) : null,
            // Department AND-scope (migration 100). A DEPT_* rule already names its own
            // departments, so a scope there would be a second, contradictable copy of the same
            // fact — dropped rather than stored. '' is normalised to NULL = every department.
            c.condition_type.startsWith('DEPT') ? null : (c.dept_scope || null),
          ],
        );
      }
    });
    // Conditions change which approvers actually run, so the cached chain previews and every
    // open editor must be refreshed — otherwise a saved rule appears to do nothing until a
    // reload, which is indistinguishable from the rule being broken.
    void invalidateRoutePreviews(String(req.params.id));
    void invalidateTemplateChainPreviews(String(req.params.id));
    emitAll('ROUTE_CHANGED');
    res.json({ message: '条件を更新しました' });
  } catch (err) {
    console.error('[admin] template conditions upsert failed:', err);
    res.status(500).json({ error: '条件の更新に失敗しました' });
  }
});

export default router;
