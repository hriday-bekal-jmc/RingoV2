// 国民の祝日の自動同期 — holidays-jp (https://holidays-jp.github.io/) → company_holidays.
//
// WHY: the 祝日 for a year used to be typed in by hand (migration 116 seeded 2026–2027),
// so every January someone had to remember, and a missed 祝日 silently changes
// 所定労働日数 — which changes 支給額. The failure is quiet and arrives in payroll.
//
// ── THE SEAM THAT MAKES THIS SAFE ────────────────────────────────────────────
// company_holidays.kind is 'PUBLIC' (国民の祝日, identical for every company) or
// 'COMPANY' (年末年始, 夏季休暇 — whatever THIS company closes for). Migration 116 wrote
// that distinction in precisely so a year's 祝日 could be re-seeded without touching what
// an admin entered. This job therefore reads, writes and deletes **PUBLIC rows only**.
// A date the admin marked COMPANY is never inserted over, never relabelled, never removed.
//
// ── TRUSTING A THIRD-PARTY FEED ──────────────────────────────────────────────
// The endpoint is public, unauthenticated and outside our control, so its response is
// data, never instruction, and every run is bounded before it may write:
//   - the URL is a constant plus an integer WE computed; no request input reaches it
//   - HTTPS, an AbortController timeout, and a byte cap while reading the body
//   - every key must be an ISO date INSIDE the year asked for; every label 1–80 chars
//     (the column is VARCHAR(80)) — anything else and the year is rejected whole
//   - a plausibility range: Japan has 16–24 祝日. Outside that the feed is wrong, so the
//     year is skipped WITHOUT writing. This is what stops an emptied or corrupted feed
//     from deleting a calendar that payroll depends on.
// A failed or rejected year changes nothing: each year commits in its own transaction.
//
// NOTE ON FUTURE YEARS: 春分の日 and 秋分の日 are astronomical, and officially fixed only
// about a year ahead (官報, each February). Dates beyond that are computed predictions and
// CAN move, which is why this re-runs monthly and reconciles deletions rather than only
// inserting — a corrected date must not leave a phantom 祝日 behind.

import cron from 'node-cron';
import { withTransaction } from '../config/db';
import { redis } from '../config/redis';
import { env } from '../config/env';
import { validateFeed, MAX_BYTES } from './holidayFeed';
import { invalidateAdminReferenceCache } from './adminReferenceCache';
import type pg from 'pg';

const API_BASE = 'https://holidays-jp.github.io/api/v1';
const FETCH_TIMEOUT_MS = 10_000;

/** Last-run summary for the admin panel. Redis, not a table — it is a status line. */
const STATUS_KEY = 'holiday_sync:last';
const STATUS_TTL_SEC = 400 * 24 * 3600;

export interface HolidaySyncStatus {
  ran_at:   string;
  ok:       boolean;
  years:    number[];
  added:    number;
  updated:  number;
  removed:  number;
  skipped:  string[];   // 'YYYY: reason' for any year that was refused
}

/**
 * One year, fetched and validated. Throws with a human reason; the caller records it as a
 * skipped year rather than failing the whole run — one bad year must not block the others.
 */
async function fetchYear(year: number): Promise<Map<string, string>> {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new Error(`year out of range: ${year}`);   // cannot happen; the URL is built below
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/${year}/date.json`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
      redirect: 'error',   // a redirect off the pinned origin is not something to follow
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  /* Read with a cap rather than res.json(): an unbounded body from an endpoint we do not
     control should never be buffered whole just to find out it was too big. */
  const text = await readCapped(res, MAX_BYTES);
  return validateFeed(year, JSON.parse(text));
}


/** Body as text, aborting if it exceeds `max` bytes. */
async function readCapped(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > max) throw new Error(`body too large (${declared}B)`);
  const buf = await res.arrayBuffer();
  if (buf.byteLength > max) throw new Error(`body too large (${buf.byteLength}B)`);
  return new TextDecoder('utf-8').decode(buf);
}

/**
 * Reconcile one year inside a single transaction. PUBLIC rows only, throughout.
 * Returns what changed so a no-op run can stay silent.
 */
async function syncYear(year: number, feed: Map<string, string>) {
  return withTransaction(async (client: pg.PoolClient) => {
    const existing = await client.query(
      `SELECT to_char(holiday_date, 'YYYY-MM-DD') AS d, label
         FROM company_holidays
        WHERE kind = 'PUBLIC'
          AND holiday_date >= make_date($1, 1, 1)
          AND holiday_date <= make_date($1, 12, 31)
        FOR UPDATE`,
      [year],
    );
    const have = new Map<string, string>(existing.rows.map((r) => [r.d, r.label]));

    let added = 0, updated = 0;
    for (const [date, label] of feed) {
      const current = have.get(date);
      if (current === label) continue;
      /* The WHERE on the conflict path is the guard that keeps a 会社休日 a 会社休日: if the
         admin has claimed this date as COMPANY, the update matches nothing and the row is
         left exactly as they set it. */
      const r = await client.query(
        `INSERT INTO company_holidays (holiday_date, label, kind)
         VALUES ($1::date, $2, 'PUBLIC')
         ON CONFLICT (holiday_date) DO UPDATE
            SET label = EXCLUDED.label
          WHERE company_holidays.kind = 'PUBLIC'
         RETURNING (xmax = 0) AS inserted`,
        [date, label],
      );
      if (r.rows.length === 0) continue;         // the date belongs to a COMPANY row
      if (r.rows[0].inserted) added++; else updated++;
    }

    /* Dates we hold as PUBLIC that the feed no longer lists — a corrected 春分の日, say.
       Safe only because we got here: an empty or malformed feed was rejected before any
       of this, so `feed` is a real calendar, not an accident. */
    const stale = [...have.keys()].filter((d) => !feed.has(d));
    let removed = 0;
    if (stale.length > 0) {
      const r = await client.query(
        `DELETE FROM company_holidays
          WHERE kind = 'PUBLIC' AND holiday_date = ANY($1::date[])`,
        [stale],
      );
      removed = r.rowCount ?? 0;
    }
    return { added, updated, removed };
  });
}

/** Sync the current year and the next HOLIDAY_SYNC_YEARS_AHEAD. */
export async function runHolidaySync(): Promise<HolidaySyncStatus> {
  /* JST, not server-local: a run just after midnight UTC on 31 Dec would otherwise sync
     the wrong "current" year for a Japanese company. */
  const jstNow = new Date(Date.now() + 9 * 3600e3);
  const base = jstNow.getUTCFullYear();
  const years = Array.from({ length: env.HOLIDAY_SYNC_YEARS_AHEAD + 1 }, (_, i) => base + i);

  let added = 0, updated = 0, removed = 0;
  const skipped: string[] = [];

  for (const year of years) {
    try {
      const feed = await fetchYear(year);
      const r = await syncYear(year, feed);
      added += r.added; updated += r.updated; removed += r.removed;
    } catch (err) {
      /* One year failing is normal — a year far enough ahead may not be published yet.
         Record it and carry on; the others still apply. */
      skipped.push(`${year}: ${(err as Error).message}`);
    }
  }

  if (added + updated + removed > 0) {
    /* A direct write fires no SSE by itself (CLAUDE.md: a migration or job runs no code,
       so no event can fire). The calendar is ETag-cached per the commute reference, so
       without this the admin panel would serve a 304 over the old holidays. */
    void invalidateAdminReferenceCache('commute');
  }

  const status: HolidaySyncStatus = {
    ran_at: new Date().toISOString(),
    ok: skipped.length < years.length,   // every year failing = the feed, not the calendar
    years, added, updated, removed, skipped,
  };
  await redis.set(STATUS_KEY, JSON.stringify(status), 'EX', STATUS_TTL_SEC)
    .catch(() => { /* status is a convenience; never fail a sync over it */ });
  return status;
}

export async function getHolidaySyncStatus(): Promise<HolidaySyncStatus | null> {
  try {
    const raw = await redis.get(STATUS_KEY);
    return raw ? JSON.parse(raw) as HolidaySyncStatus : null;
  } catch {
    return null;
  }
}

export function scheduleHolidaySync(): void {
  if (env.HOLIDAY_SYNC_ENABLED !== 'true') {
    console.log('[holidays] HOLIDAY_SYNC_ENABLED is not "true" — 祝日 auto-sync disabled');
    return;
  }
  const schedule = env.HOLIDAY_SYNC_CRON;
  if (!cron.validate(schedule)) {
    console.error(`[holidays] invalid HOLIDAY_SYNC_CRON "${schedule}" — sync not started`);
    return;
  }
  console.log(`[holidays] 祝日 sync scheduled at cron "${schedule}" `
            + `(current year + ${env.HOLIDAY_SYNC_YEARS_AHEAD})`);
  cron.schedule(schedule, async () => {
    const start = Date.now();
    try {
      const s = await runHolidaySync();
      const changed = s.added + s.updated + s.removed;
      if (changed > 0) {
        console.log(`[holidays] sync: +${s.added} ~${s.updated} -${s.removed} `
                  + `for ${s.years.join(', ')} in ${Date.now() - start}ms`);
      }
      if (s.skipped.length > 0) console.warn(`[holidays] skipped — ${s.skipped.join('; ')}`);
    } catch (err) {
      console.error('[holidays] sync failed:', err);
    }
  }, { timezone: 'Asia/Tokyo' });
}
