/**
 * capabilities — the single source of truth for "may this actor do X?".
 *
 * WHY THIS EXISTS: capability checks used to be scattered as `canRoleApprove(role,
 * isAdmin, capOverrides?)` calls where `capOverrides` was an OPTIONAL argument.
 * Two call sites forgot to pass it, so per-user grants silently did nothing —
 * admins ticked a box and nothing happened. Taking the whole actor (never loose
 * fields) makes that class of bug unrepresentable.
 *
 * Resolution order (same precedence as most RBAC systems: explicit deny wins):
 *
 *   1. is_admin              → true for every capability. Absolute on purpose — a
 *                              partially-denied admin would be incoherent; drop the
 *                              admin flag itself to restrict someone.
 *   2. per-user DENY         → false, even if the role grants it (migration 089).
 *                              This is the "everyone in this role except her" case.
 *   3. per-user ALLOW        → true
 *   4. role_permissions flag → the role's default
 *   5. otherwise             → false
 *
 * Scope vs capability: a capability says WHAT actions are allowed; it does not by
 * itself decide WHICH records are visible. Record scope lives in authz.ts
 * (assertCanReadApp) — keep the two separate.
 */
import { getRolePermissions } from './rolePermissionsCache';

export type Capability =
  | 'can_submit'
  | 'can_approve'      // eligible to be assigned as an approver (see 088)
  | 'can_settle'       // 精算管理アクセス — accounting page + settlement records
  | 'can_admin'        // 管理者パネルアクセス — admin pages, NOT permission granting
  | 'can_view_all'     // 全社閲覧 — read every application, no actions
  | 'can_approve_all'; // 全社承認 — read + act on any application (audited)

/** Minimum shape every caller already has on req.user. */
export interface CapActor {
  role?:          string | null;
  is_admin?:      boolean | null;
  /** Capabilities explicitly GRANTED to this user (effect = ALLOW). */
  cap_overrides?: string[] | null;
  /** Capabilities explicitly REVOKED for this user (effect = DENY) — beats the role. */
  cap_denies?:    string[] | null;
}

/** True `is_admin` only — the one thing an override must never be able to grant. */
export const isSuperAdmin = (actor: CapActor | null | undefined): boolean =>
  Boolean(actor?.is_admin);

export async function can(actor: CapActor | null | undefined, cap: Capability): Promise<boolean> {
  if (!actor) return false;
  if (isSuperAdmin(actor)) return true;                  // 1. admin = superset
  if (actor.cap_denies?.includes(cap)) return false;     // 2. explicit deny wins
  if (actor.cap_overrides?.includes(cap)) return true;   // 3. per-user grant
  const map = await getRolePermissions();                // 4. role default (cached)
  const entry = map[actor.role ?? ''];
  return entry ? Boolean(entry[cap]) : false;
}

/** Resolve several at once — one cache read instead of N. */
export async function capsOf(
  actor: CapActor | null | undefined,
  caps: readonly Capability[],
): Promise<Record<Capability, boolean>> {
  const out = {} as Record<Capability, boolean>;
  if (!actor) { for (const c of caps) out[c] = false; return out; }
  if (isSuperAdmin(actor)) { for (const c of caps) out[c] = true; return out; }
  const map = await getRolePermissions();
  const entry = map[actor.role ?? ''];
  for (const c of caps) {
    out[c] = actor.cap_denies?.includes(c)
      ? false                                            // explicit deny wins
      : (actor.cap_overrides?.includes(c) || Boolean(entry?.[c]));
  }
  return out;
}

/**
 * May this actor see EVERY application (company-wide lists and the 全社ビュー
 * toggle)? True for is_admin, 全社閲覧 (read-only) and 全社承認. Kept here so the
 * approvals list, approval history and assertCanReadApp can't drift apart.
 */
export async function canSeeAllApplications(actor: CapActor | null | undefined): Promise<boolean> {
  const c = await capsOf(actor, ['can_view_all', 'can_approve_all']);
  return c.can_view_all || c.can_approve_all;
}
