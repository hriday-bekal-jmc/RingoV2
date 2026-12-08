/**
 * 通勤手当 — resolving a 勤務地 cap and a distance band into money.
 *
 * ── WHY THIS IS NOT A FORMULA ─────────────────────────────────────────────────
 * The schema formula language (services/formulaEval.ts) has `+ - * / %`, unary
 * minus, parentheses and six `Math.*` functions. No comparisons, no conditionals.
 * `Math.min(amount, cap)` expresses the 支給上限額 perfectly — but a six-step
 * distance table cannot be written at all. So the band is resolved HERE, against
 * the database, and injected as a context value the formula can simply read.
 *
 * This is the same wall migration 106 hit and documented for the working-day
 * counts, for the same reason.
 *
 * ── WHY A MISSING 勤務地 RESOLVES TO 0 ───────────────────────────────────────
 * `users.work_location_id` is nullable — there is no sensible default office for a
 * person, so migration 113 could not use the NOT NULL DEFAULT that protects 日当.
 * An unassigned user therefore gets a cap of 0 and an allowance of 0, not
 * "unlimited": an underpayment is visible on the approval screen and gets
 * reported, while an uncapped payment looks exactly like a correct one.
 */
import type pg from 'pg';
import type { Zone } from './housingZone';

/**
 * The applicant's 勤務地 rates: the cap and every distance band.
 *
 * Loaded ONCE per request and then queried in code with `bandFor`, rather than one SQL
 * lookup per distance: 通勤変更届 needs a band for up to three distances (the legacy
 * single `home_distance`, and 変更前/変更後 each), and a location has a handful of band
 * rows. One query for the table beats one query per side.
 */
export interface CommuteRateTable {
  /** 支給上限額 (yen/month) for the applicant's 勤務地. 0 when unassigned. */
  cap: number;
  /** That location's 距離別通勤手当 bands. Empty when unassigned. */
  bands: Band[];
  /** The 勤務地's office address — destination of the 経路地図 link. null when unset. */
  office_address: string | null;
  /** 住宅手当 for this 勤務地 in this version (migration 153). null = no row = 未設定. */
  housing: HousingRule | null;
}

/** 住宅手当 settings — every value nullable: the admin leaves them blank until decided.
 *  zone = the 近距離 エリア地図 snapshot (migration 160); null = no map loaded yet. */
export interface HousingRule { near_yen: number | null; far_yen: number | null; zone: Zone | null }

/**
 * 住宅手当 for one 入社時申請: エリア from the エリア地図 (home inside the 近距離 zone or not —
 * decided by the caller, which knows where the home is), amount from that エリア. Anything
 * missing — 住宅手当 無, no map loaded, home not located yet — gives no エリア and 0 円 (the
 * form shows 未設定), never a guessed tier. Pinned by commuteRates.test.ts.
 */
export function housingAllowance(
  rule: HousingRule | null, wanted: unknown, insideZone: boolean | null,
): { area: '' | 'near' | 'far'; amount: number } {
  if (wanted !== 'yes' || insideZone === null || !rule?.zone) return { area: '', amount: 0 };
  const area = insideZone ? 'near' : 'far';
  return { area, amount: (area === 'near' ? rule.near_yen : rule.far_yen) ?? 0 };
}

/**
 * Parse whatever the form holds into kilometres.
 *
 * The field is a `number`, but form data round-trips through JSON and through
 * react-hook-form, so a string gets here often enough to matter. A value that is
 * not a finite, non-negative number yields `null` — which resolves to 0 rather
 * than matching the first band, because `NaN >= min_km` is false in SQL too and a
 * silent "cheapest band" would be worse than a visible zero.
 */
export function parseDistanceKm(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** Today in JST, YYYY-MM-DD — the rule date when a form has no 変更日. */
export const jstToday = (): string => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

/**
 * The date whose rules apply: the form's 変更日 when it has a valid one, else today.
 * テストが必要なケース ② Case 1: 申請日 11/1 with 変更日 11/21 → the rules in effect on
 * 11/21, even though they were entered later than 11/1 (migration 141).
 */
export function ruleDate(changeDate: unknown): string {
  return typeof changeDate === 'string' && YMD.test(changeDate) ? changeDate : jstToday();
}

/**
 * One 勤務地's cap and bands from the rule version in effect on `onDate` (the latest
 * commute_rule_versions.effective_from ≤ onDate). Unknown location → zeros.
 */
export async function loadRatesForLocation(
  client: pg.PoolClient,
  locationId: string | null | undefined,
  onDate: string,
): Promise<CommuteRateTable | null> {
  /* null = not a real 勤務地 (missing / malformed id) — distinct from a real place
     whose rules happen to be zero, so a caller can fall back instead of paying 0. */
  if (!locationId || !/^[0-9a-f-]{36}$/i.test(locationId)) return null;
  const loc = await client.query(
    `WITH v AS (
       SELECT id FROM commute_rule_versions
        WHERE effective_from <= $2::date ORDER BY effective_from DESC LIMIT 1)
     SELECT w.id, w.office_address, COALESCE(c.cap_yen, 0)::int AS cap, (SELECT id FROM v) AS version_id
       FROM work_locations w
       LEFT JOIN commute_rule_caps c ON c.location_id = w.id AND c.version_id = (SELECT id FROM v)
      WHERE w.id = $1`,
    [locationId, onDate],
  );
  if (loc.rows.length === 0) return null;

  /* float8: the columns are NUMERIC(6,2), which pg returns as STRINGS — and
     `'10.00' <= 12` would compare as text. */
  const bands = await client.query(
    `SELECT min_km::float8 AS min_km, max_km::float8 AS max_km, amount_yen::int AS amount_yen
       FROM commute_allowance_bands
      WHERE location_id = $1 AND version_id = $2`,
    [loc.rows[0].id, loc.rows[0].version_id],
  );
  const housing = await client.query(
    `SELECT near_yen, far_yen, zone
       FROM housing_allowance_rules WHERE location_id = $1 AND version_id = $2`,
    [loc.rows[0].id, loc.rows[0].version_id],
  );
  return {
    cap: (loc.rows[0].cap as number | undefined) ?? 0,
    bands: bands.rows as Band[],
    office_address: (loc.rows[0].office_address as string | null | undefined) ?? null,
    housing: (housing.rows[0] as HousingRule | undefined) ?? null,
  };
}

/** The applicant's own 勤務地, rules as of `onDate`. Unassigned → zeros. */
export async function loadCommuteRateTable(
  client: pg.PoolClient,
  applicantId: string,
  onDate: string = jstToday(),
): Promise<CommuteRateTable> {
  const u = await client.query(`SELECT work_location_id FROM users WHERE id = $1`, [applicantId]);
  return (await loadRatesForLocation(client, u.rows[0]?.work_location_id as string | null | undefined, onDate))
    ?? { cap: 0, bands: [], office_address: null, housing: null };
}

/**
 * Which band a distance falls in — THE band rule (this used to be a SQL query, with
 * this function mirroring it; now it is the only implementation).
 *
 * `min_km` is inclusive and `max_km` exclusive, with `max_km` null meaning "and above"
 * — so the bands tile the number line with no gap and no overlap, and a distance
 * exactly on a boundary belongs to the band it starts. Pinned by commuteRates.test.ts.
 */
export interface Band { min_km: number; max_km: number | null; amount_yen: number }

export function bandFor(bands: Band[], distanceKm: number | null): number {
  if (distanceKm === null) return 0;
  const hit = bands
    .filter((b) => b.min_km <= distanceKm && (b.max_km === null || b.max_km > distanceKm))
    .sort((a, b) => b.min_km - a.min_km)[0];
  return hit?.amount_yen ?? 0;
}

/** The 通勤手段 values that are paid by DISTANCE (距離別通勤手当) rather than by 定期代. */
export const DISTANCE_MODES = ['DRIVE', 'BICYCLE', 'WALK'] as const;

/**
 * One side of 通勤変更届 (変更前 or 変更後): its 距離別通勤手当, or 0.
 *
 * ── WHY THE GATE IS HERE, NOT IN THE FORMULA ────────────────────────────────
 * 支給額 adds each side's TWO candidate amounts — its 定期代 (sum of the route table)
 * and this allowance — and relies on exactly one being non-zero. The formula language
 * has no `if`, so it cannot pick between them. The route side is zeroed by its group's
 * `conditional_on` (sums skip hidden fields). This side is zeroed HERE: a 電車通勤
 * applicant who once typed a distance and then switched to 電車 still has that stale
 * distance in form_data, and without this gate they would be paid 定期代 AND a band.
 */
export function sideAllowance(mode: unknown, distanceKm: number | null, bands: Band[]): number {
  return (DISTANCE_MODES as readonly unknown[]).includes(mode) ? bandFor(bands, distanceKm) : 0;
}
