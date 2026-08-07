/**
 * Dev diagnostics collector — finds SSE coverage gaps and slow requests while you
 * simply use the app. Email-gated page at /dev/diagnostics.
 *
 * WHY: three bugs in a row had the same shape — a React Query key that NO SSE handler
 * invalidates (accountingApps vs accountingSettlements, the admin slot catalog, then
 * appDetail). A missing entry is completely silent: the data just looks stale until you
 * refresh. This makes the gap visible instead of waiting for someone to notice.
 *
 * It records three things as you navigate:
 *   1. every SSE event received, with the keys it invalidated
 *   2. every /api response's Server-Timing (total / db / redis / app)
 *   3. on demand: live cache keys that no SSE handler covers  ← the coverage gap
 *
 * Data is bucketed BY DAY in localStorage so a long test run is never lost and never
 * grows without bound: each day is capped, only RETENTION_DAYS are kept, and every day
 * can be downloaded as a .txt then deleted from the page.
 *
 * ─── TO REMOVE ENTIRELY (after testing) ──────────────────────────────────────
 *   1. delete src/dev/  and  src/pages/DevDiagnostics.tsx
 *   2. src/providers/SSEProvider.tsx — drop the devDiagnostics import, the
 *      ALL_INVALIDATED_KEYS block, and change `enqueue(...)` calls back to
 *      `debounced.enqueue(keysFor...)`
 *   3. src/routes/lazyPages.ts + src/App.tsx — drop the /dev/diagnostics entries
 *   4. optionally clear leftover storage: keys prefixed `ringo_diag_`
 *   (backend Server-Timing lives separately in middlewares/requestTiming.ts)
 */
import type { QueryClient } from '@tanstack/react-query';

// Per-DAY caps. Sized so RETENTION_DAYS of data stays well under a few hundred KB —
// localStorage is shared with the React Query cache, so this must never crowd it out.
const MAX_EVENTS = 400;
const MAX_TIMINGS = 800;
const RETENTION_DAYS = 5;
const STORE_PREFIX = 'ringo_diag_';
const FLUSH_MS = 4000;

export interface SseLogEntry {
  at: number;
  event: string;
  keys: string[];
}
export interface TimingEntry {
  at: number;
  url: string;
  browserMs: number;
  /**
   * True when the browser served this from its own cache. PerformanceObserver reports a
   * resource entry for cache hits too, REPLAYING the original Server-Timing header — so a
   * cached avatar looked like 12 identical server round-trips and read as a chattiness bug
   * that was not there. transferSize 0 with a non-empty response is the standard cache-hit
   * signal, so counts can now separate "asked the server 14 times" from "reused 14 times".
   */
  cached?: boolean;
  total?: number;
  db?: number;
  redis?: number;
  app?: number;
}

const todayKey = (): string => new Date().toISOString().slice(0, 10);
const storeKey = (day: string): string => `${STORE_PREFIX}${day}`;

interface DayBucket { sse: SseLogEntry[]; timings: TimingEntry[] }

let day = todayKey();
let sseLog: SseLogEntry[] = [];
let timings: TimingEntry[] = [];

/** Rehydrate today's bucket so a page reload doesn't lose the session so far. */
function hydrate(): void {
  try {
    const raw = localStorage.getItem(storeKey(day));
    if (!raw) return;
    const b = JSON.parse(raw) as DayBucket;
    sseLog = b.sse ?? [];
    timings = b.timings ?? [];
  } catch { /* corrupt entry — start fresh rather than break the page */ }
}

let flushTimer: number | null = null;
/** Throttled write; on quota errors drop the oldest day and retry once. */
function scheduleFlush(): void {
  if (flushTimer !== null) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    flushNow();
  }, FLUSH_MS);
}

export function flushNow(): void {
  // Day rolled over while the tab stayed open → start a new bucket.
  const now = todayKey();
  if (now !== day) {
    try { localStorage.setItem(storeKey(day), JSON.stringify({ sse: sseLog, timings })); } catch { /* ignore */ }
    day = now; sseLog = []; timings = [];
  }
  const payload = JSON.stringify({ sse: sseLog, timings } satisfies DayBucket);
  try {
    localStorage.setItem(storeKey(day), payload);
  } catch {
    // Quota: prune oldest day, then try once more. Diagnostics must never break the app.
    const days = listDays().map((d) => d.day).sort();
    if (days.length > 0) {
      localStorage.removeItem(storeKey(days[0]));
      try { localStorage.setItem(storeKey(day), payload); } catch { /* give up silently */ }
    }
  }
  pruneOldDays();
}

function pruneOldDays(): void {
  const days = listDays().map((d) => d.day).sort();
  while (days.length > RETENTION_DAYS) {
    const oldest = days.shift();
    if (oldest) localStorage.removeItem(storeKey(oldest));
  }
}

export interface DaySummary { day: string; sse: number; timings: number; bytes: number }

/** Every stored day, newest first. */
export function listDays(): DaySummary[] {
  const out: DaySummary[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k?.startsWith(STORE_PREFIX)) continue;
    const raw = localStorage.getItem(k) ?? '';
    let sse = 0, tim = 0;
    try {
      const b = JSON.parse(raw) as DayBucket;
      sse = b.sse?.length ?? 0; tim = b.timings?.length ?? 0;
    } catch { /* count as 0 */ }
    out.push({ day: k.slice(STORE_PREFIX.length), sse, timings: tim, bytes: raw.length });
  }
  return out.sort((a, b) => b.day.localeCompare(a.day));
}

export function readDay(d: string): DayBucket {
  try {
    return JSON.parse(localStorage.getItem(storeKey(d)) ?? '') as DayBucket;
  } catch {
    return { sse: [], timings: [] };
  }
}

export function deleteDay(d: string): void {
  localStorage.removeItem(storeKey(d));
  if (d === day) { sseLog = []; timings = []; }
}

export function deleteAllDays(): void {
  for (const { day: d } of listDays()) localStorage.removeItem(storeKey(d));
  sseLog = []; timings = [];
}

/** Save on tab hide/close so nothing is lost between throttle ticks. */
let lifecycleBound = false;
function bindLifecycle(): void {
  if (lifecycleBound) return;
  lifecycleBound = true;
  window.addEventListener('pagehide', flushNow);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushNow();
  });
}

/** Called by SSEProvider for every event it handles. */
export function recordSse(event: string, keys: Array<readonly unknown[]>): void {
  sseLog.push({ at: Date.now(), event, keys: keys.map((k) => JSON.stringify(k)) });
  if (sseLog.length > MAX_EVENTS) sseLog.shift();
  scheduleFlush();
}

/**
 * Every key prefix any SSE handler can invalidate. Registered by SSEProvider so this
 * module never has to duplicate (and drift from) the invalidation map.
 */
let coveredPrefixes: string[] = [];
export function registerCoveredKeys(prefixes: string[]): void {
  coveredPrefixes = prefixes;
}

/**
 * The dummy id SSEProvider feeds its handlers to enumerate their keys. Any segment equal to it
 * is a placeholder for "whatever id the event carries", so it must match ANY value here —
 * otherwise every id-scoped key (['application', <real id>]) looks uncovered and the report
 * cries wolf on the handlers that are working perfectly. That false positive cost real
 * debugging time: ["appDetail"] and ["application"] were both reported as gaps while
 * keysForApprovalAction invalidates both.
 */
const DUMMY_ID = '00000000-0000-0000-0000-000000000000';

/** A key is covered when some handler invalidates it or one of its prefixes. */
function isCovered(key: readonly unknown[]): boolean {
  const first = String(key[0]);
  return coveredPrefixes.some((p) => {
    const parts = JSON.parse(p) as unknown[];
    if (String(parts[0]) !== first) return false;
    // TanStack matches by prefix: ['admin','applications'] covers ['admin','applications',…]
    return parts.every((seg, i) =>
      String(seg) === DUMMY_ID ? key.length > i : String(seg) === String(key[i]));
  });
}

/** transferSize 0 on a non-empty body = served from cache (304s report a small transferSize). */
function isCacheHit(e: PerformanceResourceTiming): boolean {
  return e.transferSize === 0 && (e.decodedBodySize ?? 0) > 0;
}

// ── Server-Timing capture ─────────────────────────────────────────────────────
let observing = false;
export function startTimingCapture(): void {
  if (observing || typeof PerformanceObserver === 'undefined') return;
  observing = true;
  hydrate();
  bindLifecycle();
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (!e.name.includes('/api/')) continue;
        const st = Object.fromEntries(
          ((e as PerformanceResourceTiming).serverTiming ?? []).map((s) => [s.name, s.duration]),
        );
        timings.push({
          at: Date.now(),
          url: e.name.split('/api/')[1]?.slice(0, 90) ?? e.name,
          browserMs: Math.round(e.duration),
          cached: isCacheHit(e as PerformanceResourceTiming),
          total: st.total, db: st.db, redis: st.redis, app: st.app,
        });
        if (timings.length > MAX_TIMINGS) timings.shift();
      }
      scheduleFlush();
    }).observe({ type: 'resource', buffered: true });
  } catch { /* PerformanceObserver unsupported — diagnostics degrade, app unaffected */ }
}

export const getSseLog = (): SseLogEntry[] => [...sseLog].reverse();
export const getTimings = (): TimingEntry[] => [...timings];

/** Live cache keys with no SSE handler — the actual bug detector. */
export function getUncoveredKeys(qc: QueryClient): string[] {
  const seen = new Set<string>();
  for (const q of qc.getQueryCache().getAll()) {
    if (isCovered(q.queryKey)) continue;
    // Report one line per logical resource. Group by the FIRST segment, because the
    // rest is usually an id or filter value (['accountingSettlements','PENDING',dates…])
    // and would flood the list with one row per filter combination. NAMESPACES are the
    // exception: their identity is the second segment (['admin','approval-slots']).
    const k = q.queryKey as unknown[];
    const NAMESPACES = new Set(['admin', 'dashboard']);
    const label = NAMESPACES.has(String(k[0])) && k.length > 1
      ? JSON.stringify([k[0], k[1]])
      : JSON.stringify([k[0]]);
    seen.add(label);
  }
  return [...seen].sort();
}

/**
 * Paste-ready text report. Pass a stored day to report on that day's file instead of
 * the live in-memory session.
 */
export function buildReport(qc: QueryClient, forDay?: string): string {
  const bucket = forDay ? readDay(forDay) : { sse: getSseLog(), timings: getTimings() };
  const allTimings = bucket.timings;
  const allSse = forDay ? [...bucket.sse].reverse() : bucket.sse;
  const slow = allTimings
    .slice()
    .sort((a, b) => (b.total ?? b.browserMs) - (a.total ?? a.browserMs))
    .slice(0, 15);

  const byUrl = new Map<string, { n: number; cached: number; totalSum: number; worst: number }>();
  for (const t of allTimings) {
    const cur = byUrl.get(t.url) ?? { n: 0, cached: 0, totalSum: 0, worst: 0 };
    const v = t.total ?? t.browserMs;
    byUrl.set(t.url, {
      n: cur.n + 1,
      cached: cur.cached + (t.cached ? 1 : 0),
      totalSum: cur.totalSum + v,
      worst: Math.max(cur.worst, v),
    });
  }
  const chatty = [...byUrl.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 12);

  const L: string[] = [];
  L.push('=== RINGO DEV DIAGNOSTICS ===');
  L.push(`captured: ${new Date().toISOString()}${forDay ? `   (stored day: ${forDay})` : '   (live session)'}`);
  L.push(`requests: ${allTimings.length}   sse events: ${allSse.length}`);
  L.push('');
  L.push('--- 1. CACHE KEYS WITH NO SSE HANDLER (possible stale-data bugs) ---');
  const un = getUncoveredKeys(qc);
  L.push(un.length ? un.join('\n') : '(none — every live key is covered)');
  L.push('');
  L.push('--- 2. SSE EVENTS RECEIVED (newest first) ---');
  const log = allSse.slice(0, 40);
  L.push(log.length
    ? log.map((e) => `${new Date(e.at).toLocaleTimeString()}  ${e.event}  → ${e.keys.length} keys`).join('\n')
    : '(no SSE events received yet — if you just acted and this is empty, the event never fired)');
  L.push('');
  L.push('--- 3. SLOWEST REQUESTS (server total ms; db/redis/app split) ---');
  L.push(slow.length
    ? slow.map((t) => `${String(t.total ?? t.browserMs).padStart(6)}ms  db=${t.db ?? '-'} redis=${t.redis ?? '-'} app=${t.app ?? '-'}  ${t.url}`).join('\n')
    : '(no timings captured)');
  L.push('');
  L.push('--- 4. MOST-CALLED ENDPOINTS (chattiness / duplicate fetches) ---');
  L.push(chatty.length
    ? chatty.map(([u, s]) => `${String(s.n).padStart(4)}x  avg=${Math.round(s.totalSum / s.n)}ms worst=${Math.round(s.worst)}ms  ${u}`).join('\n')
    : '(none)');
  return L.join('\n');
}
