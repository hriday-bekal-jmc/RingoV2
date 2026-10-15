/**
 * KOT 連携の純粋な日付ロジック.
 *
 * Its own module, with NO import of config/env or services/cache, for the same reason
 * claimDates.ts is separate: those pull in a Redis client that connects on import, so a
 * plain `tsx` test of this logic would hang before running a single assertion rather
 * than failing. Pure logic in its own file stays testable.
 */
import type { Interval } from './claimDates';

// ── Blackout ──────────────────────────────────────────────────────────────────

/**
 * Is KOT refusing reads right now?
 *
 * 08:30-10:00 and 17:30-18:30 **JST**, regardless of where the server runs — the
 * windows are a property of KOT, not of our timezone, and this server may well be on
 * UTC. Computed from the instant rather than from local wall-clock for that reason.
 */
export function isKotBlackout(now: Date = new Date()): boolean {
  /* +09:00 has no DST, so a fixed offset is exact — no Intl, no tz database. */
  const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const mins = jst.getUTCHours() * 60 + jst.getUTCMinutes();
  const within = (fromH: number, fromM: number, toH: number, toM: number) =>
    mins >= fromH * 60 + fromM && mins < toH * 60 + toM;
  return within(8, 30, 10, 0) || within(17, 30, 18, 30);
}

// ── Pure date helpers ─────────────────────────────────────────────────────────

const ymd = (d: Date): string => d.toISOString().slice(0, 10);
const parse = (s: string): Date => new Date(`${s}T00:00:00Z`);
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The YYYY-MM keys the 申請 endpoint needs.
 *
 * `GET /requests/schedules/{date}` takes a year-month, not a range, so a trip running
 * 2026-05-28 → 2026-06-02 has to be fetched twice. Deduped and sorted, because two
 * intervals in the same month must not cost two calls against a 500-per-5-minutes quota.
 */
export function monthsFor(intervals: readonly Interval[]): string[] {
  const out = new Set<string>();
  for (const iv of intervals) {
    const end = parse(iv.to);
    for (let d = parse(iv.from); d <= end; d = new Date(d.getTime() + DAY_MS)) {
      out.add(ymd(d).slice(0, 7));
      /* Jump to the 1st of the next month — a 62-day range should cost 3 iterations,
         not 62. */
      d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
    }
  }
  return [...out].sort();
}

/** The maximum span a timerecord GET accepts. */
export const MAX_RANGE_DAYS = 62;

/**
 * Merge the claimed intervals into as few fetchable ranges as possible, none longer
 * than KOT's 62-day cap.
 *
 * Merging matters: a 出張 and three 交通費 entries in the same week are four intervals
 * and one request. Splitting matters because a range over the cap is rejected outright.
 */
export function chunkRanges(intervals: readonly Interval[]): Interval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a.from.localeCompare(b.from));

  const merged: Interval[] = [];
  for (const iv of sorted) {
    const last = merged[merged.length - 1];
    /* Touching or overlapping ranges join; a gap starts a new one. */
    if (last && parse(iv.from).getTime() <= parse(last.to).getTime() + DAY_MS) {
      if (iv.to > last.to) last.to = iv.to;
    } else {
      merged.push({ ...iv });
    }
  }

  const out: Interval[] = [];
  for (const m of merged) {
    let from = parse(m.from);
    const end = parse(m.to);
    while (from <= end) {
      const stop = new Date(Math.min(from.getTime() + (MAX_RANGE_DAYS - 1) * DAY_MS, end.getTime()));
      out.push({ from: ymd(from), to: ymd(stop) });
      from = new Date(stop.getTime() + DAY_MS);
    }
  }
  return out;
}

/** Every individual day the application claims — the rows the UI draws. */
export function daysIn(intervals: readonly Interval[]): string[] {
  const out = new Set<string>();
  for (const iv of intervals) {
    const end = parse(iv.to);
    for (let d = parse(iv.from); d <= end; d = new Date(d.getTime() + DAY_MS)) out.add(ymd(d));
  }
  return [...out].sort();
}
