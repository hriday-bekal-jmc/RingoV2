/**
 * Runnable check:  npx tsx src/services/routeDistance.test.ts
 *
 * This picks the number 通勤手当 is paid from, per kilometre, every month. The rule it
 * replaces was `routes[0]` — Google's own preference, which is TIME. Measured on the
 * live API, 高知 → 松山 differs by 38.95 km between the two (154.78 fastest vs 115.83
 * shortest), so "whichever Google listed first" is not a rounding error.
 *
 * Pure function, no network, no Redis, no runner.
 */
import assert from 'node:assert/strict';
import { shortestDistanceMeters as shortest } from './routeDistance';

let n = 0;
const test = (name: string, fn: () => void) => { fn(); n++; console.log('  ok  ' + name); };

console.log('shortestDistanceMeters');

test('picks the minimum, not the first', () => {
  /* The real 高知 → 松山 response: Google lists the fastest first. Taking routes[0]
     would overpay by 38.95 km on every single month of this commute. */
  const kochiToMatsuyama = [
    { distanceMeters: 154_780 },   // 133 min — what routes[0] gave us
    { distanceMeters: 115_830 },   // 159 min — the one we must pay against
    { distanceMeters: 115_890 },
  ];
  assert.equal(shortest(kochiToMatsuyama), 115_830);
});

test('a single route is its own minimum', () => {
  // WALK / BICYCLE often return one route; the rule must be a no-op there.
  assert.equal(shortest([{ distanceMeters: 1_200 }]), 1_200);
});

test('order does not matter', () => {
  assert.equal(shortest([{ distanceMeters: 3 }, { distanceMeters: 9 }]), 3);
  assert.equal(shortest([{ distanceMeters: 9 }, { distanceMeters: 3 }]), 3);
});

console.log('shortestDistanceMeters — nothing unusable may win');

test('a route with no distance is skipped, not treated as zero', () => {
  /* A 0 would win every comparison and report a free commute — the worst failure
     here, because it is silent and plausible. */
  assert.equal(shortest([{}, { distanceMeters: 5_000 }]), 5_000);
  assert.equal(shortest([{ distanceMeters: undefined }, { distanceMeters: 5_000 }]), 5_000);
  assert.equal(shortest([null, undefined, { distanceMeters: 5_000 }]), 5_000);
});

test('NaN and Infinity cannot poison the minimum', () => {
  assert.equal(shortest([{ distanceMeters: NaN }, { distanceMeters: 5_000 }]), 5_000);
  assert.equal(shortest([{ distanceMeters: Infinity }, { distanceMeters: 5_000 }]), 5_000);
});

test('a negative distance is refused', () => {
  assert.equal(shortest([{ distanceMeters: -1 }, { distanceMeters: 5_000 }]), 5_000);
});

test('no usable route is null, NOT 0 — so the caller can raise NO_ROUTE', () => {
  // If this ever returns 0, an unreachable address silently becomes a 0 km commute.
  assert.equal(shortest([]), null);
  assert.equal(shortest(undefined), null);
  assert.equal(shortest(null), null);
  assert.equal(shortest([{}, {}]), null);
});

test('a genuine zero-distance route is still reported', () => {
  // Same address for home and office: 0 is the right answer, and distinct from null.
  assert.equal(shortest([{ distanceMeters: 0 }]), 0);
});

console.log(`\n${n} checks passed`);
