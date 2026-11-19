import { z } from 'zod';

const STAGES = ['RINGI', 'SETTLEMENT'] as const;
const ACTION_TYPES = ['APPROVE', 'CONFIRM'] as const;

// Role is a bounded string, not a static enum — admins can create custom roles
// (Users tab role tile) beyond the 12 built-in ones. The users_role_fkey FK
// (migration 076) is the actual validity check; an unknown role fails the
// UPDATE/INSERT with 23503, caught in usersRouter.ts.
const roleField = z.string().trim().min(1).max(32);

/* 日当 (yen/day) is now set PER USER, not derived from the role — 「ロールの廃止」.
   Bounded rather than a free integer: it feeds settlement money, and a typo of
   200000 would sail through and pay out. The four values on the sheet are
   2000/2200/2400/2600; the range leaves room without allowing an accident. */
const dailyAllowanceField = z.number().int().min(0).max(100000);

/* Pages this user may open. Bounded and route-shaped: it is written straight into
   users.nav_pages and read by the client to build the sidebar, so a junk value
   would render a dead nav item. Membership in the real page list is enforced by the
   UI, which builds the checkboxes from one shared catalogue (config/navPages.ts). */
const navPagesField = z.array(z.string().trim().regex(/^\/[a-z0-9-]*$/i).max(50)).max(50);

export const createUserSchema = z.object({
  full_name:     z.string().min(1).max(100),
  email:         z.string().email().max(255),
  role:          roleField,
  daily_allowance_rate: dailyAllowanceField.nullable().optional(),
  nav_pages:     navPagesField.optional(),
  is_admin:      z.boolean().optional(),
  department_id: z.string().uuid().optional().nullable(),
  work_location_id: z.string().uuid().optional().nullable(),
  password:      z.string().min(8).max(128).optional(),
  is_active:     z.boolean().optional(),
  /** KOT（King of Time）の従業員コード。任意 — 空なら未連携のまま作成される。 */
  kot_employee_code: z.string().max(64).optional().nullable(),
});
export type CreateUserBody = z.infer<typeof createUserSchema>;

export const updateUserSchema = z.object({
  full_name:     z.string().min(1).max(100).optional(),
  email:         z.string().email().max(255).optional(),
  role:          roleField.optional(),
  daily_allowance_rate: dailyAllowanceField.nullable().optional(),
  nav_pages:     navPagesField.optional(),
  is_admin:      z.boolean().optional(),
  department_id: z.string().uuid().optional().nullable(),
  work_location_id: z.string().uuid().optional().nullable(),
  password:      z.string().min(8).max(128).optional(),
  is_active:     z.boolean().optional(),
  /** KOT（King of Time）の従業員コード。空文字は「連携解除」として NULL に落とす。
   *  更新のみ — 作成時は空で、管理者があとから紐づける。 */
  kot_employee_code: z.string().max(64).optional().nullable(),
  /** 定期区間 — both stations or null (clear). Pre-fills 外出届 legs only. */
  commuter_pass: z.object({ from: z.string().trim().min(1).max(50), to: z.string().trim().min(1).max(50) })
    .nullable().optional(),
});
export type UpdateUserBody = z.infer<typeof updateUserSchema>;

export const createRouteSchema = z.object({
  template_id:   z.string().uuid(),
  department_id: z.string().uuid(),
  name:          z.string().min(1).max(200),
  stage:         z.enum(STAGES).optional(),
});
export type CreateRouteBody = z.infer<typeof createRouteSchema>;

export const addRouteStepSchema = z.object({
  approver_id:  z.string().uuid().optional(),
  label:        z.string().max(255).optional(),
  action_type:  z.enum(ACTION_TYPES).optional(),
  insert_after: z.number().int().nonnegative().optional(),
});
export type AddRouteStepBody = z.infer<typeof addRouteStepSchema>;

export const updatePermissionsSchema = z.object({
  canSubmit:  z.boolean(),
  canApprove: z.boolean(),
  canSettle:  z.boolean(),
  canAdmin:   z.boolean(),
  navPages:   z.array(z.string().max(50)).max(50),
});
export type UpdatePermissionsBody = z.infer<typeof updatePermissionsSchema>;

// ── Routing V2 schemas ────────────────────────────────────────────────────────

export const replaceApproverSchema = z.object({
  from_user_id:  z.string().uuid(),
  to_user_id:    z.string().uuid().nullable(),   // null = set all matching slots to NULL (skip)
  slot_id:       z.string().uuid().optional(),   // omit = replace across ALL slot positions
  dry_run:       z.boolean().optional(),         // true = return impact counts, no mutation
});
export type ReplaceApproverBody = z.infer<typeof replaceApproverSchema>;

// code is DB-required (NOT NULL, UNIQUE) but has no meaning anywhere in the
// app — not shown, not exported, not synced externally. Admins never type it;
// the server generates one. Rename only ever touches `name`.
export const createDepartmentSchema = z.object({
  name: z.string().trim().min(1).max(100),
});
export type CreateDepartmentBody = z.infer<typeof createDepartmentSchema>;

export const updateDepartmentSchema = z.object({
  name: z.string().trim().min(1).max(100),
});
export type UpdateDepartmentBody = z.infer<typeof updateDepartmentSchema>;

// Japanese only — English display is an i18n dictionary key (role_<CODE>)
// added by a developer when needed, not admin-authored per role. label_en is
// still stored (mirrored from label_ja) purely as the graceful fallback for
// languages/roles with no i18n entry yet — see rolesRouter.ts.
export const createRoleSchema = z.object({
  label_ja: z.string().trim().min(1).max(50),
});
export type CreateRoleBody = z.infer<typeof createRoleSchema>;

export const updateRoleSchema = z.object({
  label_ja: z.string().trim().min(1).max(50),
});
export type UpdateRoleBody = z.infer<typeof updateRoleSchema>;

export const upsertDeptSlotsSchema = z.object({
  slots: z.array(z.object({
    slot_id:     z.string().uuid(),
    approver_id: z.string().uuid().nullable(),
  })).min(1).max(50),
});
export type UpsertDeptSlotsBody = z.infer<typeof upsertDeptSlotsSchema>;

export const createSlotSchema = z.object({
  label_ja:  z.string().min(1).max(100),
  slot_type: z.enum(['RINGI', 'SETTLEMENT', 'SETTLE_MGR', 'CONFIRM']),
});
export type CreateSlotBody = z.infer<typeof createSlotSchema>;

/* 振込予定日・金額調整 を入力する承認スロット (migration 123).
   Only honoured on a SETTLEMENT slot — buildChain drops it anywhere else, so the
   route below refuses to set it on a slot that could never act on it. */
export const slotPaymentEntrySchema = z.object({
  payment_entry: z.boolean(),
});
export type SlotPaymentEntryBody = z.infer<typeof slotPaymentEntrySchema>;

export const upsertPatternSchema = z.object({
  name:        z.string().min(1).max(100),
  description: z.string().max(500).optional().nullable(),
  slot_ids:    z.array(z.string().uuid()).max(30),
});
export type UpsertPatternBody = z.infer<typeof upsertPatternSchema>;

export const upsertUserSlotsSchema = z.object({
  slots: z.array(z.object({
    slot_id:     z.string().uuid(),
    approver_id: z.string().uuid().nullable(),
  })).min(1).max(50),   // catalog can grow via custom slots; keep headroom
});
export type UpsertUserSlotsBody = z.infer<typeof upsertUserSlotsSchema>;

export const copyFromUserSchema = z.object({
  source_user_id: z.string().uuid(),
  force:          z.boolean().optional(),
});
export type CopyFromUserBody = z.infer<typeof copyFromUserSchema>;

export const bulkUpdateSlotSchema = z.object({
  department_id: z.string().uuid(),
  slot_id:       z.string().uuid(),
  approver_id:   z.string().uuid().nullable(),
});
export type BulkUpdateSlotBody = z.infer<typeof bulkUpdateSlotSchema>;

export const upsertTemplatePatternsSchema = z.object({
  patterns: z.array(z.object({
    pattern_id: z.string().uuid(),
    is_default: z.boolean(),
    priority:   z.number().int().nonnegative(),
  })),
});
export type UpsertTemplatePatternsBody = z.infer<typeof upsertTemplatePatternsSchema>;

export const upsertConditionsSchema = z.object({
  conditions: z.array(z.object({
    // NULL = applies to every approval pattern this template uses. Required before
    // migration 098; admins had to re-pick a route the template already implies.
    pattern_id:      z.string().uuid().nullable().optional(),
    user_id:         z.string().uuid().nullable().optional(),
    // ROLE_IN / ROLE_NOT_IN were added by migration 074 and offered by the UI, but were
    // missing here — saving a role condition failed validation with a 400.
    // ALWAYS (migration 101) = unconditional cut-off; condition_value is unused but the
    // column is NOT NULL, so the UI stores '1'.
    condition_type:  z.enum([
      'AMOUNT_LT', 'AMOUNT_GTE', 'DEPT_IN', 'DEPT_NOT_IN', 'ROLE_IN', 'ROLE_NOT_IN', 'ALWAYS',
    ]),
    condition_value: z.string().min(1),
    // Exactly one of these: stop AFTER a slot, or skip the whole phase (migration 098).
    stop_at_slot_id: z.string().uuid().nullable().optional(),
    skip_phase:      z.enum(['RINGI', 'SETTLEMENT', 'SETTLE_MGR', 'CONFIRM']).nullable().optional(),
    // NULL = compare against the schema's amount_field (the normal case).
    amount_field_name: z.string().max(100).nullable().optional(),
    // CSV of department ids the rule is limited to; NULL = every department (migration 100).
    // ANDs the criterion with a department, e.g. 「保健のSM未満」.
    dept_scope:        z.string().nullable().optional(),
  }).refine(
    (c) => (c.stop_at_slot_id == null) !== (c.skip_phase == null),
    { message: '打ち切るスロットか、スキップする段階のいずれか一方を指定してください' },
  )),
});
export type UpsertConditionsBody = z.infer<typeof upsertConditionsSchema>;

/* ── 勤務地 と 距離別通勤手当 ────────────────────────────────────────────────
   支給上限額 and the band amounts are money an approver never re-checks, so both
   are bounded rather than free integers — the same reasoning as
   dailyAllowanceField above, where a typo of 200000 would otherwise sail through.
   The sheet's largest value is 28,000/month. */
const yenPerMonthField = z.number().int().min(0).max(1_000_000);

export const createWorkLocationSchema = z.object({
  name:           z.string().trim().min(1).max(100),
  office_address: z.string().trim().max(500).nullable().optional(),
  cap_yen:        yenPerMonthField.optional(),
});
export type CreateWorkLocationBody = z.infer<typeof createWorkLocationSchema>;

export const updateWorkLocationSchema = z.object({
  name:           z.string().trim().min(1).max(100).optional(),
  office_address: z.string().trim().max(500).nullable().optional(),
  cap_yen:        yenPerMonthField.optional(),
});
export type UpdateWorkLocationBody = z.infer<typeof updateWorkLocationSchema>;

/* A band is a half-open interval [min_km, max_km). max_km null = "and above".
   The refine is what stops an inverted band being saved — it would silently never
   match, so every distance in that range would fall to the band below. */
export const upsertBandSchema = z.object({
  min_km:     z.number().min(0).max(10_000),
  max_km:     z.number().min(0).max(10_000).nullable().optional(),
  amount_yen: yenPerMonthField,
}).refine((b) => b.max_km == null || b.max_km > b.min_km, {
  message: '上限距離は下限距離より大きい必要があります',
  path:    ['max_km'],
});
export type UpsertBandBody = z.infer<typeof upsertBandSchema>;

/* 会社休日 — 祝日 and company closures. Both count as non-working days; the kind
   exists so a future year's 祝日 can be re-seeded without touching hand-entered
   company closures. */
export const createHolidaySchema = z.object({
  holiday_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD形式で入力してください'),
  label:        z.string().trim().min(1).max(80),
  kind:         z.enum(['PUBLIC', 'COMPANY', 'WORKDAY']).optional(),
});
export type CreateHolidayBody = z.infer<typeof createHolidaySchema>;
