/**
 * KOT（King of Time）勤怠情報 — what the attendance system knows about a person's days.
 *
 * Env:
 *   KOT_ACCESS_TOKEN — optional. Absent = the feature is OFF, not broken.
 *
 * An approver takes a 出張伺い on trust. KOT independently holds whether that person
 * clocked in, WHERE (the punch carries GPS), whether its own system has them down as
 * 出張 / 直行直帰 / 有休, and the route they typed. This fetches that on demand and
 * shows it. It never judges: a GPS point 2km from the stated destination means nothing
 * without a rule, and inventing one is how a verification feature becomes wrong in both
 * directions.
 *
 * Shaped on mapsService.ts — the closest precedent: a metered third-party REST API,
 * env-keyed, called on demand from a route. Same isXEnabled() guard, same native fetch
 * with an AbortController, same hashed cache key, same English sentinel errors that the
 * route translates.
 *
 * ── WHAT KOT'S API IMPOSES, AND WHY THE CODE LOOKS LIKE THIS ─────────────────
 *  · BLACKOUT. 08:30-10:00 and 17:30-18:30 JST, almost everything is refused — only
 *    token checks and punch WRITES are allowed. That is exactly when a Japanese office
 *    approves things, so this is a normal state to be handled, not an error. During a
 *    window we never call out: cache if we have it, a named state if we do not.
 *  · NO PARALLEL REQUESTS, ~1s apart, 500 per 5 minutes per company. Hence the serial
 *    queue below.
 *  · 62-day cap on a timerecord range; 申請 are addressed by year-month, not a range.
 *  · The token is SELF-SERVICE and free: a 全権管理者 issues it in the KOT admin
 *    console. It is bound to an IP ALLOWLIST, which is mandatory — the global IP of
 *    whatever calls KOT must be registered, so a dev machine and the EC2 box each need
 *    registering (or their own token).
 */
import crypto from 'crypto';
import { env } from '../config/env';
import { getJsonCache, setJsonCache } from './cache';
import type { Interval } from './claimDates';
import { isKotBlackout, monthsFor, chunkRanges, daysIn } from './kotDates';

/* Re-exported so callers and the route have one import for the whole integration. */
export { isKotBlackout, monthsFor, chunkRanges, daysIn, MAX_RANGE_DAYS } from './kotDates';

/* ymd lives here too: the service needs "is this date settled yet" and the pure module
   has no business knowing about cache TTLs. */
const ymd = (d: Date): string => d.toISOString().slice(0, 10);

const BASE = 'https://api.kingtime.jp/v1.0';
const TIMEOUT_MS = 8000;

/* A past day's attendance never changes; today's is still settling. Two TTLs rather
   than one so a trip finished last month is not re-fetched every time an approver
   opens the page, while today stays honest. */
const TTL_SETTLED_SEC = 24 * 60 * 60;
const TTL_TODAY_SEC   = 5 * 60;

/** Same shape as isMapsEnabled(): a pure boolean over env, no side effects. */
export function isKotEnabled(): boolean {
  return !!env.KOT_ACCESS_TOKEN;
}

// ── Serial, rate-limited transport ────────────────────────────────────────────

/* KOT forbids parallel requests and asks for ~1s between them. A module-level promise
   chain makes every call queue behind the last, so two approvers clicking at once
   cannot produce a burst.
   ponytail: single-process only, which is true today (ecosystem.config.js runs the API
   with instances: 1). Upgrade path if the API is ever scaled out: a Redis lock. */
let chain: Promise<unknown> = Promise.resolve();
const GAP_MS = 1000;

function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.then(
    () => new Promise((r) => setTimeout(r, GAP_MS)),
    () => new Promise((r) => setTimeout(r, GAP_MS)),
  );
  return run;
}

async function kotGet<T>(path: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE}${path}`, {
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${env.KOT_ACCESS_TOKEN as string}`,
        Accept: 'application/json',
      },
    });

    if (res.status === 403 || res.status === 429) {
      /* 403 with error code 105 is KOT's quota refusal, and 429 is its throttle. Both
         mean "come back later", which is a different thing to tell a user than "your
         token is wrong" — so they are a distinct sentinel. */
      const detail = await res.text().catch(() => '');
      if (res.status === 429 || detail.includes('105')) throw new Error('KOT_RATE_LIMIT');
      throw new Error(`KOT ${res.status}: ${detail.slice(0, 200)}`);
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`KOT ${res.status}: ${detail.slice(0, 200)}`);
    }
    return await res.json() as T;
  } finally {
    clearTimeout(timer);
  }
}

/* An employee code plus their dates is personal data, and the ANSWER contains GPS. The
   Redis key is a hash so a dump does not become a log of where staff physically were.
   Same reasoning as mapsService's address hashing. */
function cacheKey(kind: string, employeeCode: string, a: string, b: string): string {
  const h = crypto.createHash('sha256')
    .update(`${employeeCode}\u0000${a}\u0000${b}`)
    .digest('hex').slice(0, 32);
  return `kot:${kind}:v1:${h}`;
}

/** Anything up to yesterday is settled; today and the future are not. */
function ttlFor(to: string): number {
  return to < ymd(new Date()) ? TTL_SETTLED_SEC : TTL_TODAY_SEC;
}

async function cached<T>(key: string, ttl: number, fetcher: () => Promise<T>): Promise<T> {
  const hit = await getJsonCache<T>(key);
  if (hit !== null) return hit;
  const fresh = await serial(fetcher);
  await setJsonCache(key, fresh, ttl);
  return fresh;
}

// ── The three sources ─────────────────────────────────────────────────────────

export interface KotTimeRecord {
  date: string;
  time: string;
  code?: string;
  name?: string;          // 出勤 / 退勤 …
  latitude?: number;
  longitude?: number;
}

export interface KotScheduleRequest {
  date: string;
  status?: string;        // 承認状態
  scheduleName?: string;  // 申請時スケジュール — 出張 / 直行直帰 / 有休
  message?: string;       // 申請時メッセージ — the route text
  note?: string;          // 備考
}

export interface KotDailyWorking {
  date: string;
  [k: string]: unknown;   // shape confirmed against a live token; kept open until then
}

/** One row per claimed day — what the approver actually reads. */
export interface KotDay {
  date: string;
  records:  KotTimeRecord[];
  schedule: KotScheduleRequest | null;
  working:  KotDailyWorking | null;
}

export interface KotResult {
  state: 'ok' | 'blackout';
  days: KotDay[];
  /** True when every part came from Redis — shown so an approver knows how fresh it is. */
  cached: boolean;
  fetched_at: string;
}

type RawPunch = {
  date?: string; employeeKey?: string;
  timeRecord?: { time?: string; code?: string; name?: string; latitude?: number; longitude?: number }[];
};

async function fetchTimeRecords(employeeKey: string, range: Interval): Promise<KotTimeRecord[]> {
  const q = `?employeeKeys=${encodeURIComponent(employeeKey)}&start=${range.from}&end=${range.to}`;
  const body = await kotGet<RawPunch[]>(`/daily-workings/timerecord${q}`);
  const out: KotTimeRecord[] = [];
  for (const row of body ?? []) {
    for (const r of row.timeRecord ?? []) {
      out.push({
        date: row.date ?? '', time: r.time ?? '', code: r.code, name: r.name,
        latitude: r.latitude, longitude: r.longitude,
      });
    }
  }
  return out;
}

type RawScheduleReq = {
  requests?: { date?: string; status?: string; message?: string;
               requested?: { name?: string; note?: string } }[];
};

async function fetchScheduleRequests(month: string): Promise<KotScheduleRequest[]> {
  const body = await kotGet<RawScheduleReq>(`/requests/schedules/${month}`);
  return (body?.requests ?? []).map((r) => ({
    date: r.date ?? '',
    status: r.status,
    scheduleName: r.requested?.name,
    message: r.message,
    note: r.requested?.note,
  }));
}

async function fetchDailyWorkings(employeeKey: string, range: Interval): Promise<KotDailyWorking[]> {
  const q = `?employeeKeys=${encodeURIComponent(employeeKey)}&start=${range.from}&end=${range.to}`;
  const body = await kotGet<KotDailyWorking[]>(`/daily-workings${q}`);
  return body ?? [];
}

/** Resolve the mutable 従業員コード to the stable 従業員識別キー. Cached hard — it only
 *  changes when an admin edits the employee in KOT. */
async function resolveEmployeeKey(employeeCode: string): Promise<string> {
  return cached(cacheKey('empkey', employeeCode, '', ''), TTL_SETTLED_SEC, async () => {
    const body = await kotGet<{ key?: string }>(`/employees/${encodeURIComponent(employeeCode)}`);
    if (!body?.key) throw new Error('KOT_EMPLOYEE_NOT_FOUND');
    return body.key;
  });
}

/**
 * Everything KOT knows about this person on these days.
 *
 * Throws English sentinels — `KOT_DISABLED`, `KOT_RATE_LIMIT`, `KOT_EMPLOYEE_NOT_FOUND`
 * — which the route turns into Japanese. A blackout is NOT thrown: it is a returned
 * state, because it is a normal condition the UI should explain rather than an error.
 */
export async function fetchKotForDates(
  employeeCode: string,
  intervals: readonly Interval[],
): Promise<KotResult> {
  if (!isKotEnabled()) throw new Error('KOT_DISABLED');

  const days = daysIn(intervals);
  const now = new Date().toISOString();
  if (days.length === 0) return { state: 'ok', days: [], cached: true, fetched_at: now };

  const ranges = chunkRanges(intervals);
  const months = monthsFor(intervals);

  /* During a blackout, serve only what is already cached. Calling out would spend
     quota to receive a 403. */
  if (isKotBlackout()) {
    const key = cacheKey('bundle', employeeCode, ranges[0]?.from ?? '', ranges.at(-1)?.to ?? '');
    const hit = await getJsonCache<KotDay[]>(key);
    if (hit) return { state: 'ok', days: hit, cached: true, fetched_at: now };
    return { state: 'blackout', days: [], cached: false, fetched_at: now };
  }

  const employeeKey = await resolveEmployeeKey(employeeCode);

  const records: KotTimeRecord[] = [];
  const workings: KotDailyWorking[] = [];
  for (const r of ranges) {
    records.push(...await cached(cacheKey('punch', employeeCode, r.from, r.to), ttlFor(r.to),
      () => fetchTimeRecords(employeeKey, r)));
    workings.push(...await cached(cacheKey('work', employeeCode, r.from, r.to), ttlFor(r.to),
      () => fetchDailyWorkings(employeeKey, r)));
  }

  const schedules: KotScheduleRequest[] = [];
  for (const m of months) {
    schedules.push(...await cached(cacheKey('sched', employeeCode, m, ''), ttlFor(`${m}-31`),
      () => fetchScheduleRequests(m)));
  }

  const byDate = <T extends { date: string }>(xs: T[], d: string) => xs.filter((x) => x.date === d);
  const out: KotDay[] = days.map((d) => ({
    date: d,
    records:  byDate(records, d),
    schedule: byDate(schedules, d)[0] ?? null,
    working:  byDate(workings, d)[0] ?? null,
  }));

  await setJsonCache(
    cacheKey('bundle', employeeCode, ranges[0]?.from ?? '', ranges.at(-1)?.to ?? ''),
    out, TTL_SETTLED_SEC,
  );
  return { state: 'ok', days: out, cached: false, fetched_at: now };
}
