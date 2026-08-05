// Approval chain resolver — User × Pattern cross-reference model.
//
// Each applicant has 18 named slot assignments (user_approval_slots).
// Each approval pattern marks which slots are active (approval_pattern_slots).
// Chain = applicant's assigned approvers × pattern's active slots, filtered by stage.
//
// NULL approver_id in a slot = admin left it empty = silently skip.
// stageFilter = one or more SlotTypes (null returns all).
// SETTLE_MGR (精算管理) and CONFIRM (確認必須) are ACKNOWLEDGMENT phases: they get
// action_type='CONFIRM' and never block a stage from finalizing.

import type pg from 'pg';
import type { ResolvedStep } from './approvalStepService';

export type SlotType = 'RINGI' | 'SETTLEMENT' | 'SETTLE_MGR' | 'CONFIRM';

export interface ChainContext {
  applicantId:    string;
  departmentId:   string | null;
  applicantRole?: string | null;
  templateId:     string;
  formData:       Record<string, unknown>;
  patternId?:     string;           // caller-supplied pattern (secondary pattern override)
  stageFilter?:   SlotType | SlotType[] | null;  // filter chain to one/more stages; null = all
}

interface SlotRow {
  id:         string;
  slot_code:  string;
  label_ja:   string;
  slot_type:  SlotType;
  sort_order: number;
}

interface SlotAssignment extends SlotRow {
  slot_id:     string;
  approver_id: string | null;
}

interface ConditionRule {
  condition_type:  'AMOUNT_LT' | 'AMOUNT_GTE' | 'DEPT_IN' | 'DEPT_NOT_IN' | 'ROLE_IN' | 'ROLE_NOT_IN';
  condition_value: string;
  stop_at_slot_id: string;
}

// A form's workflow type (form_templates.pattern_id) decides which phases it
// actually runs. The approval pattern only supplies approvers WITHIN those phases;
// slots for a phase the form doesn't have are inert (dropped at submission). Use
// this as the single source of truth so preview + warnings match execution.
//   1 = ringi only, 2 = settlement only, 3 = ringi → settlement.
export function allowedStagesForWorkflow(workflowType: number): SlotType[] {
  if (workflowType === 1) return ['RINGI', 'CONFIRM'];
  if (workflowType === 2) return ['SETTLEMENT', 'SETTLE_MGR', 'CONFIRM'];
  return ['RINGI', 'SETTLEMENT', 'SETTLE_MGR', 'CONFIRM'];
}

// ── Main resolver ─────────────────────────────────────────────────────────────
export async function resolveChainFromUserSlots(
  client: pg.PoolClient,
  ctx:    ChainContext,
): Promise<{ steps: ResolvedStep[]; patternId: string }> {
  const patternId   = await resolvePatternId(client, ctx);
  const activeSlots = await loadPatternSlots(client, patternId);
  const assignments = await loadUserSlotAssignments(client, ctx.applicantId, activeSlots, ctx.departmentId);
  const stopSlotId  = await evaluateConditions(client, ctx, patternId);
  const steps       = buildChain(assignments, stopSlotId, ctx.stageFilter ?? null);
  return { steps, patternId };
}

// ── Preview (no condition evaluation — for route-preview UI) ─────────────────
export async function previewChainForUser(
  client:      pg.PoolClient,
  applicantId: string,
  templateId:  string,
  patternId?:  string,
): Promise<{
  steps:        ResolvedStep[];
  pattern_name: string;
  pattern_id:   string;
  all_patterns: Array<{ id: string; name: string; is_default: boolean }>;
  // Active slots for the resolved pattern that have NO approver for this applicant
  // (neither personal nor dept). Drives the actionable "assign these slots" message
  // instead of a blank "contact admin" — tells the admin exactly what's missing.
  unassigned_slots: Array<{ slot_code: string; label: string; slot_type: SlotType }>;
}> {
  const roleRes = await client.query(`SELECT role, department_id FROM users WHERE id = $1`, [applicantId]);
  const roleRow = roleRes.rows[0] as { role: string; department_id: string | null } | undefined;
  const applicantRole = roleRow?.role ?? null;
  // Use the applicant's real department so the dept-level slot fallback applies —
  // otherwise users whose approvers come from dept_approval_slots (not personal
  // user_approval_slots) get an empty preview, while submission (which passes the
  // dept) would resolve fine. Preview must match submission.
  const departmentId = roleRow?.department_id ?? null;
  const ctx: ChainContext = { applicantId, departmentId, applicantRole, templateId, formData: {}, patternId };
  const resolvedPatternId = await resolvePatternId(client, ctx);

  const [patternRes, allPatternsRes, activeSlots, wfRes] = await Promise.all([
    client.query(`SELECT name FROM approval_patterns WHERE id = $1`, [resolvedPatternId]),
    client.query(
      `SELECT ap.id, ap.name, ftp.is_default
       FROM form_template_patterns ftp
       JOIN approval_patterns ap ON ap.id = ftp.pattern_id
       WHERE ftp.template_id = $1 AND ap.is_active = TRUE
       ORDER BY ftp.is_default DESC, ftp.priority DESC`,
      [templateId],
    ),
    loadPatternSlots(client, resolvedPatternId),
    client.query(`SELECT pattern_id FROM form_templates WHERE id = $1`, [templateId]),
  ]);

  const assignmentsAll = await loadUserSlotAssignments(client, applicantId, activeSlots, departmentId);

  // Keep only the slots for phases this form actually runs — a pattern may carry
  // extra-phase slots (e.g. settlement slots on a ringi-only form) that never
  // execute, so preview + unassigned must not show them.
  const allowed = allowedStagesForWorkflow(Number((wfRes.rows[0] as { pattern_id?: number } | undefined)?.pattern_id ?? 3));
  const assignments = assignmentsAll.filter((a) => allowed.includes(a.slot_type));

  // Slots the (in-phase) pattern needs but this applicant has no approver for →
  // surfaced so the admin can fill exactly those.
  const unassigned_slots = assignments
    .filter((a) => !a.approver_id)
    .map((a) => ({ slot_code: a.slot_code, label: a.label_ja, slot_type: a.slot_type }));

  // Preview shows the in-phase chain (no conditions) so user sees all approvers that run
  const steps = buildChain(assignments, null, null);

  // Enrich with actual approver names + avatars — single batch query
  if (steps.length > 0) {
    const ids = [...new Set(steps.map(s => s.approver_id))];
    const usersRes = await client.query(
      `SELECT id, full_name, avatar_url FROM users WHERE id = ANY($1::uuid[])`,
      [ids],
    );
    const byId = new Map(
      (usersRes.rows as { id: string; full_name: string; avatar_url: string | null }[])
        .map(u => [u.id, u]),
    );
    for (const step of steps) {
      const u = byId.get(step.approver_id);
      if (u) { step.approver_name = u.full_name; step.approver_avatar = u.avatar_url; }
    }
  }

  return {
    steps,
    pattern_name: (patternRes.rows[0] as { name: string } | undefined)?.name ?? '',
    pattern_id:   resolvedPatternId,
    all_patterns: allPatternsRes.rows as Array<{ id: string; name: string; is_default: boolean }>,
    unassigned_slots,
  };
}

// ── Internal helpers ──────────────────────────────────────────────────────────

async function resolvePatternId(client: pg.PoolClient, ctx: ChainContext): Promise<string> {
  // Caller-supplied pattern takes precedence if it's actually assigned to this template
  if (ctx.patternId) {
    const check = await client.query(
      `SELECT 1 FROM form_template_patterns WHERE template_id = $1 AND pattern_id = $2`,
      [ctx.templateId, ctx.patternId],
    );
    if (check.rows.length > 0) return ctx.patternId;
  }

  const res = await client.query(
    `SELECT pattern_id FROM form_template_patterns
     WHERE template_id = $1 AND is_default = TRUE
     ORDER BY priority DESC LIMIT 1`,
    [ctx.templateId],
  );
  if (res.rows.length === 0) {
    throw Object.assign(
      new Error('この申請フォームには承認パターンが設定されていません。管理者にお問い合わせください。'),
      { status: 422 },
    );
  }
  return res.rows[0].pattern_id as string;
}

async function loadPatternSlots(client: pg.PoolClient, patternId: string): Promise<SlotRow[]> {
  const res = await client.query(
    `SELECT s.id, s.slot_code, s.label_ja, s.slot_type, s.sort_order
     FROM approval_pattern_slots aps
     JOIN approval_slots s ON s.id = aps.slot_id
     WHERE aps.pattern_id = $1
     ORDER BY s.sort_order ASC`,
    [patternId],
  );
  return res.rows as SlotRow[];
}

async function loadUserSlotAssignments(
  client:       pg.PoolClient,
  applicantId:  string,
  activeSlots:  SlotRow[],
  departmentId: string | null,
): Promise<SlotAssignment[]> {
  if (activeSlots.length === 0) return [];
  const slotIds = activeSlots.map((s) => s.id);
  // Priority: user slot → dept slot fallback → NULL (skip)
  // COALESCE(uas.approver_id, das.approver_id): user assignment wins; dept is fallback when user row absent or NULL
  const res = await client.query(
    `SELECT s.id AS slot_id, s.slot_code, s.label_ja, s.slot_type, s.sort_order,
            COALESCE(uas.approver_id, das.approver_id) AS approver_id
     FROM approval_slots s
     LEFT JOIN user_approval_slots uas ON uas.slot_id = s.id AND uas.user_id = $1
     LEFT JOIN dept_approval_slots das ON das.slot_id = s.id AND das.department_id = $2
     WHERE s.id = ANY($3::uuid[])
     ORDER BY s.sort_order ASC`,
    [applicantId, departmentId, slotIds],
  );
  return res.rows as SlotAssignment[];
}

async function evaluateConditions(
  client:    pg.PoolClient,
  ctx:       ChainContext,
  patternId: string,
): Promise<string | null> {
  const res = await client.query(
    `SELECT condition_type, condition_value, stop_at_slot_id
     FROM approval_conditions
     WHERE template_id = $1 AND pattern_id = $2
       AND (user_id IS NULL OR user_id = $3)
     ORDER BY user_id NULLS LAST`,
    [ctx.templateId, patternId, ctx.applicantId],
  );
  if (res.rows.length === 0) return null;

  const amount = extractAmount(ctx.formData);
  for (const rule of res.rows as ConditionRule[]) {
    if (matchesCondition(rule, amount, ctx.departmentId, ctx.applicantRole ?? null)) {
      return rule.stop_at_slot_id;
    }
  }
  return null;
}

function extractAmount(formData: Record<string, unknown>): number {
  const candidates = [
    'amount', 'total', 'grand_total', 'total_amount',
    'request_amount', 'settlement_total', 'estimated_amount',
  ];
  for (const key of candidates) {
    const v = formData[key];
    if (v != null) {
      const n = parseFloat(String(v));
      if (isFinite(n)) return n;
    }
  }
  for (const v of Object.values(formData)) {
    const n = parseFloat(String(v ?? ''));
    if (isFinite(n) && n > 0) return n;
  }
  return 0;
}

function matchesCondition(rule: ConditionRule, amount: number, departmentId: string | null, applicantRole: string | null): boolean {
  const csvValues = (v: string) => v.split(',').map((s) => s.trim());
  switch (rule.condition_type) {
    case 'AMOUNT_LT':   return amount < parseFloat(rule.condition_value);
    case 'AMOUNT_GTE':  return amount >= parseFloat(rule.condition_value);
    case 'DEPT_IN':     return !!departmentId && csvValues(rule.condition_value).includes(departmentId);
    case 'DEPT_NOT_IN': return !departmentId || !csvValues(rule.condition_value).includes(departmentId);
    case 'ROLE_IN':     return !!applicantRole && csvValues(rule.condition_value).includes(applicantRole);
    case 'ROLE_NOT_IN': return !applicantRole || !csvValues(rule.condition_value).includes(applicantRole);
    default:            return false;
  }
}

function buildChain(
  assignments: SlotAssignment[],
  stopSlotId:  string | null,
  stageFilter: SlotType | SlotType[] | null,
): ResolvedStep[] {
  const steps: ResolvedStep[] = [];
  let order = 1;
  const allowed = stageFilter == null ? null : (Array.isArray(stageFilter) ? stageFilter : [stageFilter]);

  for (const slot of assignments) {
    // Skip slots that don't match the requested stage(s) (RINGI / SETTLEMENT / CONFIRM)
    if (allowed && !allowed.includes(slot.slot_type)) continue;
    // NULL approver_id = admin left this slot empty for this user → silently skip
    if (!slot.approver_id) continue;

    // 精算管理 + 確認必須 are acknowledge-only — never approve/return/reject.
    const actionType = (slot.slot_type === 'CONFIRM' || slot.slot_type === 'SETTLE_MGR')
      ? 'CONFIRM' : 'APPROVE';
    steps.push({
      step_order:  order++,
      approver_id: slot.approver_id,
      label:       slot.label_ja,
      action_type: actionType,
      stage:       slot.slot_type,
    });

    // stopSlotId = condition match → include this slot then halt
    if (stopSlotId && slot.slot_id === stopSlotId) break;
  }

  return steps;
}
