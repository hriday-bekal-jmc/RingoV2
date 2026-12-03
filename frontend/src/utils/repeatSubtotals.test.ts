/** Runnable check: npx tsx src/utils/repeatSubtotals.test.ts */
import assert from 'node:assert/strict';
import { subtotalColumns, subtotalsBy } from './repeatSubtotals';

const fields = [
  { name: 'no', type: 'number', auto_number: true },
  { name: 'work_date', type: 'date' },
  { name: 'task', type: 'text' },
  { name: 'hours', type: 'number' },
];
const cols = subtotalColumns(fields);
assert.deepEqual(cols.map((c) => c.name), ['hours'], 'only quantity numbers are summed, not row numbers');

const { groups, total } = subtotalsBy([
  { work_date: '2026-12-02', task: 'b', hours: 8 },
  { work_date: '2026-12-01', task: 'a', hours: 0.1 },
  { work_date: '', task: 'x', hours: 1 },
  { work_date: '2026-12-01', task: 'c', hours: 0.2 },
  { work_date: '2026-12-01', task: 'd', hours: '' },
], 'work_date', cols);

assert.deepEqual(groups.map((g) => g.key), ['2026-12-01', '2026-12-02', ''], 'sorted by date, undated last');
assert.equal(groups[0].count, 3);
assert.equal(groups[0].sums.hours, 0.3, 'no float noise (0.1 + 0.2)');
assert.equal(groups[1].sums.hours, 8);
assert.equal(total.count, 5);
assert.equal(total.sums.hours, 9.3);
assert.deepEqual(subtotalsBy([], 'work_date', cols).groups, [], 'no rows → no groups');
console.log('repeatSubtotals: all checks pass');
