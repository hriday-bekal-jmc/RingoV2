import { useAuth } from '../context/AuthContext';
import { getPermissions, type RolePermissions, type NavPermission } from '../config/permissions';

/**
 * What the CURRENT user may see and do.
 *
 * Reads only the signed-in user: `cap_overrides` / `cap_denies` (their capability
 * rows) and `nav_pages` (their page access). The ROLE grants nothing — it was
 * removed from the resolver in ロールの廃止 and is now a label, so this hook no
 * longer fetches /permissions at all. That query used to run on the sidebar,
 * dashboard, approvals and profile of every page load.
 *
 * Display only. `services/capabilities.ts` re-checks every capability on every
 * request, so a stale client can never widen access — at worst it renders a nav
 * item that answers 403.
 */

// Master list of all nav items with canonical labels + icons
// Labels here are fallback only — Sidebar.tsx overrides via i18n
export const ALL_NAV_ITEMS: NavPermission[] = [
  { to: '/dashboard',        label: 'ダッシュボード', icon: '▦' },
  { to: '/approvals',        label: '承認待ち',       icon: '🔔' },
  { to: '/approval-history', label: '承認履歴',       icon: '📋' },
  { to: '/accounting',       label: '精算管理',       icon: '▤' },
  { to: '/history',          label: '申請履歴',       icon: '⟲' },
  { to: '/admin',            label: '管理画面',       icon: '⚙' },
];

export function usePermissions(roleOverride?: string, isAdminOverride?: boolean): RolePermissions {
  const { user } = useAuth();
  const role    = roleOverride    ?? user?.role     ?? 'MEMBER';
  const isAdmin = isAdminOverride ?? user?.is_admin ?? false;

  // Static defaults still supply the non-capability bits of RolePermissions.
  const staticPerms = getPermissions(role, isAdmin);

  const allow = user?.cap_overrides ?? [];
  const deny  = user?.cap_denies ?? [];
  // Mirrors services/capabilities.ts exactly: admin → DENY → ALLOW → false.
  const has = (cap: string) => isAdmin || (!deny.includes(cap) && allow.includes(cap));

  const canViewAll    = has('can_view_all');
  const canApproveAll = has('can_approve_all');
  // 全社承認 no longer acts (view-only since 管理者代行承認も廃止), so it no longer
  // implies approval menus.
  const canApprove = has('can_approve');
  const canSettle  = has('can_settle');
  const canAdmin   = has('can_admin');

  /* Nav is EXACTLY the user's page list — 表示ページ in ユーザー設定 is the answer, not
     a hint. Capabilities used to add pages here (can_settle pulled in 精算管理 even
     when it was deselected), which made the checkboxes look ignored. The modal now
     ticks the matching page when a capability is granted, so the list is right at
     the point of editing instead of being second-guessed at render time.
     Admin is the one exception: it is an absolute superset server-side. */
  const navItems = isAdmin
    ? ALL_NAV_ITEMS
    : ALL_NAV_ITEMS.filter((n) => (user?.nav_pages ?? ['/dashboard']).includes(n.to));

  return {
    ...staticPerms,
    canSubmit: has('can_submit'),
    canApprove,
    canSettle,
    canAdmin,
    canViewAll,
    canApproveAll,
    navItems,
  };
}
