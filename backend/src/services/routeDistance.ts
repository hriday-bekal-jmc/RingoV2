/**
 * 最短距離 — picking the route 通勤手当 is actually paid against.
 *
 * Apart from mapsService.ts so it can be asserted without infrastructure: that module
 * imports the Redis-backed cache, so importing it opens connections and keeps the event
 * loop alive (same reason kotDates.ts and holidayFeed.ts sit beside their services).
 *
 * ── WHY THIS IS NOT routes[0] ────────────────────────────────────────────────
 * Routes v2 has no "optimise for distance" option — `routingPreference` only chooses how
 * traffic is modelled, and every value still yields a TIME-optimal route. Google orders
 * alternatives by its own preference, so routes[0] is the one it would tell you to drive.
 * 通勤手当 is paid per kilometre, so the shortest is the one that matters.
 *
 * Measured against the live API: 高知 → 松山 returns 154.78 km / 133 min as routes[0] and
 * 115.83 km / 159 min as an alternative — 38.95 km apart, because the fast route takes
 * the expressway the long way round. Paid monthly, that is a materially wrong allowance,
 * and the error is silent and always in the same direction.
 */

/**
 * The shortest route's distance in metres, or null when there is no usable route.
 *
 * A route without a finite, non-negative `distanceMeters` is SKIPPED, not coerced: a 0
 * would win every comparison and pay nothing, and a NaN would poison the minimum.
 * Returning null keeps "no usable route" distinguishable from "zero distance", which is
 * what lets the caller raise NO_ROUTE instead of quietly reporting a free commute.
 */
export function shortestDistanceMeters(
  routes: ({ distanceMeters?: number } | null | undefined)[] | undefined | null,
): number | null {
  let best: number | null = null;
  for (const r of routes ?? []) {
    const m = r?.distanceMeters;
    if (typeof m !== 'number' || !Number.isFinite(m) || m < 0) continue;
    if (best === null || m < best) best = m;
  }
  return best;
}
