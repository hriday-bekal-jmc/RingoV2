/**
 * The pages a user can be granted access to — one list, shared.
 *
 * Lived inside PermissionsTab as a local const. Page access is moving to the user
 * (ロールの廃止), so the user modal needs the same catalogue; a second copy would
 * drift the moment a page is added, and the failure is silent — the page simply
 * never appears as a checkbox on one of the two screens, so nobody can grant it.
 *
 * ORDER IS MEANINGFUL. It is the order pages appear in the sidebar, and both
 * editors normalise a user's saved list against it before writing, so stored
 * nav_pages are always in nav order rather than click order.
 */
export const ALL_NAV_ROUTES = [
  '/dashboard',
  '/approvals',
  '/approval-history',
  '/accounting',
  '/history',
  '/admin',
] as const;

export type NavRoute = typeof ALL_NAV_ROUTES[number];

export const NAV_ROUTE_LABELS: Record<string, { ja: string; en: string }> = {
  '/dashboard':        { ja: 'ダッシュ',   en: 'Dashboard' },
  '/approvals':        { ja: '承認待ち',   en: 'Approvals' },
  '/approval-history': { ja: '承認履歴',   en: 'Approval history' },
  '/accounting':       { ja: '精算管理',   en: 'Accounting' },
  '/history':          { ja: '申請履歴',   en: 'My applications' },
  '/admin':            { ja: '管理画面',   en: 'Admin panel' },
};

export const navRouteLabel = (route: string, lang: string): string =>
  NAV_ROUTE_LABELS[route]?.[lang === 'en' ? 'en' : 'ja'] ?? route;

/** Sort a selection into sidebar order — never store it in click order. */
export const orderNavPages = (pages: string[]): string[] =>
  ALL_NAV_ROUTES.filter((r) => pages.includes(r));
