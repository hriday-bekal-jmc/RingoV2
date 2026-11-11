/**
 * What an application status LOOKS like, in one place.
 *
 * Nine pages each carried their own copy of this map and they had drifted apart:
 * SETTLEMENT_APPROVED was `badge-approved` in 申請履歴 but `badge-teal` on the
 * dashboard; COMPLETED was `badge-indigo` only on the detail page; PENDING_SETTLEMENT
 * showed a mustard pill next to a teal dot in the same row. The admin modal skipped
 * the shared `.badge-*` classes entirely and inlined raw Tailwind. So the same
 * application could wear three different colours depending on which screen you were
 * looking at — and the two that hardcoded their own ja/en strings drifted in wording
 * as well.
 *
 * The classes themselves live in index.css (`.badge-*`), so this module maps meaning
 * to an existing class and never invents styling.
 *
 * THE COLOUR RULE, shared with the route dots and the timeline:
 *   emerald = done · amber = needs attention · red = stopped · grey = not started
 *   and "current" is drawn as a LINE, never as a fill colour.
 */

/** Every status the API can put on an application. */
export const APP_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'RETURNED',
  'REJECTED',
  'PENDING_SETTLEMENT',
  'SETTLEMENT_APPROVED',
  'COMPLETED',
  'CANCELLED',
] as const;

export type AppStatus = typeof APP_STATUSES[number];

/**
 * status → `.badge-*` class.
 *
 * THESE VALUES ARE 申請履歴's, deliberately. Consolidating nine copies meant picking a
 * winner for each status they disagreed on, and the rule was "keep what is live on the
 * main list", not "pick the prettiest" — this module is a refactor, so a page should
 * look the same after adopting it. 申請履歴 is the page users spend their time on, so
 * its values became the app's.
 *
 * The one deliberate exception is CANCELLED, which is its own class rather than
 * `badge-draft`: 取り消し and 下書き are close to opposite meanings and were sharing one
 * grey pill.
 */
const BADGE: Record<AppStatus, string> = {
  DRAFT:               'badge-draft',
  PENDING_APPROVAL:    'badge-pending',
  APPROVED:            'badge-approved',
  RETURNED:            'badge-returned',
  REJECTED:            'badge-rejected',
  PENDING_SETTLEMENT:  'badge-mustard',
  SETTLEMENT_APPROVED: 'badge-approved',
  COMPLETED:           'badge-approved',
  CANCELLED:           'badge-cancelled',
};

/** The small leading dot on a list row — again exactly 申請履歴's existing values. */
const ROW_DOT: Record<AppStatus, string> = {
  DRAFT:               'bg-warmgray-400',
  PENDING_APPROVAL:    'bg-amber-400',
  APPROVED:            'bg-emerald-400',
  RETURNED:            'bg-amber-500',
  REJECTED:            'bg-red-400',
  PENDING_SETTLEMENT:  'bg-teal-400',
  SETTLEMENT_APPROVED: 'bg-emerald-400',
  COMPLETED:           'bg-emerald-400',
  CANCELLED:           'bg-warmgray-300',
};

/** i18n key for the status name, so the label is not re-typed per page either. */
const LABEL_KEY: Record<AppStatus, string> = {
  DRAFT:               'status_draft',
  PENDING_APPROVAL:    'status_pending',
  APPROVED:            'status_approved',
  RETURNED:            'status_returned',
  REJECTED:            'status_rejected',
  PENDING_SETTLEMENT:  'status_pending_settle',
  SETTLEMENT_APPROVED: 'status_settle_approved',
  COMPLETED:           'status_completed',
  CANCELLED:           'status_cancelled',
};

const isKnown = (s: string): s is AppStatus => (APP_STATUSES as readonly string[]).includes(s);

/** Badge class for a status. An unknown status falls back to the neutral draft pill. */
export function badgeClass(status: string): string {
  return isKnown(status) ? BADGE[status] : 'badge-draft';
}

/** Leading row-dot class for a status. */
export function rowDotClass(status: string): string {
  return isKnown(status) ? ROW_DOT[status] : 'bg-warmgray-300';
}

/**
 * Row-level treatment. Only CANCELLED has one: it is the single status where the row
 * itself should recede, because nothing about it is actionable any more. Everything
 * else keeps full contrast — dimming an in-progress row would hide live work.
 */
export function rowToneClass(status: string): string {
  return status === 'CANCELLED' ? 'opacity-60' : '';
}

/** Does this status mean the row's subject should read as struck through? */
export function isVoided(status: string): boolean {
  return status === 'CANCELLED';
}

/**
 * i18n key naming the status. Call as `t(statusLabelKey(s))` so every page shows the
 * same words — two pages used to carry their own hardcoded ja/en objects.
 */
export function statusLabelKey(status: string, settlementWaived?: unknown): string {
  /* 未精算のまま完了 (migration 144) is COMPLETED with a marker, not its own status —
     but it must never read as an ordinary 完了, which implies money was settled. */
  if (status === 'COMPLETED' && settlementWaived) return 'status_completed_unsettled';
  return isKnown(status) ? LABEL_KEY[status] : 'status_draft';
}
