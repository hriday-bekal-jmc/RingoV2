/**
 * SSEProvider — single persistent SSE connection per browser tab.
 *
 * Backend now uses outbox + Redis pub/sub + targeted recipients, so each
 * event we receive is meant for this user. We map the event to a minimal
 * set of React Query keys and debounce invalidations to coalesce bursts
 * (e.g. submit → approve in quick succession).
 *
 * Why per-event keys + debounce:
 *   - Before: every SSE event invalidated 4 broad keys → 4 refetches per event
 *     even when only one was affected. With multiple events per second, this
 *     thrashed React Query caches and triggered many overlapping HTTP requests.
 *   - Now: each event chooses a small set of keys to invalidate, and a 50ms
 *     debounce batches invalidations across a burst. Result: one refetch per
 *     burst of related events.
 */
import { useEffect, useRef } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useAuth } from '../context/AuthContext';
import { recordSse, registerCoveredKeys, startTimingCapture } from '../dev/devDiagnostics';

// In dev: use relative path so Vite proxy handles auth cookies correctly.
// In prod: VITE_API_BASE_URL must be set to the backend origin (e.g. https://api.ringo.jp/api).
const SSE_URL = import.meta.env.VITE_API_BASE_URL
  ? `${(import.meta.env.VITE_API_BASE_URL as string).replace(/\/api$/, '')}/api/events`
  : '/api/events';

// ─── Invalidation key map ────────────────────────────────────────────────────
//
// Each entry returns the React Query keys that should be marked stale for
// the given event. Keys are query-key prefixes (TanStack matches deeply).
// Pick the SMALLEST set that captures real staleness — avoid blanket invalidation.
//
// Why no broad `['myApplications']` invalidation:
//   The dashboard summary endpoint is now its own cached resource. We invalidate
//   it explicitly rather than the old fanned-out keys.
type KeyList = Array<readonly unknown[]>;

interface SubmitPayload    { applicationId?: string; type?: string }
interface ChangePayload    { applicationId?: string; type?: string }
interface ApprovalPayload  { applicationId?: string; type?: string; final?: boolean }
interface SettlementPayload{ applicationId?: string; type?: string }
interface CsvPayload       { jobId?: string }

function keysForApprovalAction(d: ApprovalPayload): KeyList {
  const keys: KeyList = [
    ['dashboard', 'summary'],
    ['dashboard', 'admin-overview'],
    ['pendingApprovals'],
    ['pendingApprovalsFull'],           // dashboard "pending approvals" drawer
    ['unsettledApps'],                  // dashboard "awaiting settlement" drawer
    ['approvalHistory'],
    ['admin', 'applications'],          // admin list view
    ['auditLogs'], ['auditActions'],    // 監査ログ + its action filter list
    ['search'],                         // global search rows carry a status
    ['accountingSettlements'],          // accounting inbox flips when SETTLEMENT step closes / final approval
  ];
  if (d.applicationId) {
    keys.push(['application', d.applicationId]);
    keys.push(['appDetail', d.applicationId]);            // approval modal's own detail query
    keys.push(['admin', 'application', d.applicationId]); // admin detail modal
    keys.push(['route-preview']);
  }
  // Any approval action (approve/return/reject) changes the app status →
  // invalidate applicant's history list unconditionally, not just on final.
  // Previously guarded by `d.final` which left dashboard dots stale after return.
  keys.push(['myApplications']);
  return keys;
}

function keysForApplicationSubmitted(d: SubmitPayload): KeyList {
  const keys: KeyList = [
    ['dashboard', 'summary'],
    ['dashboard', 'admin-overview'],
    ['myApplications'],
    ['pendingApprovals'],         // approver's inbox flips
    ['pendingApprovalsFull'],     // dashboard "pending approvals" drawer
    ['admin', 'applications'],    // admin list view
    ['auditLogs'], ['auditActions'],    // 監査ログ + its action filter list
    ['search'],                         // global search rows carry a status
  ];
  if (d.applicationId) {
    keys.push(['application', d.applicationId]);
    keys.push(['appDetail', d.applicationId]);            // approval modal's own detail query
    keys.push(['admin', 'application', d.applicationId]);
  }
  // Settlement-stage submits affect accounting list. Includes pattern_id=2
  // direct-settlement submits (type='submit') which now create a settlements row.
  keys.push(['accountingSettlements']);
  return keys;
}

function keysForApplicationChanged(d: ChangePayload): KeyList {
  const keys: KeyList = [
    ['dashboard', 'summary'],
    ['dashboard', 'admin-overview'],
    ['myApplications'],
    ['admin', 'applications'],
    ['auditLogs'], ['auditActions'],    // 監査ログ + its action filter list
    ['search'],                         // global search rows carry a status
    /* 取り消し / 精算取り消し / 未精算のまま完了 close open steps and can move a record in or
       out of 精算管理 and 未精算 — those lists must drop it without a reload. */
    ['pendingApprovals'], ['pendingApprovalsFull'],
    ['accountingSettlements'], ['unsettledApps'],
  ];
  if (d.applicationId) {
    keys.push(['application', d.applicationId]);
    keys.push(['appDetail', d.applicationId]);            // approval modal's own detail query
    keys.push(['admin', 'application', d.applicationId]);
  }
  return keys;
}

function keysForSettlementAction(d: SettlementPayload): KeyList {
  const keys: KeyList = [
    ['dashboard', 'summary'],
    ['dashboard', 'admin-overview'],
    ['accountingSettlements'],
    ['unsettledApps'],                  // dashboard "awaiting settlement" drawer
    ['admin', 'applications'],
    ['auditLogs'], ['auditActions'],
    ['search'],
  ];
  if (d.applicationId) {
    keys.push(['application', d.applicationId]);
    keys.push(['appDetail', d.applicationId]);            // approval modal's own detail query
    keys.push(['admin', 'application', d.applicationId]);
  }
  return keys;
}

function keysForCsvReady(_d: CsvPayload): KeyList {
  // Polling component handles UI; SSE just nudges status query to refetch.
  return [['csv-export-status']];
}

function keysForPermissionsUpdated(): KeyList {
  return [
    ['permissions'], ['dashboard', 'summary'],
    // The viewer's OWN effective permissions were the only thing refreshed here, so an admin
    // watching the permissions table saw nothing until the reference staleTime expired.
    ['admin-role-permissions'],
  ];
}

/**
 * Shared admin reference data changed. The server sends group NAMES, not keys, so the mapping
 * lives on the side that owns the keys — the backend must not have to know how admin tabs are
 * cached.
 *
 * An unknown scope invalidates nothing rather than throwing: a newer server may emit a group
 * this build has never heard of, and a stale tab beats a dead SSE handler.
 */
const ADMIN_REF_KEYS: Record<string, KeyList> = {
  // ['admin','user-overrides'] = per-user capability grants, edited in the same tab as the
  // user itself, so a change to either must refresh both.
  users:         [['admin', 'users'], ['admin', 'user-overrides'], ['userDailyRates']],
  // Two separate department queries exist (the editor and a lighter picker list). Missing the
  // second is what left ["admin","departments-list"] uncovered in the diagnostics report —
  // a reminder that "I mapped departments" is not the same as "I mapped every department key".
  departments:   [['admin', 'departments'], ['admin', 'departments-list'],
                  ['admin', 'users']],                              // users show dept names
  roles:         [['admin', 'roles'], ['admin-role-permissions']],
  permissions:   [['admin-role-permissions'], ['permissions'], ['admin', 'users']],
  notifications: [['admin', 'notification-templates'], ['admin', 'notify-var-defs']],
  /* 'allowance' scope kept as a no-op target: the server still names it when a role
     is deleted, and an unknown scope must not throw. Nothing queries role rates now
     — 日当 rides on ['admin','users'] with the rest of the user record. */
  allowance:     [['admin', 'users']],
  /* 勤務地 and the 通勤手当 bands. Also invalidates the user list, which renders a
     location name per row and would otherwise keep a renamed place on screen. */
  commute:       [['admin', 'work-locations'], ['admin', 'users'], ['admin', 'commute-rule-versions'],
                  /* The 会社休日 list, and the two places a holiday or a rate shows up
                     on a form a user has OPEN: the 日数 preview for 休暇/在宅
                     (date_diff_excludes) and the server context behind 通勤手当・支給額.
                     Without these three the event refreshed only the admin tables it
                     was fired from, and an applicant kept the old number on screen
                     until staleTime expired. */
                  ['admin', 'holidays'], ['commute', 'calendar'], ['commute', 'context'],
                  /* 変更後の勤務地 select options (useOptionsSource). */
                  ['commute', 'work-locations']],
  templates:     [['admin', 'templates'], ['form-templates'], ['templates'], ['template']],
  routes:        [['admin', 'approval-patterns'], ['admin', 'approval-slots'],
                  ['admin', 'template-patterns'], ['admin', 'template-conditions'],
                  ['admin', 'routes'],             // legacy routes tab
                  ['admin', 'user-slots'],         // admin viewing that user's slot assignment
                  ['route-preview'], ['route-preview-settle']],
};

function keysForAdminRefUpdated(d: { scopes?: string[] }): KeyList {
  const scopes = Array.isArray(d.scopes) ? d.scopes : [];
  // '*' = "everything was cleared" → invalidate every group we know about.
  const all = scopes.includes('*') ? Object.keys(ADMIN_REF_KEYS) : scopes;
  const keys: KeyList = [];
  for (const scope of all) keys.push(...(ADMIN_REF_KEYS[scope] ?? []));
  return keys;
}

function keysForTemplateUpdated(): KeyList {
  // Invalidate all cached template schemas + the list on dashboard/new-app.
  // ['template'] prefix matches ['template', code] for any code.
  return [
    ['template'], ['templates'], ['dashboard', 'summary'],
    // A schema edit changes which number fields exist, so the condition editor's
    // "compare against" list must not keep offering fields that were renamed or removed.
    ['admin', 'template-amount-fields'],
  ];
}

function keysForRouteChanged(): KeyList {
  // Admin changed a user's slot assignments, a pattern, or the slot catalog itself.
  // Refetch the applicant's route preview (new application + detail settlement) so
  // new approvers show live, and the ADMIN-side catalogs so another admin's open
  // editor doesn't keep rendering the old phase layout. The server Redis cache is
  // already cleared by invalidateChainPreviews, so these refetches recompute fresh.
  return [
    ['route-preview'],
    ['route-preview-settle'],
    ['admin', 'approval-slots'],     // slot catalog (phases, labels, types)
    ['admin', 'approval-patterns'],  // which slots each pattern activates
    // The condition editor reads all three: which routes a form uses (drives whether the
    // route select appears at all), the rules themselves, and the slots they may point at.
    // Without these an open editor keeps offering deleted slots and shows stale rules.
    ['admin', 'template-patterns'],
    ['admin', 'template-conditions'],
    // A user's slot assignment emits ROUTE_CHANGED to that user; the admin looking at that
    // user's slots needs the same nudge, and the legacy routes tab reads its own key.
    ['admin', 'user-slots'],
    ['admin', 'routes'],
  ];
}

// ── Dev diagnostics: what this map is able to invalidate ─────────────────────
// Derived by calling every handler with a dummy id, so it cannot drift from the
// handlers above. /dev/diagnostics diffs this against the live query cache to surface
// keys NOTHING invalidates — the silent "why is it stale" class of bug.
const DUMMY = { applicationId: '00000000-0000-0000-0000-000000000000' };
export const ALL_INVALIDATED_KEYS: string[] = [
  ...keysForApprovalAction(DUMMY),
  ...keysForApplicationSubmitted(DUMMY),
  ...keysForApplicationChanged(DUMMY),
  ...keysForSettlementAction(DUMMY),
  ...keysForCsvReady({}),
  ...keysForPermissionsUpdated(),
  ...keysForAdminRefUpdated({ scopes: ['*'] }),
  ...keysForTemplateUpdated(),
  ...keysForRouteChanged(),
].map((k) => JSON.stringify(k));

/* Reconnect policy. EventSource retries on its own after a dropped connection, but if
   the server ever answers with a non-200 (503 "busy", 401 during a deploy restart...)
   the browser closes the stream FOR GOOD: the tab then stays silent until a reload,
   the "I only see changes after logging out and in" symptom. We take over from there
   with capped exponential backoff + jitter, and reconnect at once when the tab is
   shown again or the network returns. */
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS  = 30_000;
const backoffMs = (attempt: number): number =>
  Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt) * (0.5 + Math.random() / 2);

// ─── Batched invalidation ────────────────────────────────────────────────────
//
// Coalesce all invalidation requests in a 50ms window so a burst of events
// (e.g. user resubmits then immediately gets approved) triggers one batch
// of refetches instead of one per event.

const DEBOUNCE_MS = 50;

function createDebouncedInvalidator(queryClient: QueryClient): {
  enqueue: (keys: KeyList) => void;
  flush:   () => void;
} {
  // Use a Set of stringified keys for dedup; map back to arrays on flush.
  const pending = new Map<string, readonly unknown[]>();
  let timer: number | null = null;

  const flush = (): void => {
    timer = null;
    if (pending.size === 0) return;
    const keys = Array.from(pending.values());
    pending.clear();
    for (const k of keys) {
      queryClient.invalidateQueries({ queryKey: k as unknown[] });
    }
  };

  const enqueue = (keys: KeyList): void => {
    for (const k of keys) {
      pending.set(JSON.stringify(k), k);
    }
    if (timer !== null) return;
    timer = window.setTimeout(flush, DEBOUNCE_MS);
  };

  return { enqueue, flush };
}

export function SSEProvider({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuth();
  const queryClient = useQueryClient();
  const esRef = useRef<EventSource | null>(null);

  useEffect(() => {
    if (!isAuthenticated) return;
    if (esRef.current) return; // StrictMode double-invoke guard

    const debounced = createDebouncedInvalidator(queryClient);
    // Dev diagnostics (no-ops unless /dev/diagnostics is opened).
    registerCoveredKeys(ALL_INVALIDATED_KEYS);
    startTimingCapture();
    const enqueue = (event: string, keys: ReturnType<typeof keysForRouteChanged>): void => {
      recordSse(event, keys);
      debounced.enqueue(keys);
    };

    // ── Event handlers ───────────────────────────────────────────────────
    const onApprovalAction = (e: MessageEvent): void => {
      const data = JSON.parse(e.data ?? '{}') as ApprovalPayload;
      enqueue('APPROVAL_ACTION', keysForApprovalAction(data));
    };
    const onAppSubmitted = (e: MessageEvent): void => {
      const data = JSON.parse(e.data ?? '{}') as SubmitPayload;
      enqueue('APPLICATION_SUBMITTED', keysForApplicationSubmitted(data));
    };
    const onAppChanged = (e: MessageEvent): void => {
      const data = JSON.parse(e.data ?? '{}') as ChangePayload;
      enqueue('APPLICATION_CHANGED', keysForApplicationChanged(data));
    };
    const onSettlementAction = (e: MessageEvent): void => {
      const data = JSON.parse(e.data ?? '{}') as SettlementPayload;
      enqueue('SETTLEMENT_ACTION', keysForSettlementAction(data));
    };
    const onCsvReady = (e: MessageEvent): void => {
      const data = JSON.parse(e.data ?? '{}') as CsvPayload;
      enqueue('CSV_EXPORT_READY', keysForCsvReady(data));
    };
    const onPermissionsUpdated = (): void => {
      enqueue('PERMISSIONS_UPDATED', keysForPermissionsUpdated());
    };
    const onAdminRefUpdated = (e: MessageEvent): void => {
      const data = JSON.parse(e.data ?? '{}') as { scopes?: string[] };
      enqueue('ADMIN_REF_UPDATED', keysForAdminRefUpdated(data));
    };
    const onTemplateUpdated = (): void => {
      enqueue('TEMPLATE_UPDATED', keysForTemplateUpdated());
    };
    const onRouteChanged = (): void => {
      enqueue('ROUTE_CHANGED', keysForRouteChanged());
    };


    // ── Admin changed THIS user's profile (role / dept / active / password) ─
    // Backend emits via outbox → emitToUsers([userId], 'user-state-changed').
    // Re-dispatch as window CustomEvent so AuthContext can listen without
    // depending directly on the SSE plumbing.
    const onUserStateChanged = (): void => {
      window.dispatchEvent(new CustomEvent('ringo:user-state-changed'));
    };

    const LISTENERS: Array<[string, (e: MessageEvent) => void]> = [
      ['APPROVAL_ACTION',       onApprovalAction],
      ['APPLICATION_SUBMITTED', onAppSubmitted],
      ['APPLICATION_CHANGED',   onAppChanged],
      ['SETTLEMENT_ACTION',     onSettlementAction],
      ['CSV_EXPORT_READY',      onCsvReady],
      ['PERMISSIONS_UPDATED',   onPermissionsUpdated],
      ['ADMIN_REF_UPDATED',     onAdminRefUpdated],
      ['TEMPLATE_UPDATED',      onTemplateUpdated],
      ['ROUTE_CHANGED',         onRouteChanged],
      ['user-state-changed',    onUserStateChanged],
    ];

    /* After any gap, refetch everything SSE would have refreshed. Per-user outbox events
       are replayed via Last-Event-ID, but broadcasts (ADMIN_REF_UPDATED, TEMPLATE_UPDATED...)
       are not, so whatever happened while we were offline would otherwise stay stale.
       invalidateQueries only refetches queries that are on screen; the rest are just
       marked stale. */
    const resync = (): void => {
      enqueue('SSE_RESYNC', ALL_INVALIDATED_KEYS.map((k) => JSON.parse(k) as unknown[]));
      onUserStateChanged(); // own permissions / nav pages too
    };

    let disposed = false;
    let attempt = 0;
    let hadGap = false;
    let retryTimer: number | null = null;

    const detach = (es: EventSource): void => {
      for (const [name, fn] of LISTENERS) es.removeEventListener(name, fn as EventListener);
      es.onopen = null;
      es.onerror = null;
      es.close();
    };
    const connect = (): void => {
      const es = new EventSource(SSE_URL, { withCredentials: true });
      esRef.current = es;
      for (const [name, fn] of LISTENERS) es.addEventListener(name, fn as EventListener);
      es.onopen = (): void => {
        attempt = 0;
        if (hadGap) { hadGap = false; resync(); }
      };
      es.onerror = (): void => {
        hadGap = true;
        // CONNECTING = the browser is retrying by itself; CLOSED = it gave up.
        const closed = es.readyState === EventSource.CLOSED;
        if (closed) scheduleReconnect();
        if (import.meta.env.DEV) {
          // eslint-disable-next-line no-console
          console.warn('[SSE] connection lost:', closed ? 'reconnecting with backoff' : 'browser retrying');
        }
      };
    };
    const reconnectNow = (): void => {
      if (disposed) return;
      if (retryTimer !== null) { window.clearTimeout(retryTimer); retryTimer = null; }
      if (esRef.current) detach(esRef.current);
      connect();
    };
    const scheduleReconnect = (): void => {
      if (disposed || retryTimer !== null) return;
      retryTimer = window.setTimeout(() => { retryTimer = null; reconnectNow(); }, backoffMs(attempt++));
    };
    /* Tab shown again / network back: skip the remaining backoff. */
    const onWake = (): void => {
      if (document.visibilityState !== 'visible') return;
      if (esRef.current?.readyState === EventSource.CLOSED) { attempt = 0; reconnectNow(); }
    };

    connect();
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('online', onWake);

    // On page hide / tab close, flush any pending invalidations so cached
    // state stays consistent if the user returns later.
    const onPageHide = (): void => debounced.flush();
    window.addEventListener('pagehide', onPageHide);

    return () => {
      disposed = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      debounced.flush();
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('online', onWake);
      if (esRef.current) detach(esRef.current);
      esRef.current = null;
    };
  }, [isAuthenticated, queryClient]);

  return <>{children}</>;
}
