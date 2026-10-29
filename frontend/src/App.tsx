import { ReactNode, Suspense, useEffect } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import { usePermissions } from './hooks/usePermissions';
import type { RolePermissions } from './config/permissions';
import ErrorBoundary from './components/common/ErrorBoundary';
import RingoLoader from './components/common/RingoLoader';
import Layout from './components/common/Layout';
import { LazyPages, preloadAllRoutes } from './routes/lazyPages';
import { useTrackLocation } from './hooks/useBackDestination';

// ─── Eager imports (small, used on initial load) ─────────────────────────────
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import History from './pages/History';
import NewApplication from './pages/NewApplication';
import FormSelector from './pages/FormSelector';
import ApplicationDetail from './pages/ApplicationDetail';
import Approvals from './pages/Approvals';
import Profile from './pages/Profile';

// ─── Lazy pages (heavy, code-split) ──────────────────────────────────────────
// Importers live in routes/lazyPages.ts so Sidebar can preload chunks on hover
// and we can idle-preload them all after first paint (see effect below).
const { Admin, Accounting, ApprovalHistory, Settlement, DevI18n, DevDiagnostics } = LazyPages;

// Per-route Suspense wrapper. Renders Layout shell so Sidebar stays mounted
// while the lazy chunk downloads — no sidebar blink on first nav to a lazy page.
// Fallback is DELAYED: a chunk that resolves fast (preloaded / cached) unmounts
// the fallback before it paints, so there's no loader flash on quick loads.
function LazyRoute({ children, title = '' }: { children: ReactNode; title?: string }) {
  return (
    <Suspense fallback={<Layout title={title}><RingoLoader.DelayedBlock /></Layout>}>
      {children}
    </Suspense>
  );
}

// ─── ログイン認証ガード ───
function RequireAuth({ children }: { children: ReactNode }) {
  const { isAuthenticated, loading } = useAuth();
  const location = useLocation();
  if (loading) return <RingoLoader.Page />;
  /* ?next= so a logged-out visit (QR on a printed PDF, a shared link) lands back on the
     page after login. Login sanitises it (utils/safeNext). */
  if (!isAuthenticated) {
    return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  }
  return <>{children}</>;
}

// ─── 権限チェックガード ───
function RequirePermission({
  check,
  children,
}: {
  check: (perms: RolePermissions) => boolean;
  children: ReactNode;
}) {
  const { role, isAdmin } = useAuth();
  const perms = usePermissions(role, isAdmin);
  if (!check(perms)) return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
}

// ─── メインルーティング ───
export default function App() {
  /* Records where the user came from, so a 戻る button can NAME its destination.
     The browser never exposes the previous history entry, so this is the only way. */
  useTrackLocation();

  // Warm all lazy chunks during browser idle time after first paint. By the
  // time the user navigates to Admin / Accounting / etc., the JS is already
  // parsed — no chunk-download loader, navigation feels instant.
  useEffect(() => {
    const ric = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 800));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;
    const id = ric(() => preloadAllRoutes());
    return () => cancel(id as number);
  }, []);

  return (
    <ErrorBoundary>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/" element={<Navigate to="/dashboard" replace />} />

        {/* ダッシュボード */}
        <Route path="/dashboard" element={<RequireAuth><Dashboard /></RequireAuth>} />

        {/* 申請履歴 */}
        <Route path="/history" element={<RequireAuth><History /></RequireAuth>} />

        {/* フォーム選択 */}
        <Route path="/applications/new" element={
          <RequireAuth>
            <RequirePermission check={(p) => p.canSubmit}>
              <FormSelector />
            </RequirePermission>
          </RequireAuth>
        } />

        {/* 新規申請 */}
        <Route path="/applications/new/:templateCode" element={
          <RequireAuth>
            <RequirePermission check={(p) => p.canSubmit}>
              <NewApplication />
            </RequirePermission>
          </RequireAuth>
        } />

        {/* 申請詳細 */}
        <Route path="/applications/:id" element={<RequireAuth><ApplicationDetail /></RequireAuth>} />

        {/* 精算入力 (lazy) — per-route Suspense keeps Sidebar mounted */}
        <Route path="/applications/:id/settlement" element={
          <RequireAuth>
            <RequirePermission check={(p) => p.canSubmit}>
              <LazyRoute><Settlement /></LazyRoute>
            </RequirePermission>
          </RequireAuth>
        } />

        {/* 承認待ち */}
        {/* Relationship-based: no capability gate. The API only ever returns steps
            assigned to the caller, so an approver who was put in a route slot can
            always act even if their ROLE lacks can_approve — the old gate blocked
            them with an empty page and no explanation. */}
        <Route path="/approvals" element={
          <RequireAuth>
            <RequirePermission check={() => true}>
              <Approvals />
            </RequirePermission>
          </RequireAuth>
        } />

        {/* プロフィール */}
        <Route path="/profile" element={<RequireAuth><Profile /></RequireAuth>} />

        {/* 精算管理 (lazy — 経理・総務・管理者) */}
        <Route path="/accounting" element={
          <RequireAuth>
            <RequirePermission check={(p) => p.canSettle}>
              <LazyRoute><Accounting /></LazyRoute>
            </RequirePermission>
          </RequireAuth>
        } />

        {/* 承認履歴 (lazy) */}
        {/* Same reasoning as /approvals: this lists only what the caller acted on. */}
        <Route path="/approval-history" element={
          <RequireAuth>
            <RequirePermission check={() => true}>
              <LazyRoute><ApprovalHistory /></LazyRoute>
            </RequirePermission>
          </RequireAuth>
        } />

        {/* 管理画面 (lazy) */}
        <Route path="/admin" element={
          <RequireAuth>
            <RequirePermission check={(p) => p.canAdmin}>
              <LazyRoute><Admin /></LazyRoute>
            </RequirePermission>
          </RequireAuth>
        } />

        {/* DEV-ONLY: i18n editor (email-gated inside page). Remove on prod cleanup. */}
        <Route path="/dev/i18n" element={
          <RequireAuth>
            <LazyRoute><DevI18n /></LazyRoute>
          </RequireAuth>
        } />

        {/* DEV-ONLY: SSE-coverage + perf diagnostics (email-gated inside page).
            Collects passively; open it after using the app and copy the report. */}
        <Route path="/dev/diagnostics" element={
          <RequireAuth>
            <LazyRoute><DevDiagnostics /></LazyRoute>
          </RequireAuth>
        } />

        {/* 404 Not Found */}
        <Route path="*" element={<div className="p-8 text-warmgray-800">404 — Not Found</div>} />
      </Routes>
    </ErrorBoundary>
  );
}
