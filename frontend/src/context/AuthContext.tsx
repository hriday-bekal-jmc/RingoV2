import React, { createContext, useContext, useState, useEffect, useRef, useCallback, ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import apiClient from '../services/apiClient';

export interface User {
  id: string;
  full_name: string;
  email: string;
  role: string;
  is_admin: boolean;
  department_id?: string;
  department_name?: string;
  avatar_url?: string | null;
  daily_allowance_rate?: number | null;
  /** 定期区間 — pre-fills 外出届 legs (profile). */
  commuter_pass?: { from: string; to: string } | null;
  /** Pages this user may open (users.nav_pages). Drives the sidebar. */
  nav_pages?: string[] | null;
  // Notification preferences
  notify_email:      boolean;
  notify_gchat:      boolean;
  gchat_webhook_url: string | null;
  /** Per-user capability grants beyond role (e.g. ["can_settle"]) */
  cap_overrides?:    string[];
  /** Capabilities explicitly revoked for this user - beats the role grant. */
  cap_denies?:       string[];
}

interface AuthContextType {
  user: User | null;
  loading: boolean;
  setUser: React.Dispatch<React.SetStateAction<User | null>>;
  logout: () => Promise<void>;
  isAuthenticated: boolean;
  role?: string;
  isAdmin: boolean;
  departmentId?: string;
}

const AuthContext = createContext<AuthContextType | null>(null);

// Safety-net poll. Most updates come via SSE 'user-state-changed' push (instant)
// or visibilitychange refetch (when user comes back to tab). This 30-min poll
// is only there to catch edge cases where SSE silently dropped events.
//
// Why 30 min not 60s: real-time data (apps, approvals, settlements) is already
// covered by other SSE events. /me only catches admin-side role/dept/active
// changes which happen a few times a month. 30 min worst-case latency is fine.
const ME_POLL_MS = 30 * 60_000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  // Fingerprint = role + department_id. Change → all React Query caches stale.
  const fingerprintRef = useRef<string>('');

  /* What, if it changes, means the cached data for this user may be wrong. Now
     includes the capability rows and the page list: since ロールの廃止 those ARE the
     permissions, and a grant that lands without flushing leaves the previous
     answers (dashboard counts, approval lists) painted on screen. */
  const fingerprint = (u: User | null): string => [
    /* The id comes FIRST and is the whole reason this guard can see an account
       switch at all: without it two users sharing a role and a department
       produced an identical fingerprint, so A→B in the same tab was invisible
       and A's cached answers stayed on screen. */
    u?.id ?? '',
    u?.role ?? '', u?.is_admin ? '1' : '0', u?.department_id ?? '',
    (u?.cap_overrides ?? []).join(','), (u?.cap_denies ?? []).join(','),
    (u?.nav_pages ?? []).join(','),
  ].join('|');

  const fetchMe = useCallback(async (isFirstLoad = false) => {
    try {
      // Cold start: index.html kicks off /auth/me in parallel with the JS
      // bundle (window.__ME__). Consume it once instead of re-fetching —
      // saves a full round-trip. null = network error → normal fetch path.
      type PreMe = { ok: boolean; body: { user?: User | null } | null } | null;
      const pre = isFirstLoad
        ? (window as unknown as { __ME__?: Promise<PreMe> }).__ME__
        : undefined;
      if (pre) {
        (window as unknown as { __ME__?: Promise<PreMe> }).__ME__ = undefined;
        const early = await pre;
        if (early !== null) {
          const fresh: User | null = early.ok ? (early.body?.user ?? null) : null;
          fingerprintRef.current = fingerprint(fresh);
          setUser(fresh);
          return;
        }
        // Network error on the early fetch — fall through to apiClient below.
      }

      const res = await apiClient.get('/auth/me');
      const fresh: User | null = res.data.user ?? null;
      const fp = fingerprint(fresh);

      if (!isFirstLoad && fingerprintRef.current && fingerprintRef.current !== fp) {
        // Something that scopes this user's data changed while they were logged in
        // (department, admin flag, capability rows, page access).
        // Flush all React Query caches so the filtered data refetches.
        queryClient.invalidateQueries();
      }

      fingerprintRef.current = fp;
      setUser(fresh);
    } catch {
      setUser(null);
    }
  }, [queryClient]);

  useEffect(() => {
    // Initial load
    fetchMe(true).finally(() => setLoading(false));

    // ── Primary: SSE push ─────────────────────────────────────────────────
    // SSEProvider receives the 'user-state-changed' event from backend and
    // re-dispatches it as a window CustomEvent. We listen here and refetch
    // /me immediately. Means admin changes propagate in ~1s.
    const onSseUserChanged = (): void => { fetchMe(false); };
    window.addEventListener('ringo:user-state-changed', onSseUserChanged);

    // ── Secondary: visibility change ──────────────────────────────────────
    // User returning to tab after being away → refetch in case SSE was
    // disconnected and missed an event.
    const onVisibility = (): void => {
      if (!document.hidden) fetchMe(false);
    };
    document.addEventListener('visibilitychange', onVisibility);

    // ── Backstop: long safety poll ────────────────────────────────────────
    // Catches the rare case where SSE silently dropped events AND the user
    // never switched tabs for 30+ minutes. Only runs on visible tabs.
    const id = setInterval(() => {
      if (!document.hidden) fetchMe(false);
    }, ME_POLL_MS);

    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('ringo:user-state-changed', onSseUserChanged);
    };
  }, [fetchMe]);

  const logout = async () => {
    await apiClient.post('/auth/logout').catch(() => {});
    /* Deliberately does NOT clear the cache any more. The persisted blob is keyed
       by user id (main.tsx), so no other account can read it, and keeping it is
       what makes this user's next sign-in paint instantly instead of hitting a
       loader. The full page load below discards the in-memory cache and the SSE
       connection; without a clear() there is no cache change for the persister to
       write back, so the blob is left exactly as it was. */
    window.location.href = '/login';
  };

  return (
    <AuthContext.Provider value={{
      user,
      loading,
      setUser,
      logout,
      isAuthenticated: !!user,
      role: user?.role,
      isAdmin: !!user?.is_admin,
      departmentId: user?.department_id,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextType {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
