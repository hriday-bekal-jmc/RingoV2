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

export interface CommuteRates {
  /** 支給上限額 (yen/month) for the applicant's 勤務地. 0 when unassigned. */
  cap: number;
  /** The distance band's 通勤手当 (yen/month). 0 when no distance or no band. */
  allowance: number;
}

const NONE: CommuteRates = { cap: 0, allowance: 0 };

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

/**
 * Resolve the cap and the banded allowance for one applicant and one distance.
 *
 * `min_km` is inclusive and `max_km` exclusive, with `max_km IS NULL` meaning "and
 * above" — so the bands tile the number line with no gap and no overlap, and a
 * distance exactly on a boundary belongs to the band it starts.
 */
export async function resolveCommuteRates(
  client: pg.PoolClient,
  applicantId: string,
  distanceKm: number | null,
): Promise<CommuteRates> {
  const loc = await client.query(
    `SELECT w.id, w.cap_yen::int AS cap
       FROM users u
       JOIN work_locations w ON w.id = u.work_location_id
      WHERE u.id = $1`,
    [applicantId],
  );
  if (loc.rows.length === 0) return { ...NONE };

  const cap = (loc.rows[0].cap as number | undefined) ?? 0;
  if (distanceKm === null) return { cap, allowance: 0 };

  const band = await client.query(
    `SELECT amount_yen::int AS amount
       FROM commute_allowance_bands
      WHERE location_id = $1
        AND min_km <= $2
        AND (max_km IS NULL OR max_km > $2)
      ORDER BY min_km DESC
      LIMIT 1`,
    [loc.rows[0].id, distanceKm],
  );

  return { cap, allowance: (band.rows[0]?.amount as number | undefined) ?? 0 };
}

/**
 * Which band a distance falls in, as a pure function — the same rule the SQL above
 * applies, so the boundaries can be checked without a database. Exported for
 * `commuteRates.test.ts`; the query is authoritative.
 */
export interface Band { min_km: number; max_km: number | null; amount_yen: number }

export function bandFor(bands: Band[], distanceKm: number | null): number {
  if (distanceKm === null) return 0;
  const hit = bands
    .filter((b) => b.min_km <= distanceKm && (b.max_km === null || b.max_km > distanceKm))
    .sort((a, b) => b.min_km - a.min_km)[0];
  return hit?.amount_yen ?? 0;
}
