// Validation for the holidays-jp feed — the part that decides whether a third-party
// response is allowed anywhere near company_holidays.
//
// Split out from holidaySync.ts so it can be asserted on its own: that module imports the
// DB pool and Redis at load time, so importing it from a test would open connections and
// hang (the same reason services/kotDates.ts exists apart from kotService.ts).
//
// The feed is public, unauthenticated and outside our control. It is DATA, never
// instruction, and the rules here are what make a wrong answer harmless: a rejected year
// writes nothing at all, leaving the calendar exactly as it was.

import { z } from 'zod';

/* A year of 祝日 is ~700 bytes. 64 KiB is three orders of magnitude of headroom and still
   refuses a feed that has become something other than what we asked for. */
export const MAX_BYTES = 64 * 1024;

/* The job of these bounds is to refuse a feed that has become something other than a
   Japanese holiday calendar — above all an emptied or truncated one, because a validated
   year is allowed to DELETE dates it no longer lists.
 *
 * Measured against the live feed: 2025=19, 2026=18, 2027=17, 2028=16, 2029=19, 2030=19.
 * 16 is the statutory floor (the fixed 国民の祝日 with no 振替休日 landing), so a bound of
 * 16 would sit flush against real data — and one legislative change, or one year the feed
 * publishes slightly differently, would silently stop that year syncing. 12 keeps a wipe
 * impossible while leaving room for the calendar to legitimately change. */
export const MIN_HOLIDAYS = 12;
export const MAX_HOLIDAYS = 40;

/** `{ "2028-01-01": "元日", … }` — and nothing else. */
const FeedSchema = z.record(z.string(), z.string());

/**
 * Everything the feed must prove before a single row may be written.
 * Throws with a reason; the caller records a skipped year and changes nothing.
 */
export function validateFeed(year: number, raw: unknown): Map<string, string> {
  const parsed = FeedSchema.safeParse(raw);
  if (!parsed.success) throw new Error('unexpected JSON shape');

  const out = new Map<string, string>();
  for (const [date, label] of Object.entries(parsed.data)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`bad date key: ${date.slice(0, 20)}`);
    /* A year's file must contain only that year. A feed that mixed years in would let one
       year's sync treat another year's holidays as stale and delete them. */
    if (!date.startsWith(`${year}-`)) throw new Error(`date outside ${year}: ${date}`);
    /* Round-trip, NOT Date.parse. Date.parse('2028-02-31') does not fail — it rolls over
       to 2028-03-02 and reports success, so day overflow would sail through and only blow
       up later as a Postgres "date/time field value out of range", aborting that year's
       transaction. A feed with one impossible date would then stop that year syncing for
       good. Re-serialising and comparing is the only check that catches it. */
    if (new Date(date).toISOString().slice(0, 10) !== date) {
      throw new Error(`impossible date: ${date}`);
    }
    const name = label.trim();
    // The column is VARCHAR(80); a longer label would be a write that throws mid-year.
    if (name.length === 0 || name.length > 80) throw new Error(`bad label for ${date}`);
    out.set(date, name);
  }
  if (out.size < MIN_HOLIDAYS || out.size > MAX_HOLIDAYS) {
    throw new Error(`implausible count ${out.size} (expected ${MIN_HOLIDAYS}–${MAX_HOLIDAYS})`);
  }
  return out;
}
