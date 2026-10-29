/**
 * What may be written to localStorage, and under which key.
 *
 * Extracted from main.tsx so it can be asserted — this is a security boundary,
 * not a performance tweak. Two rules live here:
 *
 *   1. WHOSE cache is it (persistKeyFor). The persisted cache used to sit under a
 *      single shared key, so signing in as B without an explicit logout rehydrated
 *      A's dashboard, counts and profile. The key now carries the user id, which is
 *      what makes it safe for logout to stop deleting the blob — the same user
 *      signing back in keeps their instant paint.
 *
 *   2. WHAT is allowed into it (shouldPersistKey). Because the blob now outlives
 *      the session, record-level personal data is excluded: one application's
 *      稟議/精算 contents, amounts and attendance should not sit on a shared PC's
 *      disk to save a round-trip. Org metadata and counts still persist, and that
 *      is where the instant paint actually comes from.
 *
 * NOTE: these strings are matched against `queryKey[0]` and MUST equal the real
 * keys. A previous version of this list held names that existed nowhere
 * ('accountingApps', 'historyApps', 'adminApps'), so it excluded nothing at all
 * while looking correct. If you rename a query key, rename it here too.
 */

export const persistKeyFor = (uid: string | null): string =>
  `ringo_rq_cache:${uid ?? 'anon'}`;

const EXCLUDED_PERSIST_KEYS = new Set([
  // Infinite / cursor-paginated lists: a rehydrated snapshot paints BEFORE any
  // request, so a stale or empty first page appeared and the real rows only
  // arrived after revalidation.
  'accountingSettlements', // 精算管理一覧
  'myApplications',        // 申請履歴
  'approvalHistory',       // 承認履歴
  'pendingApprovals',      // 承認待ち
  // Record-level personal data — see rule 2 above.
  'application',           // one application's full detail
  'unsettledApps',         // the signed-in user's outstanding settlements
  'search',                // application search results
  'auditLogs',             // 監査ログ
  'auditActions',
  'kot',                   // King of Time attendance
  'reminderPreview',       // 未処理リマインド 対象者プレビュー — names + backlog counts
]);

/** `false` = never written to disk. `queryKey` is React Query's raw key array. */
export function shouldPersistKey(queryKey: readonly unknown[]): boolean {
  const [k0, k1] = [String(queryKey[0]), queryKey[1]];
  if (EXCLUDED_PERSIST_KEYS.has(k0)) return false;
  // ['admin','applications',…] is infinite too, so queryKey[0] alone can't catch it.
  if (k0 === 'admin' && k1 === 'applications') return false;
  /* ['commute','context'] is the signed-in user's OWN 日当 / 支給上限額 / 距離別通勤手当.
     Personal pay data does not belong in a disk cache that outlives the session, and a
     stale snapshot would paint the wrong 通勤手当 before the refetch lands. Its sibling
     ['commute','calendar'] is org-wide holiday metadata and stays persisted — hence the
     two-level check rather than excluding 'commute' wholesale. */
  if (k0 === 'commute' && k1 === 'context') return false;
  return true;
}
