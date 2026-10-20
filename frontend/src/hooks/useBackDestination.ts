/**
 * What a 戻る button will actually do — and what to call it.
 *
 * A bare 「戻る」 asks the reader to remember how they got here. Office staff open an
 * application from 承認待ち, read it, get interrupted, come back, and press 戻る with no
 * idea where it leads. Naming the destination removes the guess: 「承認待ちに戻る」.
 *
 * WHY A TRACKER AND NOT THE HISTORY STACK: the browser deliberately does not let a page
 * read the previous entry's URL (it would leak browsing history), so `navigate(-1)` can
 * be performed but never described. The only way to name the destination is to remember
 * where the user came from ourselves, which `useTrackLocation` does once at the app root.
 *
 * Module-level state, not a context: it must survive component unmounts during routing,
 * and it is deliberately per-document — a tab opened with target="_blank" starts empty,
 * which is correct, because such a tab genuinely has nowhere to go back to.
 */

import { useLocation } from 'react-router-dom';
import { NAV_ROUTE_LABELS } from '../config/navPages';

let prevPath: string | null = null;
let curPath:  string | null = null;

/**
 * Call ONCE, at the app root. Records the previous route as the user navigates.
 *
 * Updates during RENDER, not in an effect, and that is load-bearing. Effects run after
 * children have rendered, so a page reading `prevPath` during its own render saw the
 * value from BEFORE the navigation that brought it there. It appeared to work on a cold
 * open only because the data fetch forced a second render; revisit the same application
 * with the query cached, no second render happens, and the label was left reading the
 * stale path — which is the application's own URL, unnameable, so the button fell back
 * to a bare 「戻る」. React renders a parent before its children, so doing it here means
 * the value is already correct by the time any page reads it.
 *
 * ponytail: module state written in render. Safe because the write is idempotent per
 * pathname — the equality guard makes StrictMode's second render a no-op — and the
 * value is only ever a button label. If it ever needs to be more than that, the correct
 * shape is useSyncExternalStore with a subscribe/notify store.
 */
export function useTrackLocation(): void {
  recordPath(useLocation().pathname);
}

/**
 * The state machine behind it, exported so the navigate → back → navigate sequence can
 * be asserted without a router (see useBackDestination.test.ts).
 *
 * Ignores a repeat of the same path — a `replace: true` or a query-string change is not
 * a journey, and treating it as one would make 戻る point at the page you are on.
 */
export function recordPath(pathname: string): void {
  if (pathname === curPath) return;
  prevPath = curPath;
  curPath  = pathname;
}

/** Where 戻る would currently go. Exported for the test and for debugging. */
export const peekPrevPath = (): string | null => prevPath;

/* The sidebar abbreviates this one to fit its column; a sentence needs the full word. */
const FULL_LABELS: Record<string, { ja: string; en: string }> = {
  '/dashboard': { ja: 'ダッシュボード', en: 'Dashboard' },
};

function labelFor(path: string | null, en: boolean): string | null {
  if (!path) return null;
  const lookup = (p: string) => FULL_LABELS[p] ?? NAV_ROUTE_LABELS[p];
  // Exact match first, then the owning section — /admin/users belongs to 管理画面.
  const hit = lookup(path)
    ?? Object.keys(NAV_ROUTE_LABELS)
        .filter((r) => path.startsWith(r + '/'))
        .sort((a, b) => b.length - a.length)
        .map(lookup)[0];
  return hit ? (en ? hit.en : hit.ja) : null;
}

export interface BackDestination {
  /** Full button text, e.g. 「承認待ちに戻る」 / "Back to Approvals". */
  label: string;
  /** false = this document has no history (a new tab), so 戻る leaves for the fallback. */
  hasHistory: boolean;
}

/** Pure half, so it can be asserted without a router. See useBackDestination below. */
export function backLabel(prev: string | null, hasHistory: boolean, en: boolean): string {
  const name = hasHistory ? labelFor(prev, en) : (en ? 'Dashboard' : 'ダッシュボード');
  /* An unnamed previous page — another application's detail, a form, 設定. Still better
     than a bare 戻る: it promises a return, just not a named one. */
  if (!name) return en ? 'Back' : '戻る';
  return en ? `Back to ${name}` : `${name}に戻る`;
}

/**
 * `locationKey` is React Router's `location.key`; it is the string 'default' on the very
 * first entry of a document — a pasted URL, a mail link, a hard refresh, or a tab opened
 * from the 新しいタブで開く link. There is no history to return to in that case, so the
 * caller's fallback (the dashboard) is the honest thing to name.
 */
export function useBackDestination(locationKey: string, en: boolean): BackDestination {
  const hasHistory = locationKey !== 'default';
  return { label: backLabel(prevPath, hasHistory, en), hasHistory };
}
