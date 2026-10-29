/**
 * Self-check: 経路地図 link.
 * Run: npx tsx src/services/mapsUrl.test.ts   (exits non-zero on failure)
 */
import assert from 'node:assert/strict';
import { commuteMapUrl } from './mapsUrl';

const home = '高知県高知市本町 1-2-3';
const office = '大阪府大阪市北区梅田1丁目';

const car = commuteMapUrl(home, office, 'DRIVE');
assert.ok(car.startsWith('https://www.google.com/maps?saddr='), 'Google Maps directions URL');
assert.ok(car.endsWith('&dirflg=d'), '車・有料道路利用 = d');
assert.ok(commuteMapUrl(home, office, 'DRIVE', true).endsWith('&dirflg=dt'), '有料道路を利用しない = dt');
assert.ok(commuteMapUrl(home, office, 'WALK', true).endsWith('&dirflg=w'), '徒歩: 有料道路は関係ない');
assert.ok(commuteMapUrl(home, office, 'BICYCLE').endsWith('&dirflg=b'), '自転車 = b');

/* Addresses are encoded — Japanese, spaces and & cannot break out of the parameter. */
assert.ok(car.includes(`saddr=${encodeURIComponent('高知県高知市本町 1-2-3')}`), 'origin encoded');
assert.ok(!commuteMapUrl('A&dirflg=x', office, 'DRIVE').includes('A&dirflg=x'), '& is encoded');
assert.ok(commuteMapUrl('  a   b  ', office, 'DRIVE').includes(`saddr=${encodeURIComponent('a b')}`), 'whitespace normalised');

/* Nothing to link. */
assert.equal(commuteMapUrl(home, office, 'TRAIN'), '', '電車 has no route map');
assert.equal(commuteMapUrl('', office, 'DRIVE'), '', 'no home address');
assert.equal(commuteMapUrl(home, null, 'DRIVE'), '', 'no office');
assert.equal(commuteMapUrl(home, office, undefined), '', 'no mode');

console.log('mapsUrl: all checks passed');
