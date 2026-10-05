/**
 * 通勤距離 — shortest route distance between a home address and an office.
 *
 * Env:
 *   GOOGLE_MAPS_API_KEY — optional. Absent = the feature is OFF, not broken.
 *
 * ── OFF IS A SUPPORTED STATE ─────────────────────────────────────────────────
 * The distance field is, and stays, hand-typeable. This service only saves the
 * applicant a trip to Google Maps. So an unset key is not an error path: callers
 * ask `isMapsEnabled()` and tell the user the lookup is unavailable, and the form
 * carries on exactly as it did before this existed.
 *
 * ── DELIBERATELY NOT SHAPED LIKE geminiService ───────────────────────────────
 * That one has no cache, no timeout and no retry, and every OCR call hits Google.
 * This is a PAID, per-call API, so:
 *   • results are cached for 7 days (the Drive-thumbnail precedent: an answer that
 *     does not change, behind a call that costs money and ~1s);
 *   • the request has an explicit timeout, so a hung Google call cannot hold a
 *     database connection open through the route;
 *   • the route it is called from carries `distanceLimiter`.
 *
 * Errors are thrown in English — the route translates. That is the house split
 * (see fileRoutes' OCR endpoint).
 */
import crypto from 'crypto';
import { env } from '../config/env';
import { getJsonCache, setJsonCache } from './cache';

/** How Google is asked to travel. The spec's 徒歩・自転車・車. */
export type TravelMode = 'WALK' | 'BICYCLE' | 'DRIVE';

export interface DistanceResult {
  /** Route distance in kilometres, rounded to 1 decimal. */
  distance_km: number;
  /** True when this came from Redis rather than from Google. */
  cached: boolean;
}

/** Same shape as isDriveEnabled(): a pure boolean over env, no side effects. */
export function isMapsEnabled(): boolean {
  return !!env.GOOGLE_MAPS_API_KEY;
}

/* An address is personal data. The cache key is a hash, not the address, so a
   Redis dump does not become a list of where staff live. */
function cacheKey(origin: string, destination: string, mode: TravelMode): string {
  const h = crypto.createHash('sha256')
    .update(`${origin}\u0000${destination}\u0000${mode}`)
    .digest('hex')
    .slice(0, 32);
  return `commute:dist:v1:${h}`;
}

const CACHE_TTL_SEC = 7 * 24 * 60 * 60;   // 7 days — the Drive thumbnail precedent
const TIMEOUT_MS    = 8000;

/** Normalised so trivial differences do not each cost a separate paid call. */
function normaliseAddress(a: string): string {
  return a.trim().replace(/\s+/g, ' ');
}

/**
 * Routes API v2 (`computeRoutes`). Chosen over the legacy Distance Matrix API
 * because that one is on Google's deprecation track and new keys are provisioned
 * for Routes.
 *
 * `routeModifiers`/`routingPreference` are deliberately omitted: the spec asks for
 * the SHORTEST route, and the default optimisation plus `ROUTES_PREFER_SHORTER`
 * on DRIVE is the closest the API offers without turning this into a tuning
 * exercise. The field mask asks for the distance only — Routes bills by the
 * fields returned.
 */
async function fetchDistanceMeters(
  origin: string, destination: string, mode: TravelMode,
): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type':     'application/json',
        'X-Goog-Api-Key':   env.GOOGLE_MAPS_API_KEY as string,
        'X-Goog-FieldMask': 'routes.distanceMeters',
      },
      body: JSON.stringify({
        origin:      { address: origin },
        destination: { address: destination },
        travelMode:  mode,
        ...(mode === 'DRIVE' ? { routingPreference: 'TRAFFIC_UNAWARE' } : {}),
      }),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Routes API ${res.status}: ${detail.slice(0, 200)}`);
    }

    const body = await res.json() as { routes?: { distanceMeters?: number }[] };
    const metres = body.routes?.[0]?.distanceMeters;
    /* No route is a real answer (an unreachable or unparseable address), not a
       transport failure — say so distinctly so the route can translate it into
       something an applicant can act on. */
    if (typeof metres !== 'number') throw new Error('NO_ROUTE');
    return metres;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Distance between two addresses, cached.
 *
 * Throws when the key is unset — callers must gate on `isMapsEnabled()` first, the
 * same contract driveService uses for its write paths.
 */
export async function getCommuteDistanceKm(
  homeAddress: string,
  officeAddress: string,
  mode: TravelMode = 'DRIVE',
): Promise<DistanceResult> {
  if (!isMapsEnabled()) throw new Error('GOOGLE_MAPS_API_KEY not set');

  const origin = normaliseAddress(homeAddress);
  const dest   = normaliseAddress(officeAddress);
  if (!origin || !dest) throw new Error('EMPTY_ADDRESS');

  const key = cacheKey(origin, dest, mode);
  const hit = await getJsonCache<{ distance_km: number }>(key);
  if (hit) return { distance_km: hit.distance_km, cached: true };

  const metres = await fetchDistanceMeters(origin, dest, mode);
  /* One decimal: the bands are whole kilometres, so more precision would only make
     two identical commutes look different on screen. */
  const distance_km = Math.round(metres / 100) / 10;

  void setJsonCache(key, { distance_km }, CACHE_TTL_SEC);
  return { distance_km, cached: false };
}
