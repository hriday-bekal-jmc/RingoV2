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

/** Load the applicant's 勤務地 cap and bands. Unassigned → `{ cap: 0, bands: [] }`. */
export async function loadCommuteRateTable(
  client: pg.PoolClient,
  applicantId: string,
): Promise<CommuteRateTable> {
  const loc = await client.query(
    `SELECT w.id, w.cap_yen::int AS cap
       FROM users u
       JOIN work_locations w ON w.id = u.work_location_id
      WHERE u.id = $1`,
    [applicantId],
  );
  if (loc.rows.length === 0) return { cap: 0, bands: [] };

  /* float8: the columns are NUMERIC(6,2), which pg returns as STRINGS — and
     `'10.00' <= 12` would compare as text. */
  const bands = await client.query(
    `SELECT min_km::float8 AS min_km, max_km::float8 AS max_km, amount_yen::int AS amount_yen
       FROM commute_allowance_bands
      WHERE location_id = $1`,
    [loc.rows[0].id],
  );
  return { cap: (loc.rows[0].cap as number | undefined) ?? 0, bands: bands.rows as Band[] };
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
