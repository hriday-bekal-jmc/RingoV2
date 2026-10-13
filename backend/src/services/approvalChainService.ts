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
import { pickAmount, type FormSchema } from './settlementAmount';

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
  /** 振込予定日・金額調整 are entered at THIS slot's approval (migration 123). */
  payment_entry?: boolean;
}

interface SlotAssignment extends SlotRow {
  slot_id:     string;
  approver_id: string | null;
}

export interface ConditionRule {
  condition_type:  'AMOUNT_LT' | 'AMOUNT_GTE' | 'DEPT_IN' | 'DEPT_NOT_IN' | 'ROLE_IN'
                 | 'ROLE_NOT_IN' | 'ALWAYS';
  condition_value: string;
  /** Set = stop after this slot. NULL = skip the whole phase named by skip_phase. */
  stop_at_slot_id: string | null;
  /** Phase the stop slot belongs to — a cut-off only truncates its OWN phase. */
  stop_slot_type:  SlotType | null;
  stop_sort_order: number | null;
  /** Set = run none of this phase (migration 099). Mutually exclusive with the slot. */
  skip_phase:      SlotType | null;
  /** NULL = applies to every applicant; set = this applicant only (takes precedence). */
  user_id:         string | null;
  /** Override for which form field an AMOUNT rule reads. NULL = the schema's amount_field. */
  amount_field_name: string | null;
  /**
   * CSV of department ids the rule is limited to; NULL = every department (migration 100).
   * ANDed with the criterion above, which is the only way to say 「保健のSM未満」 — a bare
   * ROLE_IN of the same ranks would also fire for every other department.
   */
  dept_scope?: string | null;
}

/**
 * Where each phase's chain is cut short. One entry per phase, so a form can cap 稟議 at
 * 承認5 AND 精算 at 精算5 independently — which a single stop slot could never express.
 *
 * `slotId: null` means skip the phase ENTIRELY (not even its first approver). Its sortOrder
 * is -1 so the "longer chain wins" tie-break naturally prefers any real slot stop over a
 * full skip — a conflict must never silently remove more approvers than intended.
 */
export type PhaseStops = Map<SlotType, { slotId: string | null; sortOrder: number }>;

/** Sentinel sortOrder for "skip this whole phase" — below every real slot's sort_order. */
const SKIP_PHASE_ORDER = -1;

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
  const stops       = await evaluateConditions(client, ctx, patternId);
  const steps       = buildChain(assignments, stops, ctx.stageFilter ?? null);
  return { steps, patternId };
}

/* ── Preview ──────────────────────────────────────────────────────────────────
   Conditions ARE evaluated here, and the steps they cut are returned FLAGGED
   rather than dropped.

   It used to pass an empty stops map with the note "so user sees all approvers
   that run" — but that is precisely what it did not show: an applicant whose route
   is cut at 承認3 saw all six approvers and had no way to know two of them were
   never going to act. The route is the thing they are being asked to check.

   WHICH conditions can be decided here:
     DEPT_IN / DEPT_NOT_IN / ROLE_IN / ROLE_NOT_IN / ALWAYS — yes. They depend only
     on the applicant, which is known before a single field is filled in.
     AMOUNT_LT / AMOUNT_GTE — only once an amount exists. `liveAmount` carries the
     value the user has typed so far; without it those rules are LEFT OUT rather
     than evaluated against 0, because AMOUNT_LT(10000) matches at 0 and would grey
     out approvers who are certainly going to act. Fail toward showing more
     approval, the same direction matchesCondition fails.                        */
export async function previewChainForUser(
  client:      pg.PoolClient,
  applicantId: string,
  templateId:  string,
  patternId?:  string,
  liveAmount?: number | null,
): Promise<{
  steps:        ResolvedStep[];
  pattern_name: string;
  pattern_id:   string;
  all_patterns: Array<{ id: string; name: string; is_default: boolean }>;
  /** True when an AMOUNT rule could still shorten this route once a value is entered. */
  amount_dependent: boolean;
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

  /* Conditions that can be decided from the applicant alone, plus the AMOUNT rules
     only when a live amount was supplied. */
  const { stops, amountDependent } = await previewStops(client, ctx, resolvedPatternId, liveAmount);

  const steps = buildChain(assignments, stops, null, {
    reason: (phase) => {
      const label = PHASE_LABEL[phase] ?? phase;
      return {
        ja: `承認条件により、この${label}ステップは実行されません。`,
        en: `An approval condition stops the ${label} phase before this step, so it will not run.`,
      };
    },
  });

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
    amount_dependent: amountDependent,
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
    `SELECT s.id, s.slot_code, s.label_ja, s.slot_type, s.sort_order, s.payment_entry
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
    `SELECT s.id AS slot_id, s.slot_code, s.label_ja, s.slot_type, s.sort_order, s.payment_entry,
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

/**
 * Resolve every matching condition into AT MOST ONE cut-off PER PHASE.
 *
 * This used to return the first matching rule's slot id and nothing else, which made the
 * feature unusable in two ways:
 *   1. Only one rule could ever take effect. "Stop 稟議 at 承認5" and "stop 精算 at 精算5"
 *      cannot both be expressed by a single slot id — whichever matched first won and the
 *      other was unreachable.
 *   2. A stop slot belonging to another phase simply never matched during that phase's
 *      build, leaving it silently uncapped.
 *
 * CONFLICT RULE: when several matching rules target the SAME phase, the one that lets the
 * chain run LONGEST wins. Conditions are exemptions, and overlapping exemptions must not
 * compound into the shortest possible chain — fewer approvers means less oversight, so a
 * tie is resolved toward more approval, never less. A rule scoped to this specific
 * applicant (user_id set) always beats a global rule for its phase, however.
 */
/** Phase names as they read on the timeline — the reason text is shown to applicants. */
const PHASE_LABEL: Record<string, string> = {
  RINGI: '稟議', SETTLEMENT: '精算', SETTLE_MGR: '精算管理', CONFIRM: '確認',
};

/**
 * Stops for the PREVIEW, plus whether an amount rule could still change the answer.
 *
 * Deliberately a separate function from evaluateConditions rather than a flag on it:
 * that one runs at submit, where every rule must be evaluated against real form data
 * and any shortcut is a wrong approval chain. This one is allowed to say "not yet
 * known", and the two must not be able to drift into each other.
 */
async function previewStops(
  client:     pg.PoolClient,
  ctx:        ChainContext,
  patternId:  string,
  liveAmount: number | null | undefined,
): Promise<{ stops: PhaseStops; amountDependent: boolean }> {
  const res = await client.query(
    `SELECT ac.condition_type, ac.condition_value, ac.stop_at_slot_id, ac.user_id,
            ac.skip_phase, ac.amount_field_name, ac.dept_scope,
            s.slot_type  AS stop_slot_type,
            s.sort_order AS stop_sort_order
       FROM approval_conditions ac
       LEFT JOIN approval_slots s ON s.id = ac.stop_at_slot_id
      WHERE ac.template_id = $1
        AND (ac.pattern_id IS NULL OR ac.pattern_id = $2)
        AND (ac.user_id IS NULL OR ac.user_id = $3)`,
    [ctx.templateId, patternId, ctx.applicantId],
  );
  const rules = res.rows as ConditionRule[];
  if (rules.length === 0) return { stops: new Map(), amountDependent: false };

  const amountRules = rules.filter((r) => r.condition_type.startsWith('AMOUNT'));
  const hasAmount   = Number.isFinite(liveAmount as number);

  /* No amount yet → drop the amount rules entirely. resolvePhaseStops would compare
     against 0 otherwise, and 0 satisfies every AMOUNT_LT threshold. */
  const usable = hasAmount ? rules : rules.filter((r) => !r.condition_type.startsWith('AMOUNT'));

  /* One amount for every AMOUNT rule regardless of amount_field_name: the caller sends
     the value of the schema's headline field, which is what those rules read by default.
     A rule naming a different field is reported as amount-dependent but not applied —
     guessing which field the client meant would be worse than saying "not yet known". */
  const amounts = new Map<string, number>();
  if (hasAmount) {
    for (const r of amountRules) {
      if (r.amount_field_name == null) amounts.set('', Number(liveAmount));
    }
  }

  const stops = resolvePhaseStops(usable, amounts, ctx.departmentId, ctx.applicantRole ?? null);
  const amountDependent = amountRules.some((r) => !hasAmount || r.amount_field_name != null);
  return { stops, amountDependent };
}

async function evaluateConditions(
  client:    pg.PoolClient,
  ctx:       ChainContext,
  patternId: string,
): Promise<PhaseStops> {
  const stops: PhaseStops = new Map();

  // LEFT JOIN: a skip-phase rule has no stop slot at all.
  const res = await client.query(
    `SELECT ac.condition_type, ac.condition_value, ac.stop_at_slot_id, ac.user_id,
            ac.skip_phase, ac.amount_field_name, ac.dept_scope,
            s.slot_type  AS stop_slot_type,
            s.sort_order AS stop_sort_order
       FROM approval_conditions ac
       LEFT JOIN approval_slots s ON s.id = ac.stop_at_slot_id
      WHERE ac.template_id = $1
        AND (ac.pattern_id IS NULL OR ac.pattern_id = $2)
        AND (ac.user_id IS NULL OR ac.user_id = $3)`,
    [ctx.templateId, patternId, ctx.applicantId],
  );
  if (res.rows.length === 0) return stops;

  const rules = res.rows as ConditionRule[];

  // Each AMOUNT rule may name its own source field, so resolve per distinct field once.
  const amountByField = new Map<string, number>();
  for (const r of rules) {
    if (!r.condition_type.startsWith('AMOUNT')) continue;
    const key = r.amount_field_name ?? '';
    if (!amountByField.has(key)) {
      amountByField.set(key, await resolveConditionAmount(client, ctx, r.amount_field_name));
    }
  }

  return resolvePhaseStops(rules, amountByField, ctx.departmentId, ctx.applicantRole ?? null);
}

/**
 * The number an AMOUNT_LT / AMOUNT_GTE rule is compared against.
 *
 * Uses the SAME detector as the accounting page (services/settlementAmount.ts → pickAmount),
 * whose first choice is the schema's `amount_field` — the field an admin explicitly marked as
 * the headline amount in the form builder. This replaced a local `extractAmount` that scanned
 * a hardcoded name list ('amount', 'total', 'grand_total', …) and ignored `amount_field`
 * entirely, so a 1万円 rule only worked if a field happened to be named one of those. Two
 * places deciding "the amount" differently is how a rule silently never fires.
 *
 * Schema is picked by phase: a settlement-stage build is paired with settlement_data by its
 * caller, so it must be read against settlement_schema. Only loaded when an AMOUNT rule
 * exists — a dept/role-only form pays nothing for this.
 */
async function resolveConditionAmount(
  client:    pg.PoolClient,
  ctx:       ChainContext,
  fieldName: string | null,
): Promise<number> {
  // An explicitly named field needs no schema at all — read it straight from the answers.
  if (fieldName) {
    const n = Number(ctx.formData[fieldName]);
    return Number.isFinite(n) ? n : 0;
  }

  const phases = ctx.stageFilter == null
    ? []
    : (Array.isArray(ctx.stageFilter) ? ctx.stageFilter : [ctx.stageFilter]);
  const isSettlementPhase = phases.includes('SETTLEMENT') && !phases.includes('RINGI');

  const res = await client.query(
    `SELECT COALESCE(v.schema_definition, ft.schema_definition) AS ringi_schema,
            COALESCE(v.settlement_schema, ft.settlement_schema) AS settlement_schema
       FROM form_templates ft
       LEFT JOIN form_template_versions v
              ON v.template_id = ft.id AND v.is_active = TRUE
      WHERE ft.id = $1`,
    [ctx.templateId],
  );
  const row = res.rows[0] as { ringi_schema: FormSchema | null; settlement_schema: FormSchema | null } | undefined;
  if (!row) return 0;

  const schema = isSettlementPhase ? row.settlement_schema : row.ringi_schema;
  return pickAmount(schema, ctx.formData);
}

/**
 * Pure half of evaluateConditions — kept separate so the conflict rule is unit-testable.
 *
 * `amounts` maps an amount_field_name override ('' = the schema's amount_field) to the value
 * read for it, so two AMOUNT rules on the same form can compare against different fields.
 */
export function resolvePhaseStops(
  rules:         ConditionRule[],
  amounts:       Map<string, number> | number,
  departmentId:  string | null,
  applicantRole: string | null,
): PhaseStops {
  const stops: PhaseStops = new Map();
  // Per-phase: does a rule scoped to this applicant already own the cut-off?
  const userScoped = new Set<SlotType>();
  const amountFor = (r: ConditionRule): number =>
    typeof amounts === 'number' ? amounts : (amounts.get(r.amount_field_name ?? '') ?? 0);

  for (const rule of rules) {
    if (!matchesCondition(rule, amountFor(rule), departmentId, applicantRole)) continue;

    // A skip-phase rule has no slot; its phase comes from skip_phase instead.
    const phase = rule.skip_phase ?? rule.stop_slot_type;
    if (!phase) continue;                 // malformed row — the 099 CHECK forbids it
    const slotId    = rule.skip_phase ? null : rule.stop_at_slot_id;
    const sortOrder = rule.skip_phase ? SKIP_PHASE_ORDER : (rule.stop_sort_order ?? 0);

    const current = stops.get(phase);
    const isUser  = rule.user_id != null;

    // A global rule can never displace a user-specific one for the same phase.
    if (!isUser && userScoped.has(phase)) continue;

    // A user-specific rule takes over from a global one outright; between two rules of the
    // same scope the LONGER chain (later slot) wins — and a full phase skip, at
    // SKIP_PHASE_ORDER, therefore loses to any real slot stop.
    const takes = current == null
      || (isUser && !userScoped.has(phase))
      || sortOrder > current.sortOrder;

    if (takes) {
      stops.set(phase, { slotId, sortOrder });
      if (isUser) userScoped.add(phase);
    }
  }
  return stops;
}

/* extractAmount removed — see resolveConditionAmount above. It guessed from a hardcoded key
   list and, failing that, returned the first positive number anywhere in the form, which
   could compare a rule against 走行距離 or 参加人数. pickAmount uses the admin-declared
   amount_field instead. */

/**
 * Does this rule apply to the applicant?
 *
 * A condition SHORTENS the approval chain, so every branch is written to fail closed: when the
 * input needed to decide is missing, the answer is "no match" and the full route runs.
 *
 * The NOT_IN pair used to read `!departmentId || …`, which treated a MISSING value as "not in
 * the list" and matched. An applicant with no department or no role therefore skipped approvers
 * because their record was incomplete — nobody decided that, and it is exactly the case where
 * more oversight is wanted, not less. An unset value is now simply unknown, so it matches
 * nothing.
 *
 * A non-numeric threshold is likewise no match: `amount < parseFloat('ABC')` is false via NaN,
 * and `amount >= NaN` is false too, so both amount branches already fail closed.
 *
 * `dept_scope` (migration 100) is a PRE-FILTER, not a criterion: it ANDs the rule with a set of
 * departments so 「保健のSM未満」 can be said at all. A bare ROLE_IN would have matched the same
 * ranks in every other department and removed approvers nobody meant to remove. NULL = every
 * department, which is what every rule written before 100 means.
 */
function matchesCondition(rule: ConditionRule, amount: number, departmentId: string | null, applicantRole: string | null): boolean {
  const csvValues = (v: string) => v.split(',').map((s) => s.trim()).filter(Boolean);

  // Fail closed, like every other branch here: a scoped rule whose applicant has no department
  // cannot be shown to apply, so it does not. An empty scope string is treated as unscoped —
  // it is an unfinished edit, and reading it as "no department qualifies" would quietly disable
  // the rule instead of showing the admin their mistake.
  if (rule.dept_scope) {
    const scope = csvValues(rule.dept_scope);
    if (scope.length > 0 && (!departmentId || !scope.includes(departmentId))) return false;
  }

  // ALWAYS = an unconditional cut-off, for a route that is simply shorter for this form
  // (出張伺いのGMどまり). Every other type needs a fact about the applicant; this one is the
  // form's own shape, and faking it with `AMOUNT_GTE 0` would read as a money rule forever.
  // Note it deliberately IGNORES dept_scope's fail-closed rule above only in the sense that
  // an unscoped ALWAYS matches everyone — a SCOPED one still has to pass the scope check.
  if (rule.condition_type === 'ALWAYS') return true;

  const list = csvValues(rule.condition_value);
  // An EMPTY list is a half-finished rule, not "nobody is in it". Without this guard a
  // NOT_IN rule with nothing selected is vacuously true and shortens the route for every
  // single applicant — the exact opposite of a rule that has not been configured yet.
  const configured = list.length > 0;
  switch (rule.condition_type) {
    case 'AMOUNT_LT':   return amount < parseFloat(rule.condition_value);
    case 'AMOUNT_GTE':  return amount >= parseFloat(rule.condition_value);
    case 'DEPT_IN':     return configured && !!departmentId  &&  list.includes(departmentId);
    case 'DEPT_NOT_IN': return configured && !!departmentId  && !list.includes(departmentId);
    case 'ROLE_IN':     return configured && !!applicantRole &&  list.includes(applicantRole);
    case 'ROLE_NOT_IN': return configured && !!applicantRole && !list.includes(applicantRole);
    default:            return false;
  }
}

/**
 * Assemble the chain, truncating each phase at its own cut-off.
 *
 * A single stage build routinely spans SEVERAL phases — stageFilterFor('SETTLEMENT') returns
 * ['SETTLEMENT','SETTLE_MGR','CONFIRM'], and a pattern-1 ringi build returns
 * ['RINGI','CONFIRM']. The previous implementation ended the whole loop with `break` on the
 * stop slot, so capping 精算 at 精算5 ALSO deleted the 精算管理 and 確認必須 steps that sort
 * after it — silently removing acknowledgment steps that must always exist. Closing one
 * phase at a time keeps the other phases intact.
 *
 * Acknowledgment phases are never truncated by another phase's rule; only a rule whose own
 * stop slot lives in SETTLE_MGR/CONFIRM can shorten them.
 */
export function buildChain(
  assignments: SlotAssignment[],
  stops:       PhaseStops,
  stageFilter: SlotType | SlotType[] | null,
  /**
   * PREVIEW ONLY. When set, a step a condition cuts off is still returned, flagged
   * `inactive` with the reason this function is handed, instead of being dropped.
   *
   * Submission must never pass this: a cut step must not become an approval_steps
   * row, or it would sit in someone's 承認待ち forever. The default keeps the
   * original behaviour, so every existing caller is unaffected.
   */
  keepCut?: { reason: (phase: SlotType) => { ja: string; en: string } },
): ResolvedStep[] {
  const steps: ResolvedStep[] = [];
  let order = 1;
  const allowed = stageFilter == null ? null : (Array.isArray(stageFilter) ? stageFilter : [stageFilter]);
  const closed = new Set<SlotType>();

  for (const slot of assignments) {
    // Skip slots that don't match the requested stage(s) (RINGI / SETTLEMENT / CONFIRM)
    if (allowed && !allowed.includes(slot.slot_type)) continue;
    // NULL approver_id = admin left this slot empty for this user → silently skip
    if (!slot.approver_id) continue;

    /* Is this slot past its phase's cut-off? Computed per slot rather than with the
       running `closed` set used below, so a preview can answer it for EVERY slot —
       including the ones after the cut, which the loop used to `continue` past. */
    const stop = stops.get(slot.slot_type);
    const phaseSkipped = stop != null && stop.slotId === null;
    const pastStop     = closed.has(slot.slot_type);
    const isCut        = phaseSkipped || pastStop;

    if (isCut && !keepCut) continue;
    if (isCut && keepCut) {
      steps.push({
        step_order:  order++,
        approver_id: slot.approver_id,
        label:       slot.label_ja,
        action_type: (slot.slot_type === 'CONFIRM' || slot.slot_type === 'SETTLE_MGR')
          ? 'CONFIRM' : 'APPROVE',
        stage:       slot.slot_type,
      /* Only a SETTLEMENT slot can carry this. A flag ticked on a RINGI or CONFIRM
         slot is a deliberate NO-OP: there is no settlement row to write a 振込予定日
         or a 金額調整 to at that point in the flow, so the obligation would be
         unsatisfiable and the approval unpassable. */
        payment_entry: slot.slot_type === 'SETTLEMENT' && slot.payment_entry === true,
        inactive:        true,
        inactive_reason: keepCut.reason(slot.slot_type),
      });
      continue;
    }

    // 精算管理 + 確認必須 are acknowledge-only — never approve/return/reject.
    const actionType = (slot.slot_type === 'CONFIRM' || slot.slot_type === 'SETTLE_MGR')
      ? 'CONFIRM' : 'APPROVE';
    steps.push({
      step_order:  order++,
      approver_id: slot.approver_id,
      label:       slot.label_ja,
      action_type: actionType,
      stage:       slot.slot_type,
      /* Only a SETTLEMENT slot can carry this. A flag ticked on a RINGI or CONFIRM
         slot is a deliberate NO-OP: there is no settlement row to write a 振込予定日
         or a 金額調整 to at that point in the flow, so the obligation would be
         unsatisfiable and the approval unpassable. */
      payment_entry: slot.slot_type === 'SETTLEMENT' && slot.payment_entry === true,
    });

    // Condition matched on this phase → this slot is the last one it runs. Everything
    // after it in the same phase is cut (and, with keepCut, reported as such).
    if (stop?.slotId === slot.slot_id) closed.add(slot.slot_type);
  }

  return steps;
}
