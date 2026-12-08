/**
 * 住宅手当 エリア地図 as a small north-up outline (no map tiles — enough to see the shape and
 * where a point falls). Used by the admin panel (which map was loaded) and the 入社時申請
 * form (where the home sits against the 近距離 area). Points are framed too, so a home far
 * outside the area is still on the picture.
 */
export type LngLat = [number, number];
export interface ZoneShape { polygons: { name: string; outer: LngLat[]; holes: LngLat[][] }[] }
export interface ZonePin { lat: number; lng: number; tone: 'home' | 'office'; label?: string }

export default function ZoneOutline({ zone, w, h, pins = [] }: {
  zone: ZoneShape; w: number; h: number; pins?: ZonePin[];
}) {
  const pts: LngLat[] = [...zone.polygons.flatMap((p) => p.outer), ...pins.map((p) => [p.lng, p.lat] as LngLat)];
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = Math.cos(((y0 + y1) / 2) * Math.PI / 180);          // lng degrees are narrower
  const sx = (x1 - x0) * k || 1e-9, sy = y1 - y0 || 1e-9;
  const pad = pins.length ? 10 : 2;
  const s = Math.min((w - 2 * pad) / sx, (h - 2 * pad) / sy);
  const ox = (w - sx * s) / 2, oy = (h - sy * s) / 2;
  const X = (lng: number) => ox + (lng - x0) * k * s;
  const Y = (lat: number) => oy + (y1 - lat) * s;
  const d = (r: LngLat[]) => r.map(([x, y], i) => `${i ? 'L' : 'M'}${X(x).toFixed(1)} ${Y(y).toFixed(1)}`).join('') + 'Z';
  return (
    <svg width={w} height={h} className="rounded-md bg-surface-100 border border-surface-200 shrink-0" aria-hidden>
      {zone.polygons.map((p, i) => (
        <path key={i} d={[p.outer, ...p.holes].map(d).join('')} fillRule="evenodd"
          className="fill-ringo-200/70 stroke-ringo-500" strokeWidth={1} />
      ))}
      {pins.map((p, i) => (
        <g key={i} transform={`translate(${X(p.lng).toFixed(1)} ${Y(p.lat).toFixed(1)})`}>
          {p.tone === 'home'
            ? <circle r={5} className="fill-ringo-600 stroke-white" strokeWidth={1.5} />
            : <rect x={-4} y={-4} width={8} height={8} className="fill-warmgray-700 stroke-white" strokeWidth={1.5} />}
          {p.label && (
            <text x={7} y={3.5} className="fill-warmgray-700 text-[10px] font-bold" style={{ paintOrder: 'stroke' }}
              stroke="white" strokeWidth={3}>{p.label}</text>
          )}
        </g>
      ))}
    </svg>
  );
}
