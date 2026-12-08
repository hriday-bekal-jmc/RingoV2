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
import { shortestDistanceMeters } from './routeDistance';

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
function cacheKey(origin: string, destination: string, mode: TravelMode | 'STRAIGHT', avoidTolls: boolean): string {
  /* The toll flag joins the hash only when set, so every existing toll-allowed entry
     keeps its key and stays valid — no version bump needed for an additive option. */
  const h = crypto.createHash('sha256')
    .update(`${origin}\u0000${destination}\u0000${mode}${avoidTolls ? '\u0000AVOID_TOLLS' : ''}`)
    .digest('hex')
    .slice(0, 32);
  /* v2: the answer changed meaning. v1 entries hold the FASTEST route's distance;
     this now stores the SHORTEST. Reusing the key would have served the old number
     for up to 7 days after deploy, which is exactly the kind of stale-value bug the
     version suffix exists to prevent. */
  return `commute:dist:v2:${h}`;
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
 * ── SHORTEST, NOT FASTEST ────────────────────────────────────────────────────
 * 通勤手当 is paid against the DISTANCE travelled, so this must return the shortest
 * route — not the one Google would recommend driving.
 *
 * Routes v2 has no "optimise for distance" flag. `routingPreference` only chooses how
 * traffic is modelled (TRAFFIC_UNAWARE/AWARE/AWARE_OPTIMAL); every one of them still
 * returns a TIME-optimal route. So the only way to ask the question is
 * `computeAlternativeRoutes` plus picking the minimum distance ourselves.
 *
 * This matters more than it sounds. Measured against the live API:
 *   高知 → 松山   fastest 154.78 km / 133 min   shortest 115.83 km / 159 min
 * — a 38.95 km gap, ~25%, because the fast route takes the expressway the long way
 * round. Paid monthly against a per-km rate, that is a materially wrong 通勤手当.
 * Often the two coincide (大阪→名古屋, 高松→松山 differ by 0 km); the point is that
 * nothing guarantees it, and the failure is silent and always in the same direction.
 *
 * `computeAlternativeRoutes` is ignored when intermediate waypoints are set — there
 * are none here. It is still ONE billable request however many routes come back, and
 * the field mask stays `routes.distanceMeters`, since Routes bills by fields returned.
 *
 * ── 有料道路 ─────────────────────────────────────────────────────────────────
 * The APPLICANT decides (通勤変更届 「有料道路」, migration 139): 利用しない sends
 * `routeModifiers.avoidTolls`, so the shortest route is chosen among toll-free ones;
 * 利用する leaves tolls allowed. Only meaningful for DRIVE.
 */
async function fetchDistanceMeters(
  origin: string, destination: string, mode: TravelMode, avoidTolls: boolean,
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
        /* Ask for more than one route so there is something to choose the shortest
           FROM — a single-route response is always the time-optimal one. Supported
           for DRIVE; WALK/BICYCLE may return one anyway, which costs nothing since
           the minimum of one route is that route. */
        computeAlternativeRoutes: true,
        ...(mode === 'DRIVE' ? { routingPreference: 'TRAFFIC_UNAWARE' } : {}),
        ...(mode === 'DRIVE' && avoidTolls ? { routeModifiers: { avoidTolls: true } } : {}),
      }),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Routes API ${res.status}: ${detail.slice(0, 200)}`);
    }

    const body = await res.json() as { routes?: { distanceMeters?: number }[] };
    /* The MINIMUM, not routes[0]. Google orders alternatives by its own preference,
       which is time — routes[0] is the one it would tell you to drive, not the one
       通勤手当 is paid against. */
    const metres = shortestDistanceMeters(body.routes);
    /* No route is a real answer (an unreachable or unparseable address), not a
       transport failure — say so distinctly so the route can translate it into
       something an applicant can act on. */
    if (typeof metres !== 'number') throw new Error('NO_ROUTE');
    return metres;
  } finally {
    clearTimeout(timer);
  }
}

/** Great-circle distance (haversine) between two points, in metres. */
export function straightLineMeters(
  a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number },
): number {
  const R = 6371008.8;                                   // mean Earth radius, metres
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * 直線距離 — 住宅手当's エリア is decided by how far the home IS from the office, not how
 * someone travels it, so it must not change with 通勤方法 (車 / 徒歩 / 自転車 routes all
 * differ). The same Routes call, asking only for where the route starts and ends.
 * ponytail: those points are the address snapped to the nearest road — tens of metres
 * from the geocode. Only a home within that of the エリア地図 edge could land on the wrong
 * side; switch to the Geocoding API if one ever does.
 */
type LatLng = { latitude: number; longitude: number };
async function fetchEndpoints(origin: string, destination: string): Promise<{ a: LatLng; b: LatLng }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type':     'application/json',
        'X-Goog-Api-Key':   env.GOOGLE_MAPS_API_KEY as string,
        'X-Goog-FieldMask': 'routes.legs.startLocation,routes.legs.endLocation',
      },
      body: JSON.stringify({ origin: { address: origin }, destination: { address: destination }, travelMode: 'DRIVE' }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Routes API ${res.status}: ${detail.slice(0, 200)}`);
    }
    const body = await res.json() as { routes?: { legs?: { startLocation?: { latLng?: LatLng }; endLocation?: { latLng?: LatLng } }[] }[] };
    const leg = body.routes?.[0]?.legs?.[0];
    const a = leg?.startLocation?.latLng;
    const b = leg?.endLocation?.latLng;
    if (!a || !b) throw new Error('NO_ROUTE');
    return { a, b };
  } finally {
    clearTimeout(timer);
  }
}

/* One cache entry per (home, office) holds the 直線距離 and both end points — the same
   Routes call yields all three. Entries cached before the points existed lack them and
   are refetched once when a caller needs the points. */
type Pt = { lat: number; lng: number };
type StraightEntry = { distance_km: number; home?: Pt; office?: Pt };
async function straightEntry(homeAddress: string, officeAddress: string, needPoints: boolean): Promise<StraightEntry & { cached: boolean }> {
  if (!isMapsEnabled()) throw new Error('GOOGLE_MAPS_API_KEY not set');
  const origin = normaliseAddress(homeAddress);
  const dest   = normaliseAddress(officeAddress);
  if (!origin || !dest) throw new Error('EMPTY_ADDRESS');
  const key = cacheKey(origin, dest, 'STRAIGHT', false);
  const hit = await getJsonCache<StraightEntry>(key);
  if (hit && (!needPoints || (hit.home && hit.office))) return { ...hit, cached: true };
  const { a, b } = await fetchEndpoints(origin, dest);
  const entry: StraightEntry = {
    distance_km: Math.round(straightLineMeters(a, b) / 100) / 10,
    home:   { lat: a.latitude, lng: a.longitude },
    office: { lat: b.latitude, lng: b.longitude },
  };
  void setJsonCache(key, entry, CACHE_TTL_SEC);
  return { ...entry, cached: false };
}

/** 直線距離 between two addresses, cached like the route distance. */
export async function getStraightDistanceKm(homeAddress: string, officeAddress: string): Promise<DistanceResult> {
  const e = await straightEntry(homeAddress, officeAddress, false);
  return { distance_km: e.distance_km, cached: e.cached };
}

/** Where the home and the office are (住宅手当 エリア地図, migration 160) — the two ends of the 直線距離 leg. */
export async function getStraightPoints(homeAddress: string, officeAddress: string): Promise<{ home: Pt; office: Pt }> {
  const e = await straightEntry(homeAddress, officeAddress, true);
  return { home: e.home!, office: e.office! };
}

export async function getHomePoint(homeAddress: string, officeAddress: string): Promise<Pt> {
  return (await getStraightPoints(homeAddress, officeAddress)).home;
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
  avoidTolls = false,
): Promise<DistanceResult> {
  if (!isMapsEnabled()) throw new Error('GOOGLE_MAPS_API_KEY not set');

  const origin = normaliseAddress(homeAddress);
  const dest   = normaliseAddress(officeAddress);
  if (!origin || !dest) throw new Error('EMPTY_ADDRESS');

  const tolls = mode === 'DRIVE' && avoidTolls;
  const key = cacheKey(origin, dest, mode, tolls);
  const hit = await getJsonCache<{ distance_km: number }>(key);
  if (hit) return { distance_km: hit.distance_km, cached: true };

  const metres = await fetchDistanceMeters(origin, dest, mode, tolls);
  /* One decimal: the bands are whole kilometres, so more precision would only make
     two identical commutes look different on screen. */
  const distance_km = Math.round(metres / 100) / 10;

  void setJsonCache(key, { distance_km }, CACHE_TTL_SEC);
  return { distance_km, cached: false };
}
