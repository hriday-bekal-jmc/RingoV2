import { Router, Request, Response } from 'express';
import { query, pool, withTransaction } from '../config/db';
import { requireAuth } from '../middlewares/authMiddleware';
import { assertCanReadApp, isMasterAdmin } from '../middlewares/authz';
import { can } from '../services/capabilities';
import { mutationLimiter } from '../middlewares/rateLimit';
import { skipStepsThroughApplicant, type ResolvedStep } from '../services/approvalStepService';
import { resolveChainFromUserSlots, previewChainForUser, type SlotType } from '../services/approvalChainService';
import { applyComputedFormData, validateFormData, validationFailure } from '../services/formValidation';
import { insertOutboxEvent } from '../services/eventOutbox';
import { deleteFilesForApplication, claimFilesForApplication } from '../services/fileCleanup';
import { computeApplicationRecipients } from '../services/eventRecipients';
import { invalidateDashboardCache }  from '../services/dashboardCache';
import { getJsonCache, setJsonCache, invalidateCachePattern } from '../services/cache';
import { notifyApplicationEvent }   from '../services/notificationService';
import { decodeCursor, encodeCursor, parsePageLimit } from '../services/pagination';
import { extractRowPreview } from '../services/rowPreview';
import { findDuplicateClaims, currentClaimIntervals } from '../services/duplicateClaims';
import { buildComputeContext, routeMapsFor } from '../services/computeContext';
import { ensureApplicationNumber, nextApplicationNumber } from '../services/applicationNumber';
import { stampReceiptNumbers, receiptNumbersForFiles } from '../services/receiptNumbers';
import { validateBody } from '../middlewares/validate';
import {
  canCancelApplication, canWithdrawSettlement, canCloseUnsettled, lifecycleActions, SETTLEMENT_RETURNED_SQL,
} from '../services/settlementLifecycle';

const ROUTE_PREVIEW_HARD_TTL = 7200; // 2 h — routes almost never change

/** Called by adminRoutes when any route/step is mutated (legacy system). */
export async function invalidateRoutePreviews(templateId: string): Promise<void> {
  await invalidateCachePattern(`route-preview:${templateId}:*`);
}

/* Route-preview cache key — FIXED 4-segment schema
   `chain-preview:v<shape>:<user>:<template>:<pattern>` so each dimension sits in a
   known position and a single glob invalidates it reliably.

   THE VERSION SEGMENT is not decoration. Redis outlives a deploy, so when the shape
   of this payload changes the old entries are still there and still served — for the
   whole TTL, to everyone. That is what happened when steps gained `inactive`: the
   route kept rendering without the greying because the answer came from an entry
   written by the previous build. Bump this whenever the response shape changes; it
   costs one cold recompute and removes an entire class of "it works locally".

   v2: steps carry `inactive` / `inactive_reason`, and the response carries
       `amount_dependent` (conditional route greying). */
const CHAIN_PREVIEW_SHAPE = 'v2';

export const chainPreviewKey = (userId: string, templateId: string, patternId?: string): string =>
  `chain-preview:${CHAIN_PREVIEW_SHAPE}:${userId}:${templateId}:${patternId ?? 'all'}`;

/** Invalidate every cached route preview for one applicant (slot-assignment change). */
export async function invalidateUserChainPreviews(userId: string): Promise<void> {
  /* Matches the CURRENT key layout only. Entries written by a previous shape version
     sit in a different segment layout and are not matched — they are orphaned by the
     bump and expire on their own inside the 5-minute TTL, which is why the TTL is
     short. Verified: a `chain-preview:<user>:…` key from before the version segment
     is NOT matched by this glob. */
  await invalidateCachePattern(`chain-preview:*:${userId}:*`);
}

/** Invalidate every cached route preview that used one pattern (pattern definition change). */
export async function invalidatePatternChainPreviews(patternId: string): Promise<void> {
  await invalidateCachePattern(`chain-preview:*:*:*:${patternId}`);
}

/** Invalidate every cached route preview for one template (its pattern assignment changed). */
export async function invalidateTemplateChainPreviews(templateId: string): Promise<void> {
  await invalidateCachePattern(`chain-preview:*:*:${templateId}:*`);
}

/**
 * Durable "your route changed" notification. Written to the transactional outbox
 * INSIDE the caller's tx so it commits atomically with the slot change — the
 * poller then publishes it (at-least-once, replayable via Last-Event-ID), and
 * each recipient's client refetches its route preview live. Pair with
 * invalidateUserChainPreviews() after commit so the refetch recomputes fresh.
 */
export async function emitRouteChangedOutbox(client: pg.PoolClient, userIds: string[]): Promise<void> {
  if (userIds.length === 0) return;
  await insertOutboxEvent(client, {
    event_type:         'ROUTE_CHANGED',
    entity_type:        'user',
    recipient_user_ids: userIds,
  });
}
import {
  createApplicationSchema, type CreateApplicationBody,
  saveApplicationSchema, type SaveApplicationBody,
  submitApplicationSchema, type SubmitApplicationBody,
  startSettlementSchema, type StartSettlementBody,
  submitSettlementSchema, type SubmitSettlementBody,
  adminSubmitSchema, type AdminSubmitBody,
} from '../schemas/applicationSchemas';
import type pg from 'pg';

const router = Router();
router.use(requireAuth);
// Per-IP cap of 300 req/min — protects DB from runaway clients
router.use(mutationLimiter);

type ApprovalStage = 'RINGI' | 'SETTLEMENT';

// CONFIRM (確認) is always the FINAL acknowledgment phase of the workflow:
//   pattern 1 (ringi-only)        → confirm runs after ringi
//   pattern 2/3 (has settlement)  → confirm runs after settlement, before accounting
// So attach CONFIRM to the SETTLEMENT chain always; to RINGI only for pattern 1.
function stageFilterFor(routeStage: ApprovalStage, patternId: number): SlotType[] {
  if (routeStage === 'SETTLEMENT') return ['SETTLEMENT', 'SETTLE_MGR', 'CONFIRM'];
  return patternId === 1 ? ['RINGI', 'CONFIRM'] : ['RINGI'];
}

// Resolve the headline amount for a form submission.
// Used to populate settlements.expected_amount / actual_amount so the accounting page sees the total.
//
// Detection order (first hit wins):
//   1. Explicit `amount_field: true` on any number field (admin-designated in form builder)
//   2. Last `computed: true` number field that has a `formula` (most-derived formula result)
//   3. Explicit `grand_total` key in formData (transportation form convention)
//   4. Last `computed: true` number field with `sum_target` (aggregated total)
//   5. Last `computed: true` number field (any)
//   6. First plain number field
//   7. 0 (no numeric fields found)
/* applicantDailyRate used to live here and each route built its own
   `{ _daily_rate }` literal — which is why four 稟議 paths had none at all.
   It is now one branch of services/computeContext.ts; see that file's header
   for why a missing context value is silent rather than loud. */

interface AmountField {
  name: string; type: string;
  computed?: boolean; sum_target?: string; formula?: string; amount_field?: boolean;
}
function detectSettlementAmount(
  schema:   { fields?: AmountField[] } | null | undefined,
  formData: Record<string, unknown>,
): number {
  const num = (v: unknown): number => {
    const n = typeof v === 'number' ? v : parseFloat(String(v ?? 0));
    return isFinite(n) ? n : 0;
  };
  const fields = (schema?.fields ?? []).filter((f) => f.type === 'number');
  // 1. Explicit designation
  const explicit = fields.filter((f) => f.amount_field);
  if (explicit.length > 0) return num(formData[explicit[explicit.length - 1].name]);
  // 2. Formula-based computed (last = most derived)
  const formulaComputed = fields.filter((f) => f.computed && f.formula);
  if (formulaComputed.length > 0) return num(formData[formulaComputed[formulaComputed.length - 1].name]);
  // 3. grand_total convention
  if (formData.grand_total != null) return num(formData.grand_total);
  // 4. Sum-target computed (last)
  const sumComputed = fields.filter((f) => f.computed && f.sum_target);
  if (sumComputed.length > 0) return num(formData[sumComputed[sumComputed.length - 1].name]);
  // 5. Any computed (last)
  const anyComputed = fields.filter((f) => f.computed);
  if (anyComputed.length > 0) return num(formData[anyComputed[anyComputed.length - 1].name]);
  // 6. First number field
  if (fields.length > 0) return num(formData[fields[0].name]);
  return 0;
}

async function finalizeStageWithoutApprovalSteps(
  client: pg.PoolClient,
  appId: string,
  stage: ApprovalStage,
): Promise<{ id: string; status: string; application_number: string | null }> {
  const appNumber = await nextApplicationNumber(client, appId);
  let status: string;
  if (stage === 'SETTLEMENT') {
    status = 'SETTLEMENT_APPROVED';
  } else {
    // Pattern 1 = ringi-only: no settlement phase → complete immediately
    const ptRes = await client.query(
      `SELECT ft.pattern_id FROM applications a JOIN form_templates ft ON ft.id = a.template_id WHERE a.id = $1`,
      [appId],
    );
    const patternId: number = ptRes.rows[0]?.pattern_id ?? 1;
    status = patternId === 1 ? 'COMPLETED' : 'APPROVED';
  }
  const completedNow = status === 'COMPLETED';
  const appRes = await client.query(
    `UPDATE applications
     SET status = $2,
         application_number = COALESCE(application_number, $3),
         updated_at = CURRENT_TIMESTAMP
         ${completedNow ? ', completed_at = CURRENT_TIMESTAMP' : ''}
     WHERE id = $1
     RETURNING id, status, application_number`,
    [appId, status, appNumber],
  );
  return appRes.rows[0] as { id: string; status: string; application_number: string | null };
}

async function insertApprovalSteps(
  client: pg.PoolClient,
  appId: string,
  stage: ApprovalStage,
  steps: ResolvedStep[],
  offset = 0,
): Promise<void> {
  if (steps.length === 0) return;
  // Single bulk INSERT — one round-trip regardless of step count
  const values: unknown[] = [];
  const placeholders = steps.map((s, i) => {
    /* STRIDE MUST EQUAL THE COLUMN COUNT. Nine columns, so i * 9. TypeScript cannot
       check this — a mismatch shifts every row's values one place and corrupts the
       whole route silently. Count the list below before changing either. */
    const base = i * 9;
    // `stage` = the phase group this chain was inserted under (RINGI | SETTLEMENT) — every
    // stage-scoped query depends on it. `slot_type` = the slot the step actually came from
    // (…| SETTLE_MGR | CONFIRM), which distinguishes 精算管理 from 確認必須 in the timeline.
    // `payment_entry` = this step must collect 振込予定日 / 金額調整 (migration 123).
    values.push(appId, offset + s.step_order, stage, s.stage, s.approver_id, s.label, s.action_type, i === 0 ? 'PENDING' : 'WAITING', s.payment_entry ?? false);
    return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9})`;
  });
  await client.query(
    `INSERT INTO approval_steps (application_id, step_order, stage, slot_type, approver_id, label, action_type, status, payment_entry)
     VALUES ${placeholders.join(', ')}`,
    values,
  );
}

// GET /applications/route-preview?template_id=X&pattern_id=Y (optional)
// Returns the chain this user would see for the given template + pattern.
// Chain is per-user (slot assignments differ per person), cached 5 min.
router.get('/route-preview', async (req: Request, res: Response): Promise<void> => {
  const { template_id, template_code, pattern_id, amount } = req.query as
    { template_id?: string; template_code?: string; pattern_id?: string; amount?: string };
  const applicantId = req.user!.id;

  /* `template_code` exists so the NEW APPLICATION page can stop waiting.
     The route is /applications/new/:code, so the code is known from the very first
     render while the UUID is not — it arrives with GET /templates/:code. Requiring the
     id made this a two-step waterfall (template → then route), and the 承認ルート card
     could not start loading until the first request came back.
     With the code, both fire in parallel on mount. template_id keeps working for every
     existing caller, which already holds an id. */
  if (!template_id && !template_code) {
    res.status(400).json({ error: 'template_id or template_code required' });
    return;
  }

  /* `amount` lets the preview resolve AMOUNT_LT / AMOUNT_GTE conditions while the user
     is still typing, so a route that shortens at 1万円 shortens on screen as they enter
     the figure. It is intentionally NOT part of the cache key: keying on it would mint a
     Redis entry per keystroke-settled value and evict everything else. Instead a request
     that carries an amount bypasses the cache and recomputes — a handful of indexed
     selects — while the plain, far more frequent amount-less call stays cached for 5 min.
     The client debounces, so this is a couple of requests per form, not per character. */
  const liveAmount = amount != null && amount !== '' && Number.isFinite(Number(amount))
    ? Number(amount)
    : null;
  try {
    /* Resolve the code first when that is what we were given. One indexed lookup on a
       24-row table; the cache key is built from the ID either way so a code-addressed
       call and an id-addressed call share one cache entry rather than minting two. */
    let templateId = template_id;
    if (!templateId) {
      const r = await query(`SELECT id FROM form_templates WHERE code = $1`, [template_code]);
      if (r.rows.length === 0) { res.status(404).json({ error: 'フォームが見つかりません' }); return; }
      templateId = r.rows[0].id as string;
    }

    const cacheKey = chainPreviewKey(applicantId, templateId, pattern_id);
    const cached = liveAmount == null ? await getJsonCache(cacheKey) : null;
    if (cached) { res.json(cached); return; }

    const client = await pool.connect();
    try {
      const preview = await previewChainForUser(client, applicantId, templateId, pattern_id, liveAmount);

      const applicantTrim = skipStepsThroughApplicant(preview.steps, applicantId);
      const result = {
        routes: [{
          id:           preview.pattern_id,
          name:         preview.pattern_name,
          is_default:   true,
          steps:        applicantTrim.steps,
          skipped_steps: applicantTrim.skipped_steps,
        }],
        all_patterns:        preview.all_patterns,
        department_has_route: preview.steps.length > 0 || preview.all_patterns.length > 0,
        unassigned_slots:    preview.unassigned_slots,
        /* An AMOUNT rule exists that this response could not decide — the UI says so
           rather than implying the drawn route is final. */
        amount_dependent:    preview.amount_dependent,
      };
      /* Only the amount-less answer is cacheable; see the note on liveAmount above. */
      if (liveAmount == null) void setJsonCache(cacheKey, result, 300);
      res.json(result);
    } finally {
      client.release();
    }
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status === 422) { res.status(422).json({ error: e.message }); return; }
    console.error('[applications] route-preview failed:', err);
    res.status(500).json({ error: 'ルートの取得に失敗しました' });
  }
});

// POST /applications/draft — save a draft (no approval steps, no route required)
router.post('/draft', validateBody(createApplicationSchema), async (req: Request, res: Response): Promise<void> => {
  const { template_id, form_data } = req.body as CreateApplicationBody;
  try {
    const applicant_id = req.user!.id;
    const result = await withTransaction(async (client: pg.PoolClient) => {
      // Capture active version at draft creation — locks schema to what user is editing
      const verRes = await client.query(
        `SELECT v.id, v.schema_definition, t.component_type
           FROM form_template_versions v JOIN form_templates t ON t.id = v.template_id
          WHERE v.template_id = $1 AND v.is_active = TRUE LIMIT 1`,
        [template_id],
      );
      const versionId = verRes.rows[0]?.id ?? null;
      const draftCtx = await buildComputeContext(client, applicant_id, form_data);
      const normalizedFormData = applyComputedFormData(verRes.rows[0]?.schema_definition, form_data, draftCtx, verRes.rows[0]?.component_type, 'ringi');
      const appRes = await client.query(
        `INSERT INTO applications (applicant_id, template_id, template_version_id, form_data, status)
         VALUES ($1, $2, $3, $4::jsonb, 'DRAFT')
         RETURNING id, status`,
        [applicant_id, template_id, versionId, JSON.stringify(normalizedFormData)],
      );
      const app = appRes.rows[0] as { id: string; status: string };
      await claimFilesForApplication(client, app.id, applicant_id, normalizedFormData);
      await insertOutboxEvent(client, {
        event_type:         'APPLICATION_CHANGED',
        entity_type:        'application',
        entity_id:          app.id,
        recipient_user_ids: [applicant_id],
        payload:            { type: 'draft_create', applicationId: app.id },
      });
      return app;
    });
    res.status(201).json({ message: '下書きを保存しました', application: result, draft: true });
  } catch (err) {
    console.error('[applications] draft save failed:', err);
    res.status(500).json({ error: '下書きの保存に失敗しました' });
  }
});

// PATCH /applications/:id — update form_data for DRAFT or RETURNED applications
router.patch('/:id', validateBody(saveApplicationSchema), async (req: Request, res: Response): Promise<void> => {
  const { form_data } = req.body as SaveApplicationBody;
  const applicant_id = req.user!.id;
  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      const schemaRes = await client.query(
        `SELECT COALESCE(v.schema_definition, active_v.schema_definition) AS schema_definition, t.component_type
         FROM applications a
         JOIN form_templates t ON t.id = a.template_id
         LEFT JOIN form_template_versions v ON v.id = a.template_version_id
         LEFT JOIN LATERAL (
           SELECT schema_definition
           FROM form_template_versions
           WHERE template_id = a.template_id AND is_active = TRUE
           LIMIT 1
         ) active_v ON TRUE
         WHERE a.id = $1 AND a.applicant_id = $2 AND a.status IN ('DRAFT', 'RETURNED')`,
        [req.params.id, applicant_id],
      );
      const patchCtx = await buildComputeContext(client, applicant_id, form_data);
      const normalizedFormData = applyComputedFormData(schemaRes.rows[0]?.schema_definition, form_data, patchCtx, schemaRes.rows[0]?.component_type, 'ringi');
      const appRes = await client.query(
        `UPDATE applications
         SET form_data = $1::jsonb, updated_at = CURRENT_TIMESTAMP
         WHERE id = $2 AND applicant_id = $3 AND status IN ('DRAFT', 'RETURNED')
         RETURNING id, status`,
        [JSON.stringify(normalizedFormData), req.params.id, applicant_id],
      );
      if (appRes.rows.length === 0) {
        throw Object.assign(new Error('申請が見つかりません（または編集権限がありません）'), { status: 404 });
      }
      const app = appRes.rows[0] as { id: string; status: string };
      await claimFilesForApplication(client, app.id, applicant_id, normalizedFormData);
      /* 領収書番号 (migration 143) — a RETURNED edit already has its 申請番号; a draft
         does not, and is numbered on its first 提出. */
      await stampReceiptNumbers(client, app.id);
      const recipients = await computeApplicationRecipients(client, app.id);
      await insertOutboxEvent(client, {
        event_type:         'APPLICATION_CHANGED',
        entity_type:        'application',
        entity_id:          app.id,
        recipient_user_ids: recipients,
        payload:            { type: 'form_update', applicationId: app.id },
      });
      return app;
    });
    res.json({ message: '申請を更新しました', application: result });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message, errors: (e as { errors?: unknown }).errors }); return; }
    console.error('[applications] update failed:', err);
    res.status(500).json({ error: '申請の更新に失敗しました' });
  }
});

// ── 差し戻し中の一時保存 (migration 150) ──────────────────────────────────────────
// PUT    /applications/:id/pending-edit  { phase, data }  save the applicant's work copy
// DELETE /applications/:id/pending-edit                   「一時保存を破棄」
//
// Applicant only, RETURNED only, and only for the phase that was actually returned.
// form_data / settlement_data are NOT touched — approvers keep seeing what they returned.
// Values are recomputed like any save (client values are untrusted) but NOT validated:
// a work copy is allowed to be half-finished; /resubmit* validates.
router.put('/:id/pending-edit', async (req: Request, res: Response): Promise<void> => {
  const body = (req.body ?? {}) as { phase?: unknown; data?: unknown };
  const phase = body.phase === 'ringi' || body.phase === 'settlement' ? body.phase : null;
  const data = body.data;
  if (!phase || !data || typeof data !== 'object' || Array.isArray(data)) {
    res.status(400).json({ error: 'phase と data を指定してください' }); return;
  }
  const applicant_id = req.user!.id;
  try {
    const savedAt = await withTransaction(async (client: pg.PoolClient) => {
      const r = await client.query(
        `SELECT t.pattern_id, t.component_type,
                COALESCE(v.schema_definition, t.schema_definition)   AS schema_definition,
                COALESCE(v.settlement_schema, t.settlement_schema)   AS settlement_schema,
                ${SETTLEMENT_RETURNED_SQL('a')}                      AS settlement_returned
           FROM applications a
           JOIN form_templates t ON t.id = a.template_id
           LEFT JOIN form_template_versions v ON v.id = a.template_version_id
          WHERE a.id = $1 AND a.applicant_id = $2 AND a.status = 'RETURNED'
          FOR UPDATE OF a`,
        [req.params.id, applicant_id],
      );
      const row = r.rows[0] as { pattern_id: number; component_type: string | null; schema_definition: unknown;
                                 settlement_schema: unknown; settlement_returned: boolean } | undefined;
      if (!row) throw Object.assign(new Error('差し戻し中の申請が見つかりません'), { status: 404 });
      if ((phase === 'settlement') !== row.settlement_returned) {
        throw Object.assign(new Error('差し戻されたフェーズと一時保存のフェーズが一致しません'), { status: 409 });
      }
      /* Same schema choice as /resubmit-settlement: direct settlement (pattern 2) keeps its
         settlement fields in schema_definition. */
      const schema = phase === 'settlement' && row.pattern_id !== 2 ? row.settlement_schema : row.schema_definition;
      const ctx = await buildComputeContext(client, applicant_id, data as Record<string, unknown>);
      const normalized = applyComputedFormData(schema as never, data as Record<string, unknown>, ctx, row.component_type, phase);
      const u = await client.query(
        `UPDATE applications
            SET pending_edit = jsonb_build_object('phase', $2::text, 'data', $3::jsonb), pending_edit_at = NOW()
          WHERE id = $1
          RETURNING pending_edit_at`,
        [req.params.id, phase, JSON.stringify(normalized)],
      );
      /* Files picked while editing must be linked now, or the hourly orphan sweep deletes
         them before 再提出. */
      await claimFilesForApplication(client, String(req.params.id), applicant_id, normalized);
      return u.rows[0].pending_edit_at as string;
    });
    res.json({ message: '一時保存しました', pending_edit_at: savedAt });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[applications] pending-edit save failed:', err);
    res.status(500).json({ error: '一時保存に失敗しました' });
  }
});

router.delete('/:id/pending-edit', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(
      `UPDATE applications SET pending_edit = NULL, pending_edit_at = NULL
        WHERE id = $1 AND applicant_id = $2 AND status = 'RETURNED'
        RETURNING id`,
      [req.params.id, req.user!.id],
    );
    if (r.rows.length === 0) { res.status(404).json({ error: '差し戻し中の申請が見つかりません' }); return; }
    res.json({ message: '一時保存を破棄しました' });
  } catch (err) {
    console.error('[applications] pending-edit discard failed:', err);
    res.status(500).json({ error: '一時保存の破棄に失敗しました' });
  }
});

// POST /applications/:id/resubmit — RETURNED → PENDING_APPROVAL (fresh approval steps)
router.post('/:id/resubmit', validateBody(submitApplicationSchema), async (req: Request, res: Response): Promise<void> => {
  const { form_data, pattern_id: chosen_pattern_id } = req.body as SubmitApplicationBody;
  const dupNote = (req.body as SubmitApplicationBody).duplicate_note?.trim() || null;
  const applicant_id = req.user!.id;
  const department_id = req.user!.department_id;

  if (!department_id) { res.status(422).json({ error: '部署が設定されていません' }); return; }

  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      // Lock RETURNED application owned by applicant
      const appRes = await client.query(
        `SELECT a.id, a.template_id, t.pattern_id FROM applications a
         JOIN form_templates t ON t.id = a.template_id
         WHERE a.id = $1 AND a.applicant_id = $2 AND a.status = 'RETURNED' FOR UPDATE OF a`,
        [req.params.id, applicant_id],
      );
      if (appRes.rows.length === 0) {
        throw Object.assign(new Error('差し戻し済み申請が見つかりません'), { status: 404 });
      }
      const { template_id, pattern_id } = appRes.rows[0] as {
        template_id: string; pattern_id: number;
      };
      /* 一時保存 (migration 150) has done its job once 再提出 goes through. Same transaction:
         a failed resubmit rolls this back and the applicant's work copy survives. */
      await client.query(`UPDATE applications SET pending_edit = NULL, pending_edit_at = NULL WHERE id = $1`, [req.params.id]);
      const schemaRes = await client.query(
        `SELECT COALESCE(v.schema_definition, active_v.schema_definition) AS schema_definition, t.component_type
         FROM applications a
         JOIN form_templates t ON t.id = a.template_id
         LEFT JOIN form_template_versions v ON v.id = a.template_version_id
         LEFT JOIN LATERAL (
           SELECT schema_definition
           FROM form_template_versions
           WHERE template_id = a.template_id AND is_active = TRUE
           LIMIT 1
         ) active_v ON TRUE
         WHERE a.id = $1`,
        [req.params.id],
      );
      const resubmitFormCtx = form_data
        ? await buildComputeContext(client, applicant_id, form_data)
        : undefined;
      const normalizedFormData = form_data
        ? applyComputedFormData(schemaRes.rows[0]?.schema_definition, form_data, resubmitFormCtx, schemaRes.rows[0]?.component_type, 'ringi')
        : undefined;
      if (normalizedFormData && schemaRes.rows[0]?.schema_definition) {
        const errors = validateFormData(schemaRes.rows[0].schema_definition, normalizedFormData,
          { componentType: schemaRes.rows[0].component_type, phase: 'ringi' });
        if (errors.length > 0) {
          throw validationFailure(errors);
        }
      }

      // Resolve chain via User × Pattern model
      const { steps: rawSteps, patternId: resolvedPatternId } = await resolveChainFromUserSlots(client, {
        applicantId:    applicant_id,
        departmentId:   department_id,
        applicantRole:  req.user!.role,
        templateId:     template_id,
        formData:       typeof form_data === 'object' && form_data ? form_data : {},
        patternId:      chosen_pattern_id ?? undefined,
        stageFilter:    stageFilterFor('RINGI', pattern_id),
      });
      const routePolicy = skipStepsThroughApplicant(rawSteps, applicant_id);
      const resolvedSteps = routePolicy.steps;

      // Determine step_order offset (100 per round, so history is preserved in order)
      const maxRes = await client.query(
        `SELECT COALESCE(MAX(step_order), 0) AS max_ord
         FROM approval_steps WHERE application_id = $1 AND stage = 'RINGI'`,
        [req.params.id],
      );
      const maxOrd = Number((maxRes.rows[0] as { max_ord: number }).max_ord);
      const offset = Math.ceil((maxOrd + 1) / 100) * 100; // next hundred boundary: 100, 200, …

      // Remove dead-branch steps (PENDING/WAITING/CANCELLED — no history value).
      // RETURNED steps are kept as audit history.
      await client.query(
        `DELETE FROM approval_steps
         WHERE application_id = $1 AND stage = 'RINGI' AND status IN ('PENDING', 'WAITING', 'CANCELLED')`,
        [req.params.id],
      );

      // Update application (optionally save updated form_data)
      if (normalizedFormData) {
        await client.query(
          `UPDATE applications
           SET status = 'PENDING_APPROVAL', approval_pattern_id = $1,
               submitted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP,
               form_data = $2::jsonb, duplicate_note = COALESCE($4, duplicate_note)
           WHERE id = $3`,
          [resolvedPatternId, JSON.stringify(normalizedFormData), req.params.id, dupNote],
        );
      } else {
        await client.query(
          `UPDATE applications
           SET status = 'PENDING_APPROVAL', approval_pattern_id = $1,
               submitted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP,
               duplicate_note = COALESCE($3, duplicate_note)
           WHERE id = $2`,
          [resolvedPatternId, req.params.id, dupNote],
        );
      }

      if (normalizedFormData) {
        await claimFilesForApplication(client, String(req.params.id), applicant_id, normalizedFormData);
      }

      // Backward compat: assign number if not already set (older apps lacked one until approval)
      const assignedNumber = await ensureApplicationNumber(client, String(req.params.id));
      await stampReceiptNumbers(client, String(req.params.id));   // 領収書番号 (143)

      let finalApp: { id: string; status: string; application_number: string | null } | null = null;
      if (resolvedSteps.length > 0) {
        await insertApprovalSteps(client, String(req.params.id), 'RINGI', resolvedSteps, offset);
      } else {
        finalApp = await finalizeStageWithoutApprovalSteps(client, String(req.params.id), 'RINGI');
      }

      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($3, 'RESUBMIT', 'application', $1, $2::jsonb)`,
        [req.params.id, JSON.stringify({
          pattern_id: resolvedPatternId,
          offset,
          steps: resolvedSteps.length,
          skipped_steps: routePolicy.skipped_steps,
          skipped_through_step_order: routePolicy.skipped_through_step_order,
          auto_approved: resolvedSteps.length === 0,
        }), req.user!.id],
      );

      const appId = String(req.params.id);
      const recipients = await computeApplicationRecipients(client, appId);
      await insertOutboxEvent(client, {
        event_type:         'APPLICATION_SUBMITTED',
        entity_type:        'application',
        entity_id:          appId,
        recipient_user_ids: recipients,
        payload:            { type: 'resubmit', applicationId: appId },
      });

      return {
        id: req.params.id,
        status: finalApp?.status ?? 'PENDING_APPROVAL',
        application_number: finalApp?.application_number ?? assignedNumber,
        round_offset: offset,
        total_steps: resolvedSteps.length,
        skipped_steps: routePolicy.skipped_steps,
        _recipients: recipients,
      };
    });

    invalidateDashboardCache((result as any)._recipients ?? []);
    res.json({ message: '再提出しました', application: result });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message, errors: (e as { errors?: unknown }).errors }); return; }
    console.error('[applications] resubmit failed:', err);
    res.status(500).json({ error: '再提出に失敗しました' });
  }
});

// POST /applications/:id/submit — convert DRAFT → PENDING_APPROVAL with approval steps
router.post('/:id/submit', async (req: Request, res: Response): Promise<void> => {
  const { pattern_id: chosen_pattern_id, duplicate_note } = req.body as { pattern_id?: string; duplicate_note?: unknown };
  /* 重複の理由（任意）— the same optional note 新規申請 sends, now that submitting a 下書き
     shows the duplicate warning too. Shown to the approver. */
  const dupNote = typeof duplicate_note === 'string' ? duplicate_note.trim().slice(0, 500) || null : null;
  const applicant_id = req.user!.id;
  const department_id = req.user!.department_id;

  if (!department_id) { res.status(422).json({ error: '部署が設定されていません。管理者にお問い合わせください。' }); return; }

  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      // Load and lock the draft (join template to know pattern_id + component_type)
      const draftRes = await client.query(
        `SELECT a.id, a.status, a.template_id, a.form_data, t.pattern_id, t.component_type
         FROM applications a JOIN form_templates t ON t.id = a.template_id
         WHERE a.id = $1 AND a.applicant_id = $2 AND a.status = 'DRAFT' FOR UPDATE`,
        [req.params.id, applicant_id],
      );
      if (draftRes.rows.length === 0) {
        throw Object.assign(new Error('下書きが見つかりません'), { status: 404 });
      }
      const draftRow = draftRes.rows[0] as {
        template_id: string; pattern_id: number; component_type: string | null;
        form_data: Record<string, unknown> | null;
      };
      const template_id        = draftRow.template_id;
      const isDirectSettlement = draftRow.pattern_id === 2;
      const routeStage: ApprovalStage = isDirectSettlement ? 'SETTLEMENT' : 'RINGI';

      // Resolve chain via User × Pattern model
      const { steps: rawSubmitSteps, patternId: resolvedPatternId } = await resolveChainFromUserSlots(client, {
        applicantId:   applicant_id,
        departmentId:  department_id,
        applicantRole: req.user!.role,
        templateId:    template_id,
        // The draft's real answers, NOT {} — an AMOUNT condition compares against the form
        // data, so passing an empty object made every amount rule silently fail to match and
        // the route ran full length. The same application submitted directly (not via a
        // draft) DID apply the rule, so one form produced two different routes depending on
        // how it was submitted.
        formData:      draftRow.form_data ?? {},
        patternId:     chosen_pattern_id ?? undefined,
        stageFilter:   stageFilterFor(routeStage, draftRow.pattern_id),
      });
      const submitRoutePolicy = skipStepsThroughApplicant(rawSubmitSteps, applicant_id);
      const resolvedSubmitSteps = submitRoutePolicy.steps;

      // Update application: pattern_id=2 → PENDING_SETTLEMENT + settlement_submitted_at, else PENDING_APPROVAL
      const initialStatus = isDirectSettlement ? 'PENDING_SETTLEMENT' : 'PENDING_APPROVAL';
      await client.query(
        `UPDATE applications
         SET status = $3, approval_pattern_id = $2,
             submitted_at = CURRENT_TIMESTAMP,
             settlement_submitted_at = CASE WHEN $4 THEN CURRENT_TIMESTAMP ELSE settlement_submitted_at END,
             duplicate_note = COALESCE($5, duplicate_note)
         WHERE id = $1`,
        [req.params.id, resolvedPatternId, initialStatus, isDirectSettlement, dupNote],
      );

      const assignedNumber = await ensureApplicationNumber(client, String(req.params.id));
      await stampReceiptNumbers(client, String(req.params.id));   // 領収書番号 (143)

      let finalApp: { id: string; status: string; application_number: string | null } | null = null;
      if (resolvedSubmitSteps.length > 0) {
        await insertApprovalSteps(client, String(req.params.id), routeStage, resolvedSubmitSteps);
      } else {
        finalApp = await finalizeStageWithoutApprovalSteps(client, String(req.params.id), routeStage);
      }

      // Auto-create settlements row for pattern_id=2 (matches POST / behaviour)
      if (isDirectSettlement) {
        const fdRes = await client.query(
          `SELECT a.form_data, COALESCE(v.schema_definition, t.schema_definition) AS schema_def
           FROM applications a
           JOIN form_templates t ON t.id = a.template_id
           LEFT JOIN form_template_versions v ON v.id = a.template_version_id
           WHERE a.id = $1`,
          [req.params.id],
        );
        const fdRow = fdRes.rows[0] as { form_data: Record<string, unknown>; schema_def: any };
        const amount = detectSettlementAmount(fdRow.schema_def, fdRow.form_data ?? {});
        await client.query(
          `INSERT INTO settlements (application_id, expected_amount, actual_amount, settlement_data, status)
           VALUES ($1, $2, $2, '{}'::jsonb, 'PENDING_VERIFICATION')
           ON CONFLICT (application_id) DO NOTHING`,
          [req.params.id, amount],
        );
      }

      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($3, 'DRAFT_SUBMIT', 'application', $1, $2::jsonb)`,
        [req.params.id, JSON.stringify({
          pattern_id: resolvedPatternId,
          steps: resolvedSubmitSteps.length,
          skipped_steps: submitRoutePolicy.skipped_steps,
          skipped_through_step_order: submitRoutePolicy.skipped_through_step_order,
          auto_approved: resolvedSubmitSteps.length === 0,
        }), req.user!.id],
      );

      const appId = String(req.params.id);
      const recipients = await computeApplicationRecipients(client, appId);
      await insertOutboxEvent(client, {
        event_type:         'APPLICATION_SUBMITTED',
        entity_type:        'application',
        entity_id:          appId,
        recipient_user_ids: recipients,
        payload:            { type: 'submit', applicationId: appId },
      });

      return {
        id: req.params.id,
        status: finalApp?.status ?? 'PENDING_APPROVAL',
        application_number: finalApp?.application_number ?? assignedNumber,
        total_steps: resolvedSubmitSteps.length,
        skipped_steps: submitRoutePolicy.skipped_steps,
        _recipients: recipients,
      };
    });
    invalidateDashboardCache((result as any)._recipients ?? []);
    notifyApplicationEvent('APP_SUBMITTED', String(req.params.id));
    res.json({ message: '申請を提出しました', application: result });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message, errors: (e as { errors?: unknown }).errors }); return; }
    console.error('[applications] draft submit failed:', err);
    res.status(500).json({ error: '申請の提出に失敗しました' });
  }
});

// POST /applications/:id/start-settlement — APPROVED app → PENDING_SETTLEMENT
router.post('/:id/start-settlement', validateBody(startSettlementSchema), async (req: Request, res: Response): Promise<void> => {
  const { settlement_data, pattern_id: chosen_pattern_id } = req.body as StartSettlementBody;
  const applicant_id = req.user!.id;
  const department_id = req.user!.department_id;

  if (!department_id) { res.status(422).json({ error: '部署が設定されていません' }); return; }

  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      // Load and lock — must be APPROVED and owned by applicant
      const appRes = await client.query(
        `SELECT a.id, a.template_id, a.template_version_id, a.form_data
         FROM applications a
         WHERE a.id = $1 AND a.applicant_id = $2 AND a.status = 'APPROVED'
         FOR UPDATE`,
        [req.params.id, applicant_id],
      );
      if (appRes.rows.length === 0) {
        throw Object.assign(new Error('対象の申請が見つかりません（申請者本人かつ承認済みのみ精算可能）'), { status: 404 });
      }
      const { template_id, template_version_id, form_data: originalFormData } = appRes.rows[0] as {
        template_id: string;
        template_version_id: string | null;
        form_data: Record<string, unknown>;
      };

      // Confirm template has settlement_schema
      const tmplRes = await client.query(
        `SELECT COALESCE(v.settlement_schema, active_v.settlement_schema) AS settlement_schema, t.component_type
         FROM form_templates t
         LEFT JOIN form_template_versions v ON v.id = $2
         LEFT JOIN LATERAL (
           SELECT settlement_schema
           FROM form_template_versions
           WHERE template_id = t.id AND is_active = TRUE
           LIMIT 1
         ) active_v ON TRUE
         WHERE t.id = $1 AND COALESCE(v.settlement_schema, active_v.settlement_schema) IS NOT NULL`,
        [template_id, template_version_id],
      );
      if (tmplRes.rows.length === 0) {
        throw Object.assign(new Error('このテンプレートは精算に対応していません'), { status: 422 });
      }
      const settlementSchema = tmplRes.rows[0]?.settlement_schema;
      /* The applicant's OWN 日当 — the only source (migration 103 makes the column
         NOT NULL DEFAULT 2000, so there is nothing to fall back to). This used to
         read allowance_rates FIRST, which made the per-user value unreachable for
         settlement money: every role had a rate, so the COALESCE never fell through.
         A personal 日当 changed what the screen showed while the amount actually paid
         stayed on the role's rate. */
      /* Server values go in the CONTEXT argument, never in the payload: a
         client-supplied `_daily_rate` cannot outrank them whatever the object
         literal looks like. */
      const settleCtx = await buildComputeContext(client, applicant_id, settlement_data);
      const startComponentType = (tmplRes.rows[0]?.component_type ?? null) as string | null;
      const normalizedSettlementData = applyComputedFormData(
        settlementSchema, settlement_data, settleCtx, startComponentType, 'settlement');
      if (settlementSchema) {
        const errors = validateFormData(settlementSchema, normalizedSettlementData,
          { componentType: startComponentType, phase: 'settlement' });
        if (errors.length > 0) {
          throw validationFailure(errors);
        }
      }

      // Resolve SETTLEMENT chain via User × Pattern model
      const { steps: rawSettleSteps, patternId: resolvedPatternId } = await resolveChainFromUserSlots(client, {
        applicantId:   applicant_id,
        departmentId:  department_id,
        applicantRole: req.user!.role,
        templateId:    template_id,
        formData:      settlement_data ?? {},
        patternId:     chosen_pattern_id ?? undefined,
        stageFilter:   ['SETTLEMENT', 'SETTLE_MGR', 'CONFIRM'], // 精算管理 + 確認 are acknowledgment phases
      });
      const settleRoutePolicy = skipStepsThroughApplicant(rawSettleSteps, applicant_id);
      const resolvedSteps = settleRoutePolicy.steps;

      // Update application
      await client.query(
        `UPDATE applications
         SET settlement_data = $2::jsonb, status = 'PENDING_SETTLEMENT',
             settlement_submitted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [req.params.id, JSON.stringify(normalizedSettlementData)],
      );
      await claimFilesForApplication(client, String(req.params.id), applicant_id, normalizedSettlementData);

      // Create / update settlements table row for accounting dashboard.
      // Resolve the total via the shared detector (handles each form's amount
      // field — e.g. BUSINESS_TRIP's settlement_total — not a hardcoded key).
      const expectedAmount = parseFloat(String(originalFormData?.expected_amount ?? 0)) || 0;
      const actualAmount = detectSettlementAmount(settlementSchema ?? null, normalizedSettlementData);
      await client.query(
        /* daily_rate_applied: the 日当 単価 this settlement was actually computed with
           (migration 105). Written at submission and never revised — a later change to
           the user's 日当 must not silently reinterpret money already claimed. */
        `INSERT INTO settlements (application_id, expected_amount, actual_amount, settlement_data, status,
                                  daily_rate_applied)
         VALUES ($1, $2, $3, $4::jsonb, 'PENDING_VERIFICATION', $5)
         ON CONFLICT (application_id) DO UPDATE SET
           actual_amount      = EXCLUDED.actual_amount,
           settlement_data    = EXCLUDED.settlement_data,
           daily_rate_applied = EXCLUDED.daily_rate_applied,
           updated_at         = CURRENT_TIMESTAMP`,
        [req.params.id, expectedAmount, actualAmount, JSON.stringify(normalizedSettlementData), settleCtx._daily_rate],
      );
      /* 領収書番号 (143) — after BOTH copies of the settlement data are written, so the
         locked numbers land in each. */
      await stampReceiptNumbers(client, String(req.params.id));

      /* A withdrawn 精算 (精算取り消し) can leave APPROVED settlement steps from that round.
         Start the new chain in the next hundreds block — same rule as resubmit-settlement —
         so step_order never collides and the timeline renders only the latest round. */
      const priorSettle = await client.query(
        `SELECT COALESCE(MAX(step_order), 0) AS max_ord FROM approval_steps
          WHERE application_id = $1 AND stage = 'SETTLEMENT' AND status IN ('APPROVED', 'RETURNED', 'SKIPPED')`,
        [req.params.id],
      );
      const priorMax = Number((priorSettle.rows[0] as { max_ord: number }).max_ord);
      const startOffset = priorMax > 0 ? Math.ceil((priorMax + 1) / 100) * 100 : 0;

      // Clear any stale settlement steps (idempotent — safe to resubmit settlement)
      await client.query(
        `DELETE FROM approval_steps
         WHERE application_id = $1 AND stage = 'SETTLEMENT' AND status IN ('PENDING', 'WAITING', 'CANCELLED')`,
        [req.params.id],
      );

      let finalApp: { id: string; status: string; application_number: string | null } | null = null;
      if (resolvedSteps.length > 0) {
        await insertApprovalSteps(client, String(req.params.id), 'SETTLEMENT', resolvedSteps, startOffset);
      } else {
        finalApp = await finalizeStageWithoutApprovalSteps(client, String(req.params.id), 'SETTLEMENT');
      }

      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($3, 'SETTLEMENT_START', 'application', $1, $2::jsonb)`,
        [req.params.id, JSON.stringify({
          pattern_id: resolvedPatternId,
          steps: resolvedSteps.length,
          skipped_steps: settleRoutePolicy.skipped_steps,
          skipped_through_step_order: settleRoutePolicy.skipped_through_step_order,
          auto_approved: resolvedSteps.length === 0,
        }), req.user!.id],
      );

      const appId = String(req.params.id);
      const recipients = await computeApplicationRecipients(client, appId, { includeAccounting: true });
      await insertOutboxEvent(client, {
        event_type:         'APPLICATION_SUBMITTED',
        entity_type:        'application',
        entity_id:          appId,
        recipient_user_ids: recipients,
        payload:            { type: 'settlement_start', applicationId: appId },
      });

      return {
        id: req.params.id,
        status: finalApp?.status ?? 'PENDING_SETTLEMENT',
        application_number: finalApp?.application_number ?? null,
        total_settlement_steps: resolvedSteps.length,
        skipped_steps: settleRoutePolicy.skipped_steps,
        _recipients: recipients,
      };
    });

    invalidateDashboardCache((result as any)._recipients ?? []);
    notifyApplicationEvent('SETTLEMENT_SUBMITTED', String(req.params.id));
    res.json({ message: '精算申請を提出しました', application: result });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message, errors: (e as { errors?: unknown }).errors }); return; }
    console.error('[applications] start-settlement failed:', err);
    res.status(500).json({ error: '精算申請の提出に失敗しました' });
  }
});

// POST /applications/:id/resubmit-settlement — RETURNED (settlement phase) → PENDING_SETTLEMENT
// Mirrors resubmit but for settlement round: keeps RINGI history, restarts settlement steps only.
router.post('/:id/resubmit-settlement', validateBody(submitSettlementSchema), async (req: Request, res: Response): Promise<void> => {
  const { settlement_data, pattern_id: chosen_pattern_id } = req.body as SubmitSettlementBody;
  const applicant_id = req.user!.id;
  const department_id = req.user!.department_id;

  if (!department_id) { res.status(422).json({ error: '部署が設定されていません' }); return; }

  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      // Lock app — must be RETURNED with a settlement step that was returned
      const appRes = await client.query(
        `SELECT a.id, a.template_id, a.template_version_id
         FROM applications a
         WHERE a.id = $1 AND a.applicant_id = $2 AND a.status = 'RETURNED'
         FOR UPDATE`,
        [req.params.id, applicant_id],
      );
      if (appRes.rows.length === 0) {
        throw Object.assign(new Error('差し戻し済み申請が見つかりません'), { status: 404 });
      }
      /* 一時保存 cleared with the resubmit (rolled back with it if anything below fails). */
      await client.query(`UPDATE applications SET pending_edit = NULL, pending_edit_at = NULL WHERE id = $1`, [req.params.id]);

      // Confirm the returned step is from SETTLEMENT phase
      const returnedSettleStep = await client.query(
        `SELECT id FROM approval_steps
         WHERE application_id = $1 AND stage = 'SETTLEMENT' AND status = 'RETURNED'
         LIMIT 1`,
        [req.params.id],
      );
      if (returnedSettleStep.rows.length === 0) {
        throw Object.assign(new Error('精算フェーズの差し戻しステップが見つかりません'), { status: 409 });
      }

      const { template_id, template_version_id } = appRes.rows[0] as {
        template_id: string;
        template_version_id: string | null;
        route_id: string | null;
      };

      // Fetch pattern_id + component_type — determines data layout + validation behaviour
      const tmplPatternRes = await client.query(
        `SELECT pattern_id, component_type FROM form_templates WHERE id = $1`,
        [template_id],
      );
      const isDirectSettlement = (tmplPatternRes.rows[0]?.pattern_id ?? 1) === 2;
      const resubmitComponentType = (tmplPatternRes.rows[0]?.component_type ?? null) as string | null;

      // For pattern_id=2 (direct settlement), schema lives in schema_definition (data is in
      // form_data). For pattern_id=3, settlement-specific fields are in settlement_schema.
      const schemaRes = await client.query(
        isDirectSettlement
          ? `SELECT COALESCE(v.schema_definition, active_v.schema_definition) AS settlement_schema
             FROM form_templates t
             LEFT JOIN form_template_versions v ON v.id = $2
             LEFT JOIN LATERAL (
               SELECT schema_definition
               FROM form_template_versions
               WHERE template_id = t.id AND is_active = TRUE
               LIMIT 1
             ) active_v ON TRUE
             WHERE t.id = $1`
          : `SELECT COALESCE(v.settlement_schema, active_v.settlement_schema) AS settlement_schema
             FROM form_templates t
             LEFT JOIN form_template_versions v ON v.id = $2
             LEFT JOIN LATERAL (
               SELECT settlement_schema
               FROM form_template_versions
               WHERE template_id = t.id AND is_active = TRUE
               LIMIT 1
             ) active_v ON TRUE
             WHERE t.id = $1`,
        [template_id, template_version_id],
      );
      const settlementSchema = schemaRes.rows[0]?.settlement_schema;
      const resubmitCtx = await buildComputeContext(client, applicant_id, settlement_data);
      const normalizedSettlementData = applyComputedFormData(
        settlementSchema, settlement_data, resubmitCtx, resubmitComponentType, 'settlement',
      );
      // Custom-renderer forms validate their own shape (customForms registry).
      if (settlementSchema) {
        const errors = validateFormData(settlementSchema, normalizedSettlementData,
          { componentType: resubmitComponentType, phase: 'settlement' });
        if (errors.length > 0) {
          throw validationFailure(errors);
        }
      }

      // Resolve SETTLEMENT chain via User × Pattern model
      const { steps: rawResubmitSettleSteps, patternId: resolvedPatternId } = await resolveChainFromUserSlots(client, {
        applicantId:   applicant_id,
        departmentId:  department_id,
        applicantRole: req.user!.role,
        templateId:    template_id,
        formData:      settlement_data ?? {},
        patternId:     chosen_pattern_id ?? undefined,
        stageFilter:   ['SETTLEMENT', 'SETTLE_MGR', 'CONFIRM'], // 精算管理 + 確認 are acknowledgment phases
      });
      const settleRoutePolicy = skipStepsThroughApplicant(rawResubmitSettleSteps, applicant_id);
      const resolvedSteps = settleRoutePolicy.steps;

      // Determine round offset for settlement (same logic as RINGI resubmit — preserves history)
      const maxSettleRes = await client.query(
        `SELECT COALESCE(MAX(step_order), 0) AS max_ord
         FROM approval_steps WHERE application_id = $1 AND stage = 'SETTLEMENT'`,
        [req.params.id],
      );
      const maxSettleOrd = Number((maxSettleRes.rows[0] as { max_ord: number }).max_ord);
      const settleOffset = Math.ceil((maxSettleOrd + 1) / 100) * 100; // e.g. 100, 200, …

      // Remove dead-branch steps (PENDING/WAITING/CANCELLED).
      // RETURNED and APPROVED steps are kept as audit history.
      await client.query(
        `DELETE FROM approval_steps
         WHERE application_id = $1 AND stage = 'SETTLEMENT' AND status IN ('PENDING', 'WAITING', 'CANCELLED')`,
        [req.params.id],
      );

      // Update application status.
      // pattern_id=2 (direct settlement): data lives in form_data, not settlement_data.
      // pattern_id=1/3: data goes into settlement_data as usual.
      if (isDirectSettlement) {
        // Re-detect amount from updated form_data (schema may differ from original snapshot,
        // but settlementSchema fallback covers it). Generic for transport + admin-built forms.
        const amount = detectSettlementAmount(settlementSchema ?? null, normalizedSettlementData);
        await client.query(
          `UPDATE applications
           SET status = 'PENDING_SETTLEMENT', form_data = $2::jsonb,
               settlement_submitted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [req.params.id, JSON.stringify(normalizedSettlementData)],
        );
        await client.query(
          `UPDATE settlements
           SET expected_amount = $2, actual_amount = $2, updated_at = CURRENT_TIMESTAMP
           WHERE application_id = $1`,
          [req.params.id, amount],
        );
      } else {
        await client.query(
          `UPDATE applications
           SET status = 'PENDING_SETTLEMENT', settlement_data = $2::jsonb,
               settlement_submitted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [req.params.id, JSON.stringify(normalizedSettlementData)],
        );
        // Update settlements table row — resolve total via shared detector
        // (same fix as the direct branch; not a hardcoded actual_amount key).
        const actualAmount = detectSettlementAmount(settlementSchema, normalizedSettlementData);
        await client.query(
          /* Re-stamped: a resubmission after 差し戻し is a fresh submission, computed
             with the rate read moments ago, so the record must say that rate. */
          `UPDATE settlements
           SET actual_amount = $2, settlement_data = $3::jsonb, daily_rate_applied = $4,
               updated_at = CURRENT_TIMESTAMP
           WHERE application_id = $1`,
          [req.params.id, actualAmount, JSON.stringify(normalizedSettlementData), resubmitCtx._daily_rate],
        );
      }

      await claimFilesForApplication(client, String(req.params.id), applicant_id, normalizedSettlementData);
      await stampReceiptNumbers(client, String(req.params.id));   // 領収書番号 (143)

      let finalApp: { id: string; status: string; application_number: string | null } | null = null;
      if (resolvedSteps.length > 0) {
        await insertApprovalSteps(client, String(req.params.id), 'SETTLEMENT', resolvedSteps, settleOffset);
      } else {
        finalApp = await finalizeStageWithoutApprovalSteps(client, String(req.params.id), 'SETTLEMENT');
      }

      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($3, 'SETTLEMENT_RESUBMIT', 'application', $1, $2::jsonb)`,
        [req.params.id, JSON.stringify({
          pattern_id: resolvedPatternId,
          offset: settleOffset,
          steps: resolvedSteps.length,
          skipped_steps: settleRoutePolicy.skipped_steps,
          skipped_through_step_order: settleRoutePolicy.skipped_through_step_order,
          auto_approved: resolvedSteps.length === 0,
        }), req.user!.id],
      );

      const appId = String(req.params.id);
      const recipients = await computeApplicationRecipients(client, appId, { includeAccounting: true });
      await insertOutboxEvent(client, {
        event_type:         'APPLICATION_SUBMITTED',
        entity_type:        'application',
        entity_id:          appId,
        recipient_user_ids: recipients,
        payload:            { type: 'settlement_resubmit', applicationId: appId },
      });

      return {
        id: req.params.id,
        status: finalApp?.status ?? 'PENDING_SETTLEMENT',
        application_number: finalApp?.application_number ?? null,
        total_settlement_steps: resolvedSteps.length,
        skipped_steps: settleRoutePolicy.skipped_steps,
        _recipients: recipients,
      };
    });

    invalidateDashboardCache((result as any)._recipients ?? []);
    notifyApplicationEvent('SETTLEMENT_SUBMITTED', String(req.params.id));
    res.json({ message: '精算を再提出しました', application: result });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message, errors: (e as { errors?: unknown }).errors }); return; }
    console.error('[applications] resubmit-settlement failed:', err);
    res.status(500).json({ error: '精算の再提出に失敗しました' });
  }
});

// POST /applications — submit new ringi
/**
 * 重複チェック（提出前） — does this not-yet-saved submission clash with something the
 * caller already filed?
 *
 * Scoped to req.user.id as the applicant, so it can only ever reveal the caller's own
 * records: no new authz surface, nothing to keep in sync with assertCanReadApp.
 *
 * The client posts form_data and does no date work — one implementation of "which days
 * does this claim", shared with the detail endpoint below, so the applicant's warning
 * and the approver's notice can never disagree.
 */
/* POST /applications/preview — プレビュー画面. Runs exactly what submit runs — the server
   calculation (applyComputedFormData) and validation (validateFormData) on the schema the
   submit would use — and SAVES NOTHING. So the preview shows the amounts the server will
   store (client values are untrusted), a server rule fails HERE with the field marked red
   (validationFailure → 400 + errors) instead of after 提出, and 重複チェック rides along so
   the warning sits inside the preview.

   Body: { phase: 'ringi' | 'settlement', template_id?, application_id?, form_data? }
     template_id    — 新規申請 (not saved yet): the active version's schema.
     application_id — the caller's own saved 申請 (下書き / 差し戻し / 精算): its LOCKED
                      version, falling back to active — same as the submit paths. Without
                      form_data the stored data is previewed (申請履歴's 下書き「提出」).
   Duplicates: 稟議 phase — 新規 / 下書き提出 / 差し戻し再提出, all of which store duplicate_note. */
router.post('/preview', async (req: Request, res: Response): Promise<void> => {
  const { phase, template_id, application_id, form_data } = (req.body ?? {}) as {
    phase?: string; template_id?: string; application_id?: string; form_data?: Record<string, unknown>;
  };
  if (phase !== 'ringi' && phase !== 'settlement') { res.status(400).json({ error: 'phase は ringi / settlement です' }); return; }
  if (!template_id && !application_id) { res.status(400).json({ error: 'template_id または application_id は必須です' }); return; }

  const client = await pool.connect();
  try {
    const r = await client.query(
      application_id
        ? `SELECT a.template_id, a.form_data, a.settlement_data, t.pattern_id, t.component_type, t.title_ja AS template_name,
                  COALESCE(v.schema_definition, av.schema_definition, t.schema_definition)  AS schema_definition,
                  COALESCE(v.settlement_schema, av.settlement_schema, t.settlement_schema) AS settlement_schema
             FROM applications a
             JOIN form_templates t ON t.id = a.template_id
             LEFT JOIN form_template_versions v ON v.id = a.template_version_id
             LEFT JOIN LATERAL (SELECT schema_definition, settlement_schema FROM form_template_versions
                                 WHERE template_id = a.template_id AND is_active = TRUE LIMIT 1) av ON TRUE
            WHERE a.id = $1 AND a.applicant_id = $2`
        : `SELECT t.id AS template_id, NULL::jsonb AS form_data, NULL::jsonb AS settlement_data,
                  t.pattern_id, t.component_type, t.title_ja AS template_name,
                  COALESCE(av.schema_definition, t.schema_definition)  AS schema_definition,
                  COALESCE(av.settlement_schema, t.settlement_schema) AS settlement_schema
             FROM form_templates t
             LEFT JOIN LATERAL (SELECT schema_definition, settlement_schema FROM form_template_versions
                                 WHERE template_id = t.id AND is_active = TRUE LIMIT 1) av ON TRUE
            WHERE t.id = $1`,
      application_id ? [application_id, req.user!.id] : [template_id],
    );
    const row = r.rows[0] as {
      template_id: string; form_data: Record<string, unknown> | null; settlement_data: Record<string, unknown> | null;
      pattern_id: number | null; component_type: string | null; template_name: string;
      schema_definition: { fields: unknown[]; view?: unknown } | null; settlement_schema: { fields: unknown[] } | null;
    } | undefined;
    if (!row) { res.status(404).json({ error: '申請が見つかりません' }); return; }

    /* Which schema the submit uses: 精算 of a 精算-only form (pattern 2) lives in the main
       schema; otherwise the phase picks it. */
    const settlementPhase = phase === 'settlement';
    const useSettlementSchema = settlementPhase && row.pattern_id !== 2;
    const schema = useSettlementSchema ? row.settlement_schema : row.schema_definition;
    const data = form_data ?? (useSettlementSchema ? row.settlement_data : row.form_data) ?? {};

    /* Same compute + validate as the submit it previews — custom-renderer forms
       included (customForms registry), so the preview shows SERVER totals. */
    let normalized: Record<string, unknown> = data;
    if (schema) {
      const ctx = await buildComputeContext(client, req.user!.id, data);
      normalized = applyComputedFormData(schema as never, data, ctx, row.component_type,
        settlementPhase || row.pattern_id === 2 ? 'settlement' : 'ringi');
      const errors = validateFormData(schema as never, normalized,
        { componentType: row.component_type, phase: settlementPhase || row.pattern_id === 2 ? 'settlement' : 'ringi' });
      if (errors.length > 0) throw validationFailure(errors);
    }

    let duplicates: unknown[] = [];
    if (!settlementPhase) {
      try {
        const intervals = await currentClaimIntervals(client, row.template_id, normalized, null);
        if (intervals.length > 0) {
          duplicates = await findDuplicateClaims(client, { applicantId: req.user!.id, intervals, excludeId: application_id ?? null });
        }
      } catch (e) {
        /* Same rule as /duplicate-check: a failed check never stops someone filing. */
        console.warn('[applications] preview duplicate check failed:', (e as Error).message);
      }
    }

    /* view + template_name: the 表形式 switch (ViewModeToggle) is set on the MAIN schema and the
       reader's remembered choice is keyed by template_name — same as the detail page, so 精算
       previews get the switch too and one choice holds on both screens. */
    res.json({ form_data: normalized, schema, component_type: row.component_type, duplicates,
      view: row.schema_definition?.view ?? null, template_name: row.template_name });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string; errors?: unknown };
    if (e.status) { res.status(e.status).json({ error: e.message, errors: e.errors }); return; }
    console.error('[applications] preview failed:', err);
    res.status(500).json({ error: 'プレビューの作成に失敗しました' });
  } finally {
    client.release();
  }
});

/* POST /duplicate-check was folded into POST /preview — the 重複 warning now lives in the
   プレビュー画面 on every submit path. */

router.post('/', validateBody(adminSubmitSchema), async (req: Request, res: Response): Promise<void> => {
  const { template_id, stage, form_data, pattern_id: chosen_pattern_id,
          duplicate_note } = req.body as AdminSubmitBody;

  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      const applicant_id  = req.user!.id;
      const department_id = req.user!.department_id;

      if (!department_id) {
        throw Object.assign(new Error('あなたの部署が設定されていません。管理者にお問い合わせください。'), { status: 422 });
      }

      // Determine flow based on template pattern_id:
      //   pattern_id = 1  → RINGI only  → PENDING_APPROVAL + RINGI steps
      //   pattern_id = 2  → SETTLEMENT only (e.g. transportation) → PENDING_SETTLEMENT + SETTLEMENT steps
      //   pattern_id = 3  → RINGI + SETTLEMENT → same as 1 (settlement added later via start-settlement)
      const tmplRes = await client.query(
        `SELECT pattern_id, component_type FROM form_templates WHERE id = $1`,
        [template_id],
      );
      const pattern_id     = (tmplRes.rows[0]?.pattern_id ?? 1) as number;
      const component_type = (tmplRes.rows[0]?.component_type ?? null) as string | null;
      const isDirectSettlement = pattern_id === 2;
      const routeStage  = isDirectSettlement ? 'SETTLEMENT' : 'RINGI';
      // Resolve chain via User × Pattern model
      const { steps: rawDirectSteps, patternId: resolvedPatternId } = await resolveChainFromUserSlots(client, {
        applicantId:   applicant_id,
        departmentId:  department_id,
        applicantRole: req.user!.role,
        templateId:    template_id,
        formData:      form_data ?? {},
        patternId:     chosen_pattern_id ?? undefined,
        stageFilter:   stageFilterFor(routeStage, pattern_id),
      });
      const routePolicy = skipStepsThroughApplicant(rawDirectSteps, applicant_id);
      const resolvedSteps = routePolicy.steps;

      // Capture active form template version — locks schema to what user submitted
      const verRes = await client.query(
        `SELECT id, schema_definition FROM form_template_versions WHERE template_id = $1 AND is_active = TRUE LIMIT 1`,
        [template_id],
      );
      const versionId = verRes.rows[0]?.id ?? null;
      const versionSchema = verRes.rows[0]?.schema_definition;
      const submitCtx = await buildComputeContext(client, applicant_id, form_data);
      const normalizedFormData = applyComputedFormData(versionSchema, form_data, submitCtx, component_type, isDirectSettlement ? 'settlement' : 'ringi');

      // Server-side schema validation — honours conditional_on (hidden fields exempt).
      // Custom-renderer forms validate their own shape (customForms registry).
      if (versionSchema) {
        const errors = validateFormData(versionSchema, normalizedFormData,
          { componentType: component_type, phase: isDirectSettlement ? 'settlement' : 'ringi' });
        if (errors.length > 0) {
          throw validationFailure(errors);
        }
      }

      // Initial status + settlement_submitted_at for direct-settlement forms
      const initialStatus = isDirectSettlement ? 'PENDING_SETTLEMENT' : 'PENDING_APPROVAL';

      const appRes = await client.query(
        `INSERT INTO applications
           (applicant_id, template_id, template_version_id, approval_pattern_id, form_data, status,
            submitted_at, settlement_submitted_at, duplicate_note)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, CURRENT_TIMESTAMP, $7, $8)
         RETURNING id, status`,
        [
          applicant_id, template_id, versionId, resolvedPatternId,
          JSON.stringify(normalizedFormData), initialStatus,
          isDirectSettlement ? new Date() : null,
          /* Only meaningful when the applicant was actually warned; an empty box is
             NULL so "no reason given" and "never asked" look the same downstream. */
          (duplicate_note ?? '').trim() || null,
        ],
      );
      let app = appRes.rows[0] as { id: string; status: string; application_number?: string | null };

      await claimFilesForApplication(client, app.id, applicant_id, normalizedFormData);

      // Assign application_number immediately on submit
      const assignedNumber = await ensureApplicationNumber(client, app.id);
      app.application_number = assignedNumber;
      await stampReceiptNumbers(client, app.id);   // 領収書番号 (143)

      if (resolvedSteps.length > 0) {
        await insertApprovalSteps(client, app.id, routeStage as ApprovalStage, resolvedSteps);
      } else {
        app = await finalizeStageWithoutApprovalSteps(client, app.id, routeStage as ApprovalStage);
      }

      // Auto-create settlements record for pattern_id=2 so the accounting page can
      // list the app, set transfer_date, upload proof, and close it — same as pattern 3.
      // Amount detection works for both transportation (grand_total) and admin-built
      // settlement forms (uses computed/sum_target/first number field).
      if (isDirectSettlement) {
        const amount = detectSettlementAmount(versionSchema, normalizedFormData);
        await client.query(
          `INSERT INTO settlements
             (application_id, expected_amount, actual_amount, settlement_data, status)
           VALUES ($1, $2, $2, '{}'::jsonb, 'PENDING_VERIFICATION')
           ON CONFLICT (application_id) DO NOTHING`,
          [app.id, amount],
        );
      }

      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($3, 'APPLICATION_SUBMIT', 'application', $1, $2::jsonb)`,
        [app.id, JSON.stringify({
          template_id,
          stage: isDirectSettlement ? 'SETTLEMENT' : (stage ?? 'RINGI'),
          workflow_pattern: pattern_id,
          approval_pattern_id: resolvedPatternId,
          steps: resolvedSteps.length,
          skipped_steps: routePolicy.skipped_steps,
          skipped_through_step_order: routePolicy.skipped_through_step_order,
          auto_approved: resolvedSteps.length === 0,
        }), applicant_id],
      );

      const recipients = await computeApplicationRecipients(client, app.id);
      await insertOutboxEvent(client, {
        event_type:         'APPLICATION_SUBMITTED',
        entity_type:        'application',
        entity_id:          app.id,
        recipient_user_ids: recipients,
        payload:            { type: 'submit', applicationId: app.id },
      });

      return { ...app, total_steps: resolvedSteps.length, skipped_steps: routePolicy.skipped_steps, _recipients: recipients };
    });

    invalidateDashboardCache((result as any)._recipients ?? []);
    notifyApplicationEvent('APP_SUBMITTED', String((result as any).id));
    res.status(201).json({ message: '申請が完了しました！', application: result });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message, errors: (e as { errors?: unknown }).errors }); return; }
    console.error('[applications] submit failed:', err);
    res.status(500).json({ error: '申請の保存に失敗しました' });
  }
});

// GET /applications — applicant's own list  (paginated)
// ?limit=25&offset=0&status=DRAFT&q=osaka  (status omit or 'ALL' = no filter; q = free-text search)
const APP_PAGE_SIZE = 25;
router.get('/', async (req: Request, res: Response): Promise<void> => {
  const limit  = parsePageLimit(req.query.limit, APP_PAGE_SIZE, 100);
  const offset = Math.max(Number(req.query.offset ?? 0), 0);
  const status = ((req.query.status as string | undefined) ?? 'ALL').toUpperCase();
  const cursor = decodeCursor(req.query.cursor);
  // Archive visibility:
  //   ?archived=only    → ONLY archived rows (the History "Archived" view)
  //   ?include_archived=true (or ?archived=include) → active + archived
  //   default           → active only (archived_at IS NULL)
  const archivedMode = req.query.archived === 'only'
    ? 'only'
    : (req.query.include_archived === 'true' || req.query.archived === 'include')
      ? 'include'
      : 'exclude';
  // Free-text search: application_number, form_data subject, template name
  // Trimmed, lowercased, min 2 chars enforced client-side (skip empty/short server-side too)
  const rawQ = ((req.query.q as string | undefined) ?? '').trim();
  const searchQ = rawQ.length >= 2 ? rawQ : null;

  try {
    const result = await query(
      `SELECT
         a.id, a.application_number, a.status, a.created_at, a.submitted_at,
         a.settlement_submitted_at, a.archived_at, a.settlement_waived_at,
         a.form_data, a.settlement_data, a.template_id, a.template_version_id,
         t.title_ja AS template_name, t.title AS template_title_en, t.code AS template_code,
         t.settlement_schema IS NOT NULL AS has_settlement,
         t.pattern_id,
         COALESCE((
           SELECT COUNT(*)::int FROM approval_steps
           WHERE application_id = a.id
             AND stage = ps.stage
             AND step_order / 100 = ps.batch
             AND step_order <= ps.step_order
             AND status != 'CANCELLED'
         ), 0) AS current_step,
         COALESCE((
           SELECT COUNT(*)::int FROM approval_steps
           WHERE application_id = a.id
             AND stage = ps.stage
             AND step_order / 100 = ps.batch
             AND status != 'CANCELLED'
         ), 0) AS total_steps,
         -- settlement_returned: RETURNED app whose returned step is in the
         -- SETTLEMENT phase. Frontend routes these to the settlement-pending
         -- bucket (edit & resend), not the ringi返し戻し bucket.
         (a.status = 'RETURNED' AND EXISTS (
            SELECT 1 FROM approval_steps sr
            WHERE sr.application_id = a.id
              AND sr.stage = 'SETTLEMENT' AND sr.status = 'RETURNED'
         )) AS settlement_returned,
         -- Phase-strip columns (1 row per application, both phases shown at once)
         ringi_appr.approved_at    AS ringi_approved_at,
         settle_appr.approved_at   AS settlement_approved_at,
         -- processed_at (not transfer_date) — transfer_date can be entered by
         -- soumu BEFORE they actually complete/close the settlement, so it can
         -- show a date too early. processed_at is only set the instant they
         -- press "complete".
         st.processed_at AS transfer_date, st.actual_amount, st.expected_amount,
         rc.receipt_count, rc.first_receipt_number
       FROM applications a
       JOIN form_templates t ON a.template_id = t.id
       LEFT JOIN LATERAL (
         SELECT s.step_order, s.stage, s.step_order / 100 AS batch
         FROM approval_steps s
         WHERE s.application_id = a.id AND s.status = 'PENDING'
         ORDER BY s.step_order ASC LIMIT 1
       ) ps ON TRUE
       -- "Approved" date for a stage only counts once EVERY step in that stage
       -- is done (no PENDING/WAITING left) — otherwise MAX(acted_at) would show
       -- the first approver's timestamp as if the whole phase were finished.
       LEFT JOIN LATERAL (
         SELECT MAX(acted_at) AS approved_at FROM approval_steps
         WHERE application_id = a.id AND stage = 'RINGI' AND status = 'APPROVED'
           AND NOT EXISTS (
             SELECT 1 FROM approval_steps p
             WHERE p.application_id = a.id AND p.stage = 'RINGI' AND p.status IN ('PENDING', 'WAITING')
           )
       ) ringi_appr ON TRUE
       LEFT JOIN LATERAL (
         SELECT MAX(acted_at) AS approved_at FROM approval_steps
         WHERE application_id = a.id AND stage = 'SETTLEMENT' AND status = 'APPROVED'
           AND NOT EXISTS (
             SELECT 1 FROM approval_steps p
             WHERE p.application_id = a.id AND p.stage = 'SETTLEMENT' AND p.status IN ('PENDING', 'WAITING')
           )
       ) settle_appr ON TRUE
       LEFT JOIN settlements st ON st.application_id = a.id
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS receipt_count, MIN(receipt_number) AS first_receipt_number
         FROM receipts WHERE settlement_id = st.id
       ) rc ON TRUE
       WHERE a.applicant_id = $1
         AND (
           $2 = 'ALL'
           -- UNSETTLED (virtual): pattern-3 ringi-approved awaiting settlement
           -- (APPROVED) + settlement-phase returns (edit & resend in place).
           OR ($2 = 'UNSETTLED' AND (
                 a.status = 'APPROVED'
                 OR (a.status = 'RETURNED' AND EXISTS (
                       SELECT 1 FROM approval_steps s
                       WHERE s.application_id = a.id
                         AND s.stage = 'SETTLEMENT' AND s.status = 'RETURNED'
                 ))
              ))
           -- RETURNED bucket = ringi returns ONLY. Settlement returns live in
           -- the unsettled area, not here.
           OR ($2 = 'RETURNED' AND a.status = 'RETURNED' AND NOT EXISTS (
                 SELECT 1 FROM approval_steps s
                 WHERE s.application_id = a.id
                   AND s.stage = 'SETTLEMENT' AND s.status = 'RETURNED'
              ))
           OR ($2 NOT IN ('ALL','UNSETTLED','RETURNED') AND a.status = $2)
         )
         AND (
           $7 = 'include'
           OR ($7 = 'exclude' AND a.archived_at IS NULL)
           OR ($7 = 'only'    AND a.archived_at IS NOT NULL)
         )
         /* A withdrawn application stays reachable to its applicant in the ARCHIVED view for the
            retention window — that is where you go to check what you cancelled — but nowhere
            else. It is out of the default list (archived_at handles that) and deliberately out
            of global search, which uses 'include' and would otherwise surface it as if it were
            live. After the retention window the purge job removes the row entirely, so the
            Archived view empties itself with no extra rule here. */
         AND ($7 = 'only' OR a.status <> 'CANCELLED')
         AND (
           $3::timestamptz IS NULL
           OR (a.created_at, a.id) < ($3::timestamptz, $4::uuid)
         )
         AND (
           $8::text IS NULL
           OR a.application_number ILIKE '%' || $8 || '%'
           OR COALESCE(NULLIF(a.form_data->>'subject', ''), a.form_data->'_subject_auto'->>'subject') ILIKE '%' || $8 || '%'
           OR t.title_ja ILIKE '%' || $8 || '%'
           OR t.title ILIKE '%' || $8 || '%'
         )
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $5 OFFSET $6`,
      [req.user!.id, status, cursor?.created_at ?? null, cursor?.id ?? null, limit + 1, cursor ? 0 : offset, archivedMode, searchQ],
    );
    const rows    = result.rows;
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();

    // Batch-load each app's LOCKED schema version so the row preview is extracted
    // against the schema the app was actually submitted with — renaming/re-marking
    // fields in a later version never corrupts an old row's subject/amount.
    // Legacy apps with no version_id fall back to the template's active version.
    const versionIds  = [...new Set(rows.map((r: any) => r.template_version_id).filter(Boolean) as string[])];
    const templateIds = [...new Set(rows.map((r: any) => r.template_id as string))];
    const byVersion  = new Map<string, { schema_definition: any; settlement_schema: any }>();
    const byTemplate = new Map<string, { schema_definition: any; settlement_schema: any }>();
    if (versionIds.length > 0) {
      const sr = await query(
        `SELECT id, schema_definition, settlement_schema
         FROM form_template_versions WHERE id = ANY($1::uuid[])`,
        [versionIds],
      );
      for (const s of sr.rows) byVersion.set(s.id as string, { schema_definition: s.schema_definition, settlement_schema: s.settlement_schema });
    }
    if (templateIds.length > 0) {
      const sr = await query(
        `SELECT template_id, schema_definition, settlement_schema
         FROM form_template_versions
         WHERE is_active = TRUE AND template_id = ANY($1::uuid[])`,
        [templateIds],
      );
      for (const s of sr.rows) byTemplate.set(s.template_id as string, { schema_definition: s.schema_definition, settlement_schema: s.settlement_schema });
    }

    // Extract row_preview per row; exclude raw form_data / settlement_data / template_id
    const items = rows.map((r: any) => {
      const schemas = (r.template_version_id && byVersion.get(r.template_version_id)) || byTemplate.get(r.template_id);
      const row_preview = extractRowPreview(
        schemas?.schema_definition,
        r.form_data,
        schemas?.settlement_schema,
        r.settlement_data,
      );
      const { form_data: _fd, settlement_data: _sd, template_id: _tid, template_version_id: _tvid, ...rest } = r;
      return { ...rest, row_preview, actions: lifecycleActions(r) };
    });

    res.json({
      items,
      hasMore,
      offset,
      nextCursor: hasMore ? encodeCursor(items[items.length - 1]) : null,
    });
  } catch (err) {
    console.error('[applications] list failed:', err);
    res.status(500).json({ error: '申請一覧の取得に失敗しました' });
  }
});

// GET /applications/:id — full detail + approval timeline
router.get('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    // ── Authorization: must be applicant, assigned approver, prior actor,
    //    same-dept manager+, SOUMU, or ADMIN
    await assertCanReadApp(req.user!, String(req.params.id));

    // Schema resolution: prefer the locked version (form_template_versions row
    // captured at submit time). Falls back to current form_templates schema
    // only for legacy rows missing template_version_id (pre-migration 018).
    // COALESCE keeps the contract identical for the frontend.
    const appRes = await query(
      `SELECT a.id, a.application_number, a.status, a.form_data, a.version, a.applicant_id,
              a.settlement_data, a.settlement_submitted_at, a.duplicate_note,
              a.settlement_waived_at, a.settlement_waive_reason,
              /* 差し戻し中の一時保存 (migration 150): applicant only. Approvers keep seeing
                 exactly what they returned; the work copy is private until 再提出. */
              CASE WHEN a.applicant_id = $2 THEN a.pending_edit END    AS pending_edit,
              CASE WHEN a.applicant_id = $2 THEN a.pending_edit_at END AS pending_edit_at,
              (SELECT full_name FROM users WHERE id = a.settlement_waived_by) AS settlement_waived_by_name,
              /* 取り消し — PDF 決裁結果 (who / when / why). */
              a.cancelled_at, a.cancel_reason,
              (SELECT full_name FROM users WHERE id = a.cancelled_by) AS cancelled_by_name,
              ${SETTLEMENT_RETURNED_SQL('a')} AS settlement_returned,
              a.template_id, a.template_version_id,
              a.created_at, a.submitted_at, a.completed_at,
              t.title_ja AS template_name, t.title AS template_title_en, t.code AS template_code,
              COALESCE(v.schema_definition, t.schema_definition) AS schema_definition,
              COALESCE(v.settlement_schema, t.settlement_schema) AS settlement_schema,
              v.version_number AS template_version_number,
              t.settlement_schema IS NOT NULL AS has_settlement,
         t.pattern_id,
              t.component_type,
              u.full_name AS applicant_name,
              u.avatar_url AS applicant_avatar,
              /* Current department — printed on the PDF 承認欄 (not stored per application). */
              ud.name AS applicant_department,
              /* The applicant's own 日当 — same single source the settlement calculation
                 uses. A display that disagrees with what is paid is worse than none. */
              u.daily_allowance_rate::int AS applicant_daily_rate,
              /* The rate this settlement was actually computed with (migration 105).
                 Differs from applicant_daily_rate whenever the user's 日当 changed
                 after submission — that difference is the whole point of storing it,
                 so read money from THIS one and the current rate only as a default
                 for a settlement not yet submitted. NULL = submitted before 105. */
              s.daily_rate_applied AS settlement_daily_rate,
              /* YYYY-MM-DD on the wire — see accountingRoutes.ts. The approval panel
                 prefills a date input from this. */
              TO_CHAR(s.transfer_date, 'YYYY-MM-DD') AS transfer_date,
              s.transfer_proof_url, s.accounting_note,
              s.expected_amount,
              COALESCE(s.adjusted_amount, s.actual_amount) AS settled_actual_amount,
              s.adjusted_amount, s.adjustment_reason, s.adjusted_at,
              adj_u.full_name AS adjusted_by_name,
              s.processed_at AS settlement_processed_at,
              s.status AS settlement_status
       FROM applications a
       JOIN form_templates t ON a.template_id = t.id
       LEFT JOIN form_template_versions v ON v.id = a.template_version_id
       LEFT JOIN users u ON a.applicant_id = u.id
       LEFT JOIN departments ud ON ud.id = u.department_id
       LEFT JOIN settlements s ON s.application_id = a.id
       LEFT JOIN users adj_u ON adj_u.id = s.adjusted_by
       WHERE a.id = $1`,
      [req.params.id, req.user!.id],
    );
    if (appRes.rows.length === 0) { res.status(404).json({ error: 'Application not found' }); return; }

    /* A cancelled application is REDACTED for everyone except an admin.
     *
     * It still resolves rather than 404s, because an approver following a stale notification or
     * a bookmark deserves to learn that the request was withdrawn — a 404 reads like data loss
     * and generates a support question. But there is no reason for them to keep reading a
     * withdrawn request's contents: the applicant pulled it back, and until it is purged the
     * detail belongs to them and to an admin.
     *
     * Redaction happens on the SERVER. Hiding these fields in the UI would still ship them to
     * the browser, where anyone can read the network response — that is not protection.
     * Everything returned here is what the row-level lists already exposed: which form, whose
     * it was, when. form_data / settlement_data / schemas / amounts / route never leave.
     */
    const appRow = appRes.rows[0] as Record<string, unknown>;
    // The applicant wrote it and the admin administers it — both keep full access. Everyone else
    // on the route only learns that it was withdrawn.
    const isOwnerView = appRow.applicant_id === req.user!.id;
    const isAdminView = req.user!.is_admin === true;
    if (appRow.status === 'CANCELLED' && !isOwnerView && !isAdminView) {
      res.json({
        id:                appRow.id,
        application_number: appRow.application_number,
        status:            'CANCELLED',
        cancelled:         true,
        template_name:     appRow.template_name,
        template_title_en: appRow.template_title_en,
        applicant_name:    appRow.applicant_name,
        applicant_avatar:  appRow.applicant_avatar,
        created_at:        appRow.created_at,
        // Empty rather than absent: the detail page renders these without special-casing, so a
        // redacted application shows its header and an explanatory notice instead of crashing.
        form_data:         {},
        settlement_data:   null,
        schema_definition: { fields: [] },
        settlement_schema: null,
        steps:             [],
        can_approve:       false,
      });
      return;
    }

    const stepsRes = await query(
      // approver_* = who the route REQUIRED. actor_* = who actually acted, with acted_as
      // naming the authority (SELF / PROXY / ADMIN / APPROVE_ALL). Both are returned so the
      // timeline can show "藤原志帆 acted for 内木敦" instead of silently crediting either one.
      `SELECT s.step_order, s.stage, s.slot_type, s.status, s.label, s.action_type,
             s.payment_entry,
             /* NULL = returned to the applicant. The timeline resolves the name by
                finding the sibling step with this step_order in the same stage. */
             s.returned_to_order,
              s.comment, s.acted_at, s.approver_id, u.full_name AS approver_name,
              u.avatar_url AS approver_avatar,
              s.acted_by, s.acted_as,
              act.full_name AS actor_name, act.avatar_url AS actor_avatar,
              /* PDF 承認欄 — the actor's CURRENT department; departments are not stored
                 at approval time. */
              ad.name AS actor_department
       FROM approval_steps s
       LEFT JOIN users u   ON s.approver_id = u.id
       LEFT JOIN users act ON s.acted_by    = act.id
       LEFT JOIN departments ad ON ad.id = act.department_id
       WHERE s.application_id = $1
       ORDER BY s.stage, s.step_order`,
      [req.params.id],
    );

    /* can_approve — does the approval panel render on the detail page?
     *
     * It must MIRROR resolveActingAuthority (middlewares/authz.ts), because that is what
     * decides whether the write is accepted. It did not: this was `approver_id === me` and
     * nothing else, while the resolver also lets 全社承認 (can_approve_all) and admins act on
     * someone else's step.
     *
     * That gap was invisible while 承認一覧 used a modal — the modal showed the buttons
     * because it trusted the list, which is built with &all=true. The moment rows navigate
     * here instead, a 全社承認 user would land on a page with no buttons and no explanation,
     * while the API would happily have accepted their approval.
     *
     * Authority only. The server still re-authorises on write and writes the
     * OUT_OF_ROUTE_APPROVAL audit row, so this flag never grants anything — it decides what
     * to DRAW.
     */
    const isCurrentStep = (s: { stage: string; step_order: number; status: string }) =>
      s.status === 'PENDING' &&
      // same stage, lower order, still PENDING = someone ahead is holding it.
      // Null-safe: legacy pre-stage rows compare null === null, so they share one implicit
      // "ringi" group and ordering still applies.
      !stepsRes.rows.some(
        (e) => e.stage === s.stage && e.step_order < s.step_order && e.status === 'PENDING',
      );

    const myPendingStep = stepsRes.rows.find(
      (s) => s.approver_id === req.user!.id && s.status === 'PENDING',
    );
    const ownTurn = !!myPendingStep && isCurrentStep(myPendingStep);

    /* Same predicate the resolver uses — master admin only (管理者代行). is_admin and
     * 全社承認 no longer grant acting, so they must not draw buttons either. */
    const override = !ownTurn
      && stepsRes.rows.some(isCurrentStep)
      && isMasterAdmin(req.user);

    const can_approve = ownTurn || override;

    /* 重複チェック — computed at READ time, never stored. It therefore self-corrects
       when the other application is cancelled or rejected — and when an admin turns a
       form's 重複チェック off: both sides are judged by the form AS CONFIGURED NOW
       (services/duplicateClaims.ts), so a turned-off form neither warns nor is warned
       about, old applications included. */
    const app = appRes.rows[0] as {
      applicant_id?: string; template_id?: string; component_type?: string | null;
      schema_definition?: { fields?: unknown[] } | null;
      settlement_schema?: { fields?: unknown[] } | null;
      form_data?: Record<string, unknown>; settlement_data?: Record<string, unknown> | null;
    };
    let duplicates: unknown[] = [];
    try {
      const mine = app.template_id
        ? await currentClaimIntervals({ query } as never, app.template_id, app.form_data, app.settlement_data)
        : [];
      if (mine.length > 0 && app.applicant_id) {
        duplicates = await findDuplicateClaims(
          { query } as never,
          { applicantId: app.applicant_id, intervals: mine, excludeId: String(req.params.id) },
        );
      }
    } catch (dupErr) {
      /* A notice is an extra, not the record. Losing it must not 500 the page the
         approver needs in order to act. */
      console.error('[applications] duplicate notice failed:', dupErr);
    }

    /* 経路地図 fallback — a 通勤変更届 whose stored link is empty gets one built now from
       its own address / 交通手段 / 有料道路, so applicant and approver can always check
       the route. Stored links win. An extra, never a 500. */
    try {
      const fd = app.form_data;
      if (fd && app.applicant_id && (!fd.old_route_map || !fd.new_route_map)) {
        const maps = await routeMapsFor({ query } as never, app.applicant_id, fd);
        if (!fd.old_route_map && maps.old_route_map) fd.old_route_map = maps.old_route_map;
        if (!fd.new_route_map && maps.new_route_map) fd.new_route_map = maps.new_route_map;
      }
    } catch (mapErr) {
      console.error('[applications] route map fallback failed:', mapErr);
    }

    /* PDF 添付ファイル一覧 — names for the files THIS record references (a value holds only
       /api/files/<id>). Scoped to the ids in its own data, so it can reveal nothing the
       reader could not already open. Like the duplicate notice: an extra, never a 500. */
    let files: unknown[] = [];
    try {
      const ids = [...new Set(
        [...JSON.stringify([app.form_data ?? null, app.settlement_data ?? null])
          .matchAll(/\/api\/files\/([0-9a-f-]{36})/gi)].map((m) => m[1].toLowerCase()),
      )];
      if (ids.length > 0) {
        const rows = (await query(
          `SELECT id, original_name, file_size FROM uploaded_files WHERE id = ANY($1::uuid[])`,
          [ids],
        )).rows as { id: string }[];
        /* 領収書番号 (migration 143) beside each receipt file — detail page + PDF. */
        const nos = await receiptNumbersForFiles({ query } as never, String(req.params.id),
          (appRes.rows[0] as { application_number?: string | null }).application_number ?? null);
        files = rows.map((f) => ({ ...f, receipt_no: nos.get(String(f.id).toLowerCase()) ?? null }));
      }
    } catch (fileErr) {
      console.error('[applications] attachment names failed:', fileErr);
    }

    /* Lifecycle buttons for THIS viewer — the same checks the endpoints make, so the UI
       never offers an action the server would refuse. */
    const base = lifecycleActions(appRes.rows[0]);
    const viewerIsOwner = appRes.rows[0].applicant_id === req.user!.id;
    const viewerIsAdmin = isMasterAdmin(req.user);
    const actions = {
      cancel:              base.cancel && (viewerIsOwner || viewerIsAdmin),
      withdraw_settlement: base.withdraw_settlement && (viewerIsOwner || viewerIsAdmin),
      close_unsettled:     base.close_unsettled
        && (viewerIsOwner || viewerIsAdmin || await can(req.user!, 'can_settle')),
    };
    res.json({ ...appRes.rows[0], actions, steps: stepsRes.rows, can_approve, duplicates, files });
  } catch (err) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message, errors: (e as { errors?: unknown }).errors }); return; }
    console.error('[applications] detail failed:', err);
    res.status(500).json({ error: '申請詳細の取得に失敗しました' });
  }
});

// DELETE /applications/:id — delete own DRAFT only.
// Physical files (Drive / local FS) are purged BEFORE the DB DELETE so the
// uploaded_files rows are still queryable. ON DELETE CASCADE then removes them.
router.delete('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    await withTransaction(async (client: pg.PoolClient) => {
      // Verify ownership + DRAFT status before touching anything
      const check = await client.query(
        `SELECT id FROM applications
         WHERE id = $1 AND applicant_id = $2 AND status = 'DRAFT'`,
        [req.params.id, req.user!.id],
      );
      if (check.rows.length === 0) {
        throw Object.assign(
          new Error('下書きが見つかりません（または削除権限がありません）'),
          { status: 404 },
        );
      }

      // Purge physical files first — CASCADE will clean DB rows after app delete
      await deleteFilesForApplication(req.params.id as string, client, 'application_deleted', req.user!.id);

      const result = await client.query(
        `DELETE FROM applications
         WHERE id = $1 AND applicant_id = $2 AND status = 'DRAFT'
         RETURNING id`,
        [req.params.id, req.user!.id],
      );
      const app = result.rows[0] as { id: string };

      await insertOutboxEvent(client, {
        event_type:         'APPLICATION_CHANGED',
        entity_type:        'application',
        entity_id:          app.id,
        recipient_user_ids: [req.user!.id],
        payload:            { type: 'draft_delete', applicationId: app.id },
      });
      return app;
    });
    invalidateDashboardCache([req.user!.id]);
    res.json({ message: '下書きを削除しました' });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message, errors: (e as { errors?: unknown }).errors }); return; }
    console.error('[applications] draft delete failed:', err);
    res.status(500).json({ error: '下書きの削除に失敗しました' });
  }
});


/**
 * POST /applications/:id/cancel — 申請取り消し
 *
 * Cancelling is a STATE TRANSITION, not a delete: the row and its 申請番号 stay forever, because
 * an application that approvers have already seen is a record of a decision process. What the
 * user experiences as "deleted" is the combination of status=CANCELLED (the business fact) and
 * archived_at (the mechanism) — every hot query already filters `archived_at IS NULL`, so it
 * leaves history, search, dashboards and every approval inbox at once, with no new WHERE clause
 * to add or keep in sync. Admin still finds it under the CANCELLED status filter until the
 * retention window expires.
 *
 * Three guards, in order of how badly they would hurt if missing:
 *
 *   1. FOR UPDATE + re-read inside the transaction. Without it, "applicant cancels while the
 *      manager approves" interleaves into a CANCELLED application carrying an APPROVED step —
 *      a record that contradicts itself. The lock makes one of the two lose cleanly.
 *   2. COMPLETED can never be cancelled. It is finished work, and for a settlement form it has
 *      been paid; the applicant does not get to retract that.
 * A reason is deliberately NOT required — the applicant is withdrawing their own request, so a
 * confirmation is the right amount of friction. It is stored when supplied (an admin cancelling
 * on someone'"'"'s behalf should say why).
 *
 * Open steps are closed so the request stops sitting in someone's 承認待ち, and the event goes
 * to the applicant AND everyone on the route — otherwise an approver opens a dead request and
 * acts on it.
 */
router.post('/:id/cancel', async (req: Request, res: Response): Promise<void> => {
  // Reason is OPTIONAL: this is the applicant withdrawing their own request, not a decision
  // imposed on someone else, so a confirmation is the right amount of friction. The column stays
  // so an admin-initiated cancel can still explain itself.
  const { reason } = (req.body ?? {}) as { reason?: string };
  const trimmed = String(reason ?? '').trim() || null;

  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      const locked = await client.query(
        `SELECT a.id, a.applicant_id, a.status, a.application_number, t.pattern_id,
                ${SETTLEMENT_RETURNED_SQL('a')} AS settlement_returned
           FROM applications a
           JOIN form_templates t ON t.id = a.template_id
          WHERE a.id = $1
          FOR UPDATE OF a`,
        [req.params.id],
      );
      const app = locked.rows[0] as
        { id: string; applicant_id: string; status: string; application_number: string | null;
          pattern_id: number | null; settlement_returned: boolean } | undefined;
      if (!app) throw Object.assign(new Error('申請が見つかりません'), { status: 404 });

      // The applicant owns this action. The master admin may also cancel (管理者代行) —
      // recorded as such, never silently attributed to the applicant.
      const isOwner = app.applicant_id === req.user!.id;
      const isAdmin = isMasterAdmin(req.user);
      if (!isOwner && !isAdmin) {
        throw Object.assign(new Error('この申請を取り消す権限がありません'), { status: 403 });
      }

      if (app.status === 'CANCELLED') {
        throw Object.assign(new Error('この申請は既に取り消されています'), { status: 409 });
      }
      if (app.status === 'COMPLETED') {
        throw Object.assign(new Error('完了した申請は取り消せません'), { status: 409 });
      }
      if (app.status === 'DRAFT') {
        // A draft was never submitted, so there is nothing to withdraw and no number to keep.
        throw Object.assign(new Error('下書きは取り消しではなく削除してください'), { status: 409 });
      }
      /* An approved 稟議 is a record and is never deleted (services/settlementLifecycle.ts):
         past approval the ways out are 精算取り消し and 未精算のまま完了. */
      if (!canCancelApplication(app)) {
        throw Object.assign(new Error('承認済みの申請は取り消せません。「精算を取り消す」または「精算せずに完了」を使ってください'), { status: 409 });
      }

      // Recipients BEFORE the update — after cancelling, the route lookup should still
      // resolve, but reading it first means the notification list can never depend on the
      // new state.
      const recipients = await computeApplicationRecipients(client, app.id);

      await client.query(
        `UPDATE applications
            SET status        = 'CANCELLED',
                cancelled_at  = NOW(),
                cancelled_by  = $2,
                cancel_reason = $3,
                /* archived_at is what actually removes it from every hot query; the
                   partial indexes are built on archived_at IS NULL. */
                archived_at   = COALESCE(archived_at, NOW()),
                archive_reason = COALESCE(archive_reason, 'cancelled by applicant'),
                updated_at    = CURRENT_TIMESTAMP
          WHERE id = $1`,
        [app.id, req.user!.id, trimmed],
      );

      // Close anything still owed so the request leaves every 承認待ち list.
      await client.query(
        `UPDATE approval_steps
            SET status = 'CANCELLED'
          WHERE application_id = $1 AND status IN ('PENDING', 'WAITING')`,
        [app.id],
      );

      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'APPLICATION_CANCELLED', 'application', $2, $3::jsonb)`,
        [
          req.user!.id,
          app.id,
          // application_number is copied into the metadata on purpose: the row is purged after
          // the retention window and the audit entry has to stay readable without it.
          JSON.stringify({
            application_number: app.application_number,
            previous_status:    app.status,
            reason:             trimmed,
            by_admin:           !isOwner && isAdmin,
          }),
        ],
      );

      await insertOutboxEvent(client, {
        event_type:         'APPLICATION_CHANGED',
        entity_type:        'application',
        entity_id:          app.id,
        recipient_user_ids: [...new Set([...recipients, app.applicant_id, req.user!.id])],
        payload:            { type: 'cancel', applicationId: app.id },
      });

      return { id: app.id, recipients };
    });

    invalidateDashboardCache(result.recipients);
    // No mail/Chat notification yet: that needs an APP_CANCELLED NotificationEventType AND a
    // row in notification_templates, or notifyApplicationEvent just logs "template missing".
    // SSE already pulls the request out of every approver'"'"'s inbox, which is the urgent part.
    res.json({ message: '申請を取り消しました' });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message, errors: (e as { errors?: unknown }).errors }); return; }
    console.error('[applications] cancel failed:', err);
    res.status(500).json({ error: '申請の取り消しに失敗しました' });
  }
});

/* ── 精算取り消し / 未精算のまま完了 ─────────────────────────────────────────────
   Rules live in services/settlementLifecycle.ts. Both lock the row, close whatever
   settlement steps are still owed (so they leave every 承認待ち), audit with actor_id,
   and push SSE. The settlements row is KEPT (it is a record); 精算管理一覧 only shows
   SETTLEMENT_APPROVED / COMPLETED-and-not-waived, so it drops out by itself. */

const LIFECYCLE_SELECT = `
  SELECT a.id, a.applicant_id, a.status, a.application_number, t.pattern_id,
         ${SETTLEMENT_RETURNED_SQL('a')} AS settlement_returned
    FROM applications a
    JOIN form_templates t ON t.id = a.template_id
   WHERE a.id = $1
   FOR UPDATE OF a`;

type LifecycleRow = { id: string; applicant_id: string; status: string; application_number: string | null;
  pattern_id: number | null; settlement_returned: boolean };

async function closeOpenSettlementSteps(client: pg.PoolClient, appId: string): Promise<number> {
  const r = await client.query(
    `UPDATE approval_steps SET status = 'CANCELLED'
      WHERE application_id = $1 AND stage = 'SETTLEMENT' AND status IN ('PENDING', 'WAITING')`,
    [appId],
  );
  return r.rowCount ?? 0;
}

function sendLifecycleError(res: Response, err: unknown, label: string, fallback: string): void {
  const e = err as { status?: number; message?: string };
  if (e.status) { res.status(e.status).json({ error: e.message }); return; }
  console.error(`[applications] ${label} failed:`, err);
  res.status(500).json({ error: fallback });
}

// POST /applications/:id/withdraw-settlement — 精算取り消し: the 精算 comes back, the 申請 stays
// 未精算 (APPROVED). Applicant (or master admin), any time until 完了.
router.post('/:id/withdraw-settlement', async (req: Request, res: Response): Promise<void> => {
  const reason = String((req.body ?? {}).reason ?? '').trim().slice(0, 500) || null;
  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      const app = (await client.query(LIFECYCLE_SELECT, [req.params.id])).rows[0] as LifecycleRow | undefined;
      if (!app) throw Object.assign(new Error('申請が見つかりません'), { status: 404 });
      const isOwner = app.applicant_id === req.user!.id;
      const isAdmin = isMasterAdmin(req.user);
      if (!isOwner && !isAdmin) throw Object.assign(new Error('この精算を取り消す権限がありません'), { status: 403 });
      if (!canWithdrawSettlement(app)) {
        throw Object.assign(new Error('この申請の精算は取り消せません（精算中・精算承認済のみ）'), { status: 409 });
      }

      const recipients = await computeApplicationRecipients(client, app.id, { includeAccounting: true });
      const closedSteps = await closeOpenSettlementSteps(client, app.id);
      await client.query(
        /* settlement_data cleared on the APPLICATION so the page is plain 未精算 again (精算する
           shows, no stale 精算 tab). The settlements row keeps its copy — that is the record. */
        `UPDATE applications
            SET status = 'APPROVED', settlement_data = NULL, settlement_submitted_at = NULL,
                updated_at = CURRENT_TIMESTAMP
          WHERE id = $1`,
        [app.id],
      );
      /* Accounting may already have entered a 振込日 on a 精算承認済 settlement. That date
         belonged to the withdrawn 精算; the next one gets its own. Kept in the audit row. */
      const st = await client.query(
        `UPDATE settlements s SET transfer_date = NULL, updated_at = CURRENT_TIMESTAMP
           FROM (SELECT id, transfer_date FROM settlements WHERE application_id = $1 FOR UPDATE) old
          WHERE s.id = old.id AND s.status = 'PENDING_VERIFICATION'
          RETURNING old.transfer_date`,
        [app.id],
      );
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'SETTLEMENT_WITHDRAWN', 'application', $2, $3::jsonb)`,
        [req.user!.id, app.id, JSON.stringify({
          application_number: app.application_number,
          previous_status:    app.status,
          reason,
          closed_steps:       closedSteps,
          cleared_transfer_date: st.rows[0]?.transfer_date ?? null,
          by_admin:           !isOwner && isAdmin,
        })],
      );
      await insertOutboxEvent(client, {
        event_type:         'APPLICATION_CHANGED',
        entity_type:        'application',
        entity_id:          app.id,
        recipient_user_ids: [...new Set([...recipients, app.applicant_id, req.user!.id])],
        payload:            { type: 'settlement_withdrawn', applicationId: app.id },
      });
      return { recipients };
    });
    invalidateDashboardCache(result.recipients);
    res.json({ message: '精算を取り消しました。申請は未精算に戻りました' });
  } catch (err) {
    sendLifecycleError(res, err, 'withdraw-settlement', '精算の取り消しに失敗しました');
  }
});

// POST /applications/:id/close-unsettled — 未精算のまま完了: approved but never happened.
// COMPLETED + settlement_waived_*; can never be settled again. Reason required.
// Applicant, master admin, or 精算管理 (can_settle — closing settlements is their work;
// scope still applies: they must be able to read the application).
router.post('/:id/close-unsettled', async (req: Request, res: Response): Promise<void> => {
  const reason = String((req.body ?? {}).reason ?? '').trim();
  if (!reason) { res.status(400).json({ error: '理由を入力してください' }); return; }
  if (reason.length > 500) { res.status(400).json({ error: '理由は500文字以内で入力してください' }); return; }

  try {
    const actor = req.user!;
    const isAdmin = isMasterAdmin(actor);
    const isAccounting = !isAdmin && await can(actor, 'can_settle');

    const result = await withTransaction(async (client: pg.PoolClient) => {
      const app = (await client.query(LIFECYCLE_SELECT, [req.params.id])).rows[0] as LifecycleRow | undefined;
      if (!app) throw Object.assign(new Error('申請が見つかりません'), { status: 404 });
      const isOwner = app.applicant_id === actor.id;
      if (!isOwner && !isAdmin) {
        if (!isAccounting) throw Object.assign(new Error('この申請を完了にする権限がありません'), { status: 403 });
        await assertCanReadApp(actor, app.id);
      }
      if (!canCloseUnsettled(app)) {
        throw Object.assign(new Error('この申請は「精算せずに完了」にできません'), { status: 409 });
      }

      const recipients = await computeApplicationRecipients(client, app.id, { includeAccounting: true });
      const closedSteps = await closeOpenSettlementSteps(client, app.id);
      await client.query(
        `UPDATE applications
            SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP,
                settlement_waived_at = CURRENT_TIMESTAMP, settlement_waived_by = $2,
                settlement_waive_reason = $3, updated_at = CURRENT_TIMESTAMP
          WHERE id = $1 AND status = $4`,
        [app.id, actor.id, reason, app.status],
      );
      const actedAs = isOwner ? 'APPLICANT' : isAdmin ? 'ADMIN' : 'ACCOUNTING';
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'SETTLEMENT_WAIVED', 'application', $2, $3::jsonb)`,
        [actor.id, app.id, JSON.stringify({
          application_number: app.application_number,
          previous_status:    app.status,
          reason,
          closed_steps:       closedSteps,
          acted_as:           actedAs,
        })],
      );
      await insertOutboxEvent(client, {
        event_type:         'APPLICATION_CHANGED',
        entity_type:        'application',
        entity_id:          app.id,
        recipient_user_ids: [...new Set([...recipients, app.applicant_id, actor.id])],
        payload:            { type: 'settlement_waived', applicationId: app.id },
      });
      return { recipients };
    });
    invalidateDashboardCache(result.recipients);
    res.json({ message: '精算せずに完了しました' });
  } catch (err) {
    sendLifecycleError(res, err, 'close-unsettled', '完了処理に失敗しました');
  }
});

export default router;
