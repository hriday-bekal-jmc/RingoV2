/**
 * 住宅手当 エリア地図 — the 近距離 zone of one 勤務地, drawn by 総務 in Google My Maps.
 *
 * The real 近距離 area is a road/place cut-out around the office, not a km circle, so the
 * admin pastes the My Maps link (or uploads its KML export); the server keeps a SNAPSHOT
 * of the polygons in housing_allowance_rules.zone (migration 160). A snapshot, not a live
 * link: editing the My Map must never silently reprice anyone — 再取得 is explicit.
 *
 * Rule: home inside ANY polygon (and not in one of its holes) = 近距離, else 遠距離.
 */

/** [lng, lat] — KML's own order. */
export type LngLat = [number, number];
export interface ZonePolygon { name: string; outer: LngLat[]; holes: LngLat[][] }
export interface Zone { polygons: ZonePolygon[] }

const MAX_KML_BYTES = 2 * 1024 * 1024;   // = the API JSON body limit (server.ts)

/** `<coordinates>lng,lat[,alt] lng,lat[,alt] …</coordinates>` → ring. */
function ring(text: string): LngLat[] {
  return text.trim().split(/\s+/).map((t) => t.split(',').map(Number))
    .filter((p) => p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .map((p) => [p[0], p[1]] as LngLat);
}

const coordsIn = (xml: string) =>
  [...xml.matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/g)].map((m) => ring(m[1])).filter((r) => r.length >= 3);

/** ~10 m. My Maps snaps a line closed onto its first point exactly; this only forgives a hair. */
const CLOSE_DEG = 0.0001;
const isClosed = (r: LngLat[]) =>
  r.length >= 4 && Math.abs(r[0][0] - r[r.length - 1][0]) < CLOSE_DEG && Math.abs(r[0][1] - r[r.length - 1][1]) < CLOSE_DEG;

/**
 * Every area in a KML document, named by its Placemark: each Polygon, and each LineString
 * that closes on itself — 総務's 大阪 map draws the zone with the LINE tool (「ライン」 back
 * to its first point), not 図形. Open lines and pins are ignored.
 * ponytail: regex, not an XML parser — KML from My Maps is flat and machine-written. Swap
 * for a real parser if hand-edited KML (CDATA in coordinates, namespaces prefixes) shows up.
 */
export function parseKml(kml: string): Zone {
  const polygons: ZonePolygon[] = [];
  for (const pm of kml.matchAll(/<Placemark\b[\s\S]*?<\/Placemark>/g)) {
    const name = (pm[0].match(/<name>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/name>/)?.[1] ?? '').trim();
    for (const pg of pm[0].matchAll(/<Polygon\b[\s\S]*?<\/Polygon>/g)) {
      const outer = coordsIn(pg[0].match(/<outerBoundaryIs>([\s\S]*?)<\/outerBoundaryIs>/)?.[1] ?? '')[0];
      if (!outer) continue;
      const holes = [...pg[0].matchAll(/<innerBoundaryIs>([\s\S]*?)<\/innerBoundaryIs>/g)].flatMap((m) => coordsIn(m[1]));
      polygons.push({ name, outer, holes });
    }
    for (const ls of pm[0].matchAll(/<LineString\b[\s\S]*?<\/LineString>/g)) {
      const line = coordsIn(ls[0])[0];
      if (line && isClosed(line)) polygons.push({ name, outer: line, holes: [] });
    }
  }
  return { polygons };
}

/** Ray casting. Points exactly on an edge may land either side — irrelevant for a house. */
function inRing(r: LngLat[], lng: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function inZone(zone: Zone, lat: number, lng: number): boolean {
  return zone.polygons.some((p) => inRing(p.outer, lng, lat) && !p.holes.some((h) => inRing(h, lng, lat)));
}

/**
 * My Maps share/edit/viewer link → its KML download URL. Built from the map id only, so
 * the server never fetches an arbitrary admin-typed URL (no SSRF).
 */
export function myMapsKmlUrl(link: string): string | null {
  let mid: string | null = null;
  try { mid = new URL(link.trim()).searchParams.get('mid'); } catch { return null; }
  if (!mid || !/^[A-Za-z0-9_-]{10,100}$/.test(mid)) return null;
  return `https://www.google.com/maps/d/kml?mid=${mid}&forcekml=1`;
}

/** Download a public My Map's KML. Throws a message the admin can act on. */
export async function fetchMyMapsKml(link: string): Promise<string> {
  const url = myMapsKmlUrl(link);
  if (!url) throw new Error('マイマップのリンク（URL に mid= を含むもの）を貼り付けてください');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    const text = res.ok ? await res.text() : '';
    if (!res.ok || !text.includes('<kml') || text.length > MAX_KML_BYTES) {
      throw new Error('地図を取得できませんでした。マイマップの共有を「リンクを知っている全員が閲覧可」にするか、KML ファイルをアップロードしてください');
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

/** Parse + validate KML text into a storable zone. */
export function zoneFromKml(kml: string): Zone {
  if (kml.length > MAX_KML_BYTES) throw new Error('KML ファイルが大きすぎます（2MB まで）');
  const zone = parseKml(kml);
  if (zone.polygons.length === 0) {
    throw new Error('地図にエリアが見つかりません。マイマップで「線を引く」で囲み、最初の点に戻って閉じてください');
  }
  return zone;
}
