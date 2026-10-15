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
      /* Codes 4 and 5 are KOT's own window: 3 years back, 1 year forward. Asking
         outside it is a legitimate question with a definite answer — "KOT does not
         keep that" — not a failure, so it gets its own sentinel. */
      if (detail.includes('"code": 4') || detail.includes('"code": 5')
          || detail.includes('未来日指定') || detail.includes('過去日指定')) {
        throw new Error('KOT_DATE_OUT_OF_RANGE');
      }
      throw new Error(`KOT ${res.status}: ${detail.slice(0, 200)}`);
    }

    /* KOT answers a future date with 200 and an EMPTY BODY, which res.json() throws on.
       That turned every forward-dated 申請 — a 出張伺い for next week, i.e. what a 稟議
       normally is — into 「取得に失敗しました」. An empty body means "nothing recorded",
       which is the true answer for a day that has not happened. */
    const text = await res.text();
    if (text.trim() === '') return null as T;
    return JSON.parse(text) as T;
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

/* KOT keeps 3 years back and 1 year forward. Asking outside that is refused outright,
   so a range is clipped before it is sent: a 5-year-old archived application should
   show what KOT still has rather than failing entirely. */
function clampToKotWindow(iv: Interval): Interval | null {
  const now = Date.now();
  const lo = ymd(new Date(now - 3 * 365 * 86400e3 + 86400e3));
  const hi = ymd(new Date(now + 365 * 86400e3 - 86400e3));
  const from = iv.from < lo ? lo : iv.from;
  const to   = iv.to   > hi ? hi : iv.to;
  return from > to ? null : { from, to };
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
  code?: string;          // '1' = 出勤, '2' = 退勤
  name?: string;          // 出勤 / 退勤 …
  division?: string;      // 打刻した所属（divisionName）
  latitude?: number;
  longitude?: number;
}

/** Confirmed against the live API: the useful fields live under `requested`. */
export interface KotScheduleRequest {
  date: string;
  status?: string;        // 承認状態 — approved / applying …
  scheduleName?: string;  // 申請時スケジュール — 全日休暇 / 出張 / 直行直帰 …
  holidayName?: string;   // 取得した休暇名 — 有休 / 夏季休暇 …
  message?: string;       // 申請時メッセージ — 「社内→善通寺市→まんのう町」
  adminComment?: string;  // 管理者コメント
  clockIn?:  string;      // 予定の出勤時刻
  clockOut?: string;      // 予定の退勤時刻
}

/** Confirmed against the live API. The numeric fields are minutes. */
export interface KotDailyWorking {
  date: string;
  workdayTypeName?: string;   // 平日 / 法定休日 …
  totalWork?:  number;        // 総労働
  overtime?:   number;        // 残業
  late?:       number;        // 遅刻
  earlyLeave?: number;        // 早退
  breakTime?:  number;        // 休憩
  isError?:    boolean;       // KOT 側が打刻エラーとしている日
  holidayName?: string;       // 取得した休暇名（有休 / 特別休暇 …）
}

/** One row per claimed day — what the approver actually reads. */
export interface KotDay {
  date: string;
  records:  KotTimeRecord[];
  schedule: KotScheduleRequest | null;
  working:  KotDailyWorking | null;
}

export interface KotResult {
  /** `out_of_range` = the dates fall outside the 3 years back / 1 year forward KOT keeps. */
  state: 'ok' | 'blackout' | 'out_of_range';
  days: KotDay[];
  /** True when every part came from Redis — shown so an approver knows how fresh it is. */
  cached: boolean;
  fetched_at: string;
}

/* The real shape, confirmed against the live API — it nests one level deeper than the
   published examples suggest:

     [ { date, dailyWorkings: [ { date, employeeKey, timeRecord: [ ... ] } ] } ]

   Reading `row.timeRecord` directly finds undefined every time, which is why every day
   rendered 打刻なし while the punches plainly existed in KOT. */
type RawDay<T> = { date?: string; dailyWorkings?: T[] };
type RawWorking = {
  date?: string; employeeKey?: string;
  timeRecord?: { time?: string; code?: string; name?: string;
                 divisionName?: string; latitude?: number; longitude?: number }[];
};

/* BOTH daily endpoints answer with every employee in scope, not just the one asked
   for: /daily-workings ignores `employeeKeys` outright and returned 99 people for a
   single day. Filtering here is not tidiness — without it an approver is shown a
   colleague's attendance and GPS under the applicant's name. */
function flattenDays<T extends { employeeKey?: string }>(
  body: RawDay<T>[] | null | undefined, employeeKey: string,
): { date: string; row: T }[] {
  const out: { date: string; row: T }[] = [];
  for (const day of body ?? []) {
    for (const row of day.dailyWorkings ?? []) {
      if (row.employeeKey !== employeeKey) continue;
      out.push({ date: day.date ?? '', row });
    }
  }
  return out;
}

async function fetchTimeRecords(employeeKey: string, range: Interval): Promise<KotTimeRecord[]> {
  const q = `?employeeKeys=${encodeURIComponent(employeeKey)}&start=${range.from}&end=${range.to}`;
  const body = await kotGet<RawDay<RawWorking>[]>(`/daily-workings/timerecord${q}`);
  const out: KotTimeRecord[] = [];
  for (const { date, row } of flattenDays(body, employeeKey)) {
    for (const r of row.timeRecord ?? []) {
      out.push({
        date: row.date ?? date, time: r.time ?? '', code: r.code, name: r.name,
        division: r.divisionName,
        latitude: r.latitude, longitude: r.longitude,
      });
    }
  }
  return out;
}

type RawScheduleReq = {
  requests?: {
    date?: string; status?: string; message?: string; adminComment?: string;
    employeeKey?: string;
    requested?: {
      scheduleTypeName?: string;
      clockInSchedule?: string; clockOutSchedule?: string;
      holidaysObtained?: { fulltimeHoliday?: { name?: string } };
    };
  }[];
};

/**
 * 申請・スケジュール for one month.
 *
 * This endpoint is addressed by year-month and answers for the WHOLE COMPANY — 228
 * requests in one month here. Filtering by employeeKey is therefore mandatory, not an
 * optimisation: without it the first request on a date wins, and an approver is shown a
 * colleague's leave under the applicant's name.
 */
async function fetchScheduleRequests(month: string, employeeKey: string): Promise<KotScheduleRequest[]> {
  const body = await kotGet<RawScheduleReq>(`/requests/schedules/${month}`);
  return (body?.requests ?? [])
    .filter((r) => r.employeeKey === employeeKey)
    .map((r) => ({
      date: r.date ?? '',
      status: r.status,
      scheduleName: r.requested?.scheduleTypeName,
      holidayName:  r.requested?.holidaysObtained?.fulltimeHoliday?.name,
      message: r.message || undefined,
      adminComment: r.adminComment || undefined,
      clockIn:  r.requested?.clockInSchedule,
      clockOut: r.requested?.clockOutSchedule,
    }));
}

type RawDailyWorking = KotDailyWorking & {
  employeeKey?: string;
  holidaysObtained?: { fulltimeHoliday?: { name?: string } };
};

async function fetchDailyWorkings(employeeKey: string, range: Interval): Promise<KotDailyWorking[]> {
  const q = `?employeeKeys=${encodeURIComponent(employeeKey)}&start=${range.from}&end=${range.to}`;
  const body = await kotGet<RawDay<RawDailyWorking>[]>(`/daily-workings${q}`);
  /* Keep only what an approver reads. The raw row carries ~20 more fields — per-division
     codes, custom calculation blocks — and none of that belongs in a payload that is
     cached in Redis and sent to a browser. */
  return flattenDays(body, employeeKey).map(({ date, row }) => ({
    date: row.date ?? date,
    workdayTypeName: row.workdayTypeName,
    totalWork:  row.totalWork,
    overtime:   row.overtime,
    late:       row.late,
    earlyLeave: row.earlyLeave,
    breakTime:  row.breakTime,
    isError:    row.isError,
    holidayName: row.holidaysObtained?.fulltimeHoliday?.name,
  }));
}

/** Resolve the mutable 従業員コード to the stable 従業員識別キー. Cached hard — it only
 *  changes when an admin edits the employee in KOT. */
async function resolveEmployeeKey(employeeCode: string): Promise<string> {
  return cached(cacheKey('empkey', employeeCode, '', ''), TTL_SETTLED_SEC, async () => {
    let body: { key?: string };
    try {
      body = await kotGet<{ key?: string }>(`/employees/${encodeURIComponent(employeeCode)}`);
    } catch (err) {
      /* KOT answers an unknown 従業員コード with HTTP 400 and error code 222
         ("employee is invalid"), not a 404. Untranslated that surfaced as a generic
         「取得に失敗しました」, which sends an approver hunting through logs for what is
         really a one-field typo in the admin panel. */
      const m = (err as Error).message ?? '';
      if (m.includes('KOT 400') || m.includes('"code": 222') || m.includes('employee is invalid')) {
        throw new Error('KOT_EMPLOYEE_NOT_FOUND');
      }
      throw err;
    }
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

  const clamped = intervals
    .map(clampToKotWindow)
    .filter((x): x is Interval => x !== null);
  /* Every claimed day is outside what KOT holds — say so plainly instead of calling the
     API to be told the same thing. */
  if (clamped.length === 0) {
    return { state: 'out_of_range', days: [], cached: false, fetched_at: now };
  }
  const ranges = chunkRanges(clamped);
  const months = monthsFor(clamped);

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
      () => fetchScheduleRequests(m, employeeKey)));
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
