/**
 * Runnable check for 初期値を他の項目から:
 *   npx tsx src/components/forms/seedFrom.test.ts
 */
import assert from 'node:assert/strict';
import { seedFrom } from './seedFrom';

assert.equal(seedFrom('', '大阪', ''), '大阪', 'empty target fills');
assert.equal(seedFrom('大阪', '大阪・京都', '大阪'), '大阪・京都', 'still our copy → follows');
assert.equal(seedFrom('大阪', '名古屋', '大阪支店'), undefined, 'user edited → left alone');
assert.equal(seedFrom('大阪', '', ''), undefined, 'source cleared → nothing written');
assert.equal(seedFrom('', 5, 0, 'number'), 5, 'blank row number 0 counts as empty');
assert.equal(seedFrom(3, 5, 4, 'number'), undefined, 'typed number kept');
assert.equal(seedFrom('2026-11-01', '2026-11-10', '2026-11-05', 'date'), '2026-11-10', 'date: earlier target corrected');
assert.equal(seedFrom('2026-11-01', '2026-11-03', '2026-11-05', 'date'), undefined, 'date: later chosen date kept');
assert.equal(seedFrom('a', 'a', 'a'), undefined, 'no-op write skipped');

console.log('seedFrom: ok');
