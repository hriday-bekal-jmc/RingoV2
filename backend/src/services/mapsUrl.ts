/**
 * 経路地図 link — opens Google Maps directions from the home address to the office.
 *
 * Used twice: the distance lookup returns it for the applicant (POST /commute/distance),
 * and buildComputeContext stores it on the application for the approver (通勤変更届
 * `{side}_route_map`). Built on the SERVER in both cases, so an applicant cannot put an
 * arbitrary link in front of an approver.
 *
 * The documented `api=1` Maps URL has no "avoid tolls" option; the long-standing
 * `saddr` / `daddr` / `dirflg` form does (d = driving, t = avoid tolls, w = walking,
 * b = bicycling). Google draws ITS preferred route there — the distance itself is the
 * shortest route from mapsService, so the link is for checking, not the number.
 */
export type MapMode = 'DRIVE' | 'BICYCLE' | 'WALK';

const FLAG: Record<MapMode, string> = { DRIVE: 'd', BICYCLE: 'b', WALK: 'w' };

export function commuteMapUrl(
  origin: unknown, destination: unknown, mode: unknown, avoidTolls = false,
): string {
  const from = typeof origin === 'string' ? origin.trim().replace(/\s+/g, ' ') : '';
  const to   = typeof destination === 'string' ? destination.trim().replace(/\s+/g, ' ') : '';
  if (!from || !to || typeof mode !== 'string' || !(mode in FLAG)) return '';
  const flag = FLAG[mode as MapMode] + (mode === 'DRIVE' && avoidTolls ? 't' : '');
  return `https://www.google.com/maps?saddr=${encodeURIComponent(from)}`
    + `&daddr=${encodeURIComponent(to)}&dirflg=${flag}`;
}
