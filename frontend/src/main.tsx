import React, { useEffect, useMemo, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister';
import App from './App';
import { AuthProvider } from './context/AuthContext';
import { LanguageProvider } from './context/LanguageContext';
import { SidebarProvider } from './context/SidebarContext';
import { SSEProvider } from './providers/SSEProvider';
import { persistKeyFor, shouldPersistKey } from './config/persistPolicy';
import './index.css';

/**
 * React Query cache strategy:
 *
 *   - Default gcTime is 2 minutes — most pages don't need long retention since
 *     SSEProvider keeps live data fresh. Heavy paginated lists (Admin Apps,
 *     History infinite queries) override gcTime explicitly to 60s at call
 *     site to free memory faster. Slow-changing reference data (templates,
 *     departments, profile) overrides up to 30 min.
 *
 *   - staleTime 90s globally — request coalescing for rapid nav. SSE
 *     invalidation flips data to stale immediately on real change, so the
 *     90s is purely a guard against ping-pong refetches.
 *
 *   - Stale-while-revalidate: persistence rehydrates from localStorage so pages
 *     paint instantly with last-known data, and `refetchOnMount: 'always'` fires
 *     a BACKGROUND revalidation on every mount regardless of staleTime — so a
 *     fresh load (incl. right after a deploy / Redis clear) shows cached data
 *     immediately, then swaps in fresh within one round-trip. Concurrent mounts
 *     of the same key are de-duped into one request, so the cost is negligible.
 *     maxAge 24h, cleared on logout. Infinite/paginated queries are excluded.
 */
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 90_000,
      gcTime:    5 * 60 * 1000,   // 5min — longer gcTime needed for persistence to be useful
      retry: (failCount, error: unknown) => {
        const status = (error as { response?: { status?: number } })?.response?.status;
        if (status && status >= 400 && status < 500) return false;
        return failCount < 1;
      },
      // NOTE: deliberately NOT 'always'. The default (refetch when STALE) already
      // gives the post-deploy / next-morning freshness we want, because a cache
      // rehydrated from localStorage is always older than staleTime — so it
      // revalidates on the first mount anyway. 'always' additionally refetched on
      // EVERY mount, which measured as ~20 duplicate /permissions and
      // /approvals/pending/count calls per session: no freshness gain, and with
      // the browser's 6-connections-per-origin limit it delayed real requests.
      refetchOnMount:       true,
      // SSEProvider drives invalidation — window focus refetch would be noise
      refetchOnWindowFocus: false,
      refetchOnReconnect:   true,
      networkMode:          'online',
    },
    mutations: {
      networkMode: 'online',
    },
  },
});

// Persist dashboard/template/reference queries to localStorage.
// Infinite queries (pagination) and auth-state are excluded — they're either
// too large or contain session-sensitive data handled separately.
// These must NEVER be restored from localStorage. They are cursor-paginated
// (infinite) lists whose freshness is the whole point — a rehydrated snapshot
// paints BEFORE any network request, so a stale/empty page appeared first and the
// real rows only showed up after revalidation ("blank for a while, then it came
// back"). Clearing site storage "fixed" it for the same reason.
//
// NOTE: these strings are matched against queryKey[0] — they MUST equal the real
// keys. The previous list used 'accountingApps' / 'historyApps' / 'adminApps',
// none of which exist (the real keys are 'accountingSettlements' /
// 'myApplications' / ['admin','applications']), so nothing was actually excluded.
// If you rename a query key, update it here too.
/* ── Per-identity persistence ─────────────────────────────────────────────────
   The persisted cache used to live under ONE key for every account that ever
   signed in on this browser. Rehydration is synchronous at module mount — before
   AuthProvider exists — so signing in as B without an explicit logout painted A's
   dashboard, counts and profile from A's snapshot. `queryClient.clear()` existed
   in exactly one place (the logout button) and six different paths reach a new
   identity, including a 401 redirect and the Google SSO return.

   The key now carries the user id, so B cannot open A's blob at all. Security
   comes from the KEY rather than from deletion — which is precisely what lets
   logout stop deleting it, so the same user signing back in keeps instant paint. */
type PreMe = { ok: boolean; body: { user?: { id?: string } | null } | null } | null;

const persisterFor = (uid: string | null) => createSyncStoragePersister({
  storage: window.localStorage,
  key: persistKeyFor(uid),
});

// Prevent scroll wheel from changing number input values.
// Browser default: focused number input + scroll = value change (silent, confusing).
// Fix: blur the input on wheel so the page scrolls normally instead.
document.addEventListener('wheel', () => {
  const el = document.activeElement as HTMLInputElement | null;
  if (el?.tagName === 'INPUT' && el.type === 'number') el.blur();
}, { passive: true });

// Safety net: html/body are overflow:hidden and must always sit at scroll 0,
// but browsers CAN still scroll them programmatically — e.g. Chromium's
// focus-scroll when a native file picker opens on a hidden input. If any
// native dialog leaves the shell scrolled, snap it back on refocus.
// Invisible when nothing is wrong (already at 0). Root fix lives on the file
// inputs themselves (anchored/hidden), this catches any future leak.
window.addEventListener('focus', () => {
  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;
});

// document.getElementById('root') の後ろの "!" は「絶対にnullではない」とTypeScriptに伝えるマークです
/**
 * Resolves WHO is signed in before any cache is rehydrated, then mounts
 * persistence under that identity's key.
 *
 * index.html kicks off /api/auth/me before the bundle is even parsed
 * (`window.__ME__`), so by the time React mounts this is normally already
 * resolved — the gate costs ~0ms in practice but is what makes the per-identity
 * key sound: without it the boot would read whichever blob happened to be last.
 */
function Root() {
  const [uid, setUid] = useState<string | null | undefined>(undefined); // undefined = resolving

  useEffect(() => {
    /* One-time cleanup of the pre-fix shared blob. Every browser that used the app
       before this change still holds it, full of whichever account signed in last —
       nothing reads it any more, but leaving someone else's 申請 data sitting on
       disk is the very thing this change is about. */
    try { localStorage.removeItem('ringo_rq_cache'); } catch { /* private mode */ }

    /* Normally index.html has already started this before the bundle parsed. If it
       has NOT (an old cached index.html), ask directly rather than falling through
       to the 'anon' key — every signed-in user would share that key and the shared
       blob this change removes would be straight back. */
    const pre = (window as unknown as { __ME__?: Promise<PreMe> }).__ME__
      ?? fetch('/api/auth/me', { credentials: 'same-origin' })
          .then((r) => r.json().then((body) => ({ ok: r.ok, body }))
                               .catch(() => ({ ok: false, body: null })))
          .catch(() => null);
    /* Do NOT clear window.__ME__ here — AuthContext.fetchMe consumes it next and
       a promise can be awaited any number of times. */
    pre.then((r) => setUid(r?.ok ? (r.body?.user?.id ?? null) : null))
       .catch(() => setUid(null));
  }, []);

  const persister = useMemo(
    () => (uid === undefined ? null : persisterFor(uid)),
    [uid],
  );

  // ponytail: render nothing, not a spinner — see the comment above, this frame
  // is normally skipped entirely and a spinner would only flash.
  if (!persister) return null;

  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{
        persister,
        maxAge: 24 * 60 * 60 * 1000, // 24h
        // Cache-SHAPE version. Bump ONLY when persisted query data structure
        // changes in a way old-shape cache would break the new code. Do NOT tie
        // this to the build/deploy hash — that would drop the whole cache every
        // deploy and kill the instant-paint. Freshness comes from SWR revalidation
        // (refetchOnMount + staleTime) + SSE invalidation, not from busting.
        buster: 'v4', // bumped: per-identity key + wider exclusions, drop old snapshots once
        // Policy + its runnable check live in config/persistPolicy.ts
        dehydrateOptions: {
          shouldDehydrateQuery: (query) =>
            query.state.status === 'success' && shouldPersistKey(query.queryKey),
        },
      }}
    >
      <BrowserRouter>
        <LanguageProvider>
          <SidebarProvider>
            <AuthProvider>
              {/* Single SSE connection — live updates everywhere */}
              <SSEProvider>
                <App />
              </SSEProvider>
            </AuthProvider>
          </SidebarProvider>
        </LanguageProvider>
      </BrowserRouter>
    </PersistQueryClientProvider>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);