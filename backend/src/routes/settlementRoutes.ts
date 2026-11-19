import { Router, Request, Response } from 'express';
import { withTransaction } from '../config/db';
import { requireAuth } from '../middlewares/authMiddleware';
import { mutationLimiter } from '../middlewares/rateLimit';
import { insertOutboxEvent } from '../services/eventOutbox';
import { computeApplicationRecipients } from '../services/eventRecipients';
import { skipStepsThroughApplicant, type ResolvedStep } from '../services/approvalStepService';
import { resolveChainFromUserSlots } from '../services/approvalChainService';
import { applyComputedFormData, validateFormData, validationFailure } from '../services/formValidation';
import { buildComputeContext } from '../services/computeContext';
import { claimFilesForApplication } from '../services/fileCleanup';
import { notifyApplicationEvent }                 from '../services/notificationService';
import type pg from 'pg';
import { stampReceiptNumbers } from '../services/receiptNumbers';

const router = Router();
router.use(requireAuth);
router.use(mutationLimiter);

async function insertSettlementApprovalSteps(
  client: pg.PoolClient,
  applicationId: string,
  steps: ResolvedStep[],
): Promise<void> {
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    await client.query(
      // slot_type keeps the originating slot (SETTLEMENT | SETTLE_MGR | CONFIRM); stage stays
      // 'SETTLEMENT' because every stage-scoped query relies on it, and slot_type is what
      // distinguishes 精算管理 from 確認必須 in the timeline.
      // payment_entry = this step must collect 振込予定日 / 金額調整 (migration 123).
      `INSERT INTO approval_steps (application_id, step_order, stage, slot_type, approver_id, label, action_type, status, payment_entry)
       VALUES ($1, $2, 'SETTLEMENT', $3, $4, $5, $6, $7, $8)`,
      [applicationId, s.step_order, s.stage, s.approver_id, s.label, s.action_type, i === 0 ? 'PENDING' : 'WAITING', s.payment_entry ?? false],
    );
  }
}

// POST /settlements — create settlement and start settlement approval route
router.post('/', async (req: Request, res: Response): Promise<void> => {
  const { application_id, actual_amount, settlement_data, pattern_id: chosen_pattern_id } = req.body as {
    application_id:  string;
    actual_amount:   number;
    settlement_data: Record<string, unknown>;
    pattern_id?:     string;
  };
  const applicant_id  = req.user!.id;
  const department_id = req.user!.department_id;

  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      const appRes = await client.query(
        `SELECT status, template_id, template_version_id FROM applications
         WHERE id = $1 AND applicant_id = $2 FOR UPDATE`,
        [application_id, applicant_id],
      );
      if (appRes.rows.length === 0 || appRes.rows[0].status !== 'APPROVED') {
        throw Object.assign(new Error('この申請はまだ精算できる状態ではありません。'), { status: 400 });
      }

      const app = appRes.rows[0] as { template_id: string; template_version_id: string | null };
      const schemaRes = await client.query(
        `SELECT COALESCE(v.settlement_schema, active_v.settlement_schema) AS settlement_schema, t.component_type
         FROM form_templates t
         LEFT JOIN form_template_versions v ON v.id = $2
         LEFT JOIN LATERAL (
           SELECT settlement_schema
           FROM form_template_versions
           WHERE template_id = t.id AND is_active = TRUE
           LIMIT 1
         ) active_v ON TRUE
         WHERE t.id = $1`,
        [app.template_id, app.template_version_id],
      );
      const settlementSchema = schemaRes.rows[0]?.settlement_schema;
      /* The context must be supplied or applyComputedFormData rewrites every
         日当-derived computed field to 0 — including the amount_field the accounting
         page pays from. One builder for every write path in the app, so no entry
         point can drift apart from the others again. */
      const settleCtx = await buildComputeContext(client, applicant_id, settlement_data);
      const normalizedSettlementData = applyComputedFormData(
        settlementSchema, settlement_data, settleCtx, schemaRes.rows[0]?.component_type, 'settlement',
      );
      if (settlementSchema) {
        const errors = validateFormData(settlementSchema, normalizedSettlementData,
          { componentType: schemaRes.rows[0]?.component_type, phase: 'settlement' });
        if (errors.length > 0) {
          throw validationFailure(errors);
        }
      }
      const normalizedActualAmount = Number(normalizedSettlementData.actual_amount ?? actual_amount) || 0;

      const settleRes = await client.query(
        `INSERT INTO settlements (application_id, actual_amount, settlement_data, status,
                                  daily_rate_applied)
         VALUES ($1, $2, $3::jsonb, 'PENDING_VERIFICATION', $4)
         RETURNING id`,
        [application_id, normalizedActualAmount, JSON.stringify(normalizedSettlementData), settleCtx._daily_rate],
      );
      await claimFilesForApplication(client, application_id, applicant_id, normalizedSettlementData);
      await stampReceiptNumbers(client, application_id);   // 領収書番号 (143)

      await client.query(
        `UPDATE applications SET status = 'PENDING_SETTLEMENT' WHERE id = $1`,
        [application_id],
      );

      const { steps: rawSettleSteps, patternId: resolvedPatternId } = await resolveChainFromUserSlots(client, {
        applicantId:   applicant_id,
        departmentId:  department_id ?? null,
        applicantRole: req.user!.role,
        templateId:    app.template_id,
        formData:      settlement_data ?? {},
        patternId:     chosen_pattern_id,
        stageFilter:   'SETTLEMENT',
      });
      const routePolicy = skipStepsThroughApplicant(rawSettleSteps, applicant_id);
      const resolvedSteps = routePolicy.steps;

      if (resolvedSteps.length > 0) {
        await insertSettlementApprovalSteps(client, application_id, resolvedSteps);
      } else {
        await client.query(
          `UPDATE applications SET status = 'SETTLEMENT_APPROVED', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
          [application_id],
        );
      }

      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($3, 'SETTLEMENT_SUBMIT', 'application', $1, $2::jsonb)`,
        [application_id, JSON.stringify({
          pattern_id: resolvedPatternId,
          steps: resolvedSteps.length,
          skipped_steps: routePolicy.skipped_steps,
          skipped_through_step_order: routePolicy.skipped_through_step_order,
          auto_approved: resolvedSteps.length === 0,
        }), req.user!.id],
      );

      const recipients = await computeApplicationRecipients(client, application_id, { includeAccounting: true });
      await insertOutboxEvent(client, {
        event_type:         'APPLICATION_SUBMITTED',
        entity_type:        'application',
        entity_id:          application_id,
        recipient_user_ids: recipients,
        payload:            { type: 'settlement_start', applicationId: application_id },
      });

      return settleRes.rows[0] as { id: string };
    });

    notifyApplicationEvent('SETTLEMENT_SUBMITTED', application_id, { actor_id: applicant_id });
    res.status(201).json({ message: '精算申請を提出しました', settlement: result });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message, errors: (e as { errors?: unknown }).errors }); return; }
    console.error('[settlements] create failed:', err);
    res.status(500).json({ error: '精算の作成に失敗しました' });
  }
});

export default router;
