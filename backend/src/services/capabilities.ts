/**
 * capabilities — the single source of truth for "may this actor do X?".
 *
 * WHY THIS EXISTS: capability checks used to be scattered as `canRoleApprove(role,
 * isAdmin, capOverrides?)` calls where `capOverrides` was an OPTIONAL argument.
 * Two call sites forgot to pass it, so per-user grants silently did nothing —
 * admins ticked a box and nothing happened. Taking the whole actor (never loose
 * fields) makes that class of bug unrepresentable.
 *
 * Resolution order, additive only — an override or the admin flag can GRANT a
 * capability, never revoke one. Revocation belongs to the role:
 *
 *   1. is_admin              → true for every capability (superset, by definition)
 *   2. per-user override     → true (user_capability_overrides)
 *   3. role_permissions flag → the role's default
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
  cap_overrides?: string[] | null;
}

/** True `is_admin` only — the one thing an override must never be able to grant. */
export const isSuperAdmin = (actor: CapActor | null | undefined): boolean =>
  Boolean(actor?.is_admin);

export async function can(actor: CapActor | null | undefined, cap: Capability): Promise<boolean> {
  if (!actor) return false;
  if (isSuperAdmin(actor)) return true;                  // 1. admin = superset
  if (actor.cap_overrides?.includes(cap)) return true;   // 2. per-user grant
  const map = await getRolePermissions();                // 3. role default (cached)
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
    out[c] = actor.cap_overrides?.includes(c) || Boolean(entry?.[c]);
  }
  return out;
}
