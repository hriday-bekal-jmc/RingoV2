/**
 * Runnable check:  npx tsx src/hooks/useBackDestination.test.ts
 *
 * The whole point of this button is that an office user should not have to guess where
 * it leads, so the WORDING is the feature — a label that promises the wrong destination
 * is worse than the bare 「戻る」 it replaced. Pure function, no router, no DOM.
 */
import { backLabel, recordPath, peekPrevPath } from './useBackDestination';

const assert = {
  equal(actual: unknown, expected: unknown, msg = '') {
    if (actual !== expected) throw new Error(`${msg}\n  actual:   ${actual}\n  expected: ${expected}`);
  },
};

let n = 0;
const test = (name: string, fn: () => void) => { fn(); n++; console.log('  ok  ' + name); };

console.log('backLabel');

test('names a known previous page', () => {
  assert.equal(backLabel('/approvals', true, false), '承認待ちに戻る');
  assert.equal(backLabel('/approvals', true, true), 'Back to Approvals');
  assert.equal(backLabel('/history', true, false), '申請履歴に戻る');
  assert.equal(backLabel('/accounting', true, false), '精算管理に戻る');
});

test('a sub-page resolves to its owning section', () => {
  // /admin/users belongs to 管理画面 — the longest matching section wins.
  assert.equal(backLabel('/admin/users', true, false), '管理画面に戻る');
});

test('dashboard uses the full word, not the sidebar abbreviation', () => {
  // NAV_ROUTE_LABELS says 'ダッシュ' to fit the sidebar column; a sentence needs the word.
  assert.equal(backLabel('/dashboard', true, false), 'ダッシュボードに戻る');
});

test('no history (a new tab) names the dashboard fallback, not a false promise', () => {
  // This is the reported bug: opened via 新しいタブで開く, 戻る lands on the dashboard.
  assert.equal(backLabel(null, false, false), 'ダッシュボードに戻る');
  assert.equal(backLabel(null, false, true), 'Back to Dashboard');
  // Even if a previous path were somehow recorded, no history means it is unreachable.
  assert.equal(backLabel('/approvals', false, false), 'ダッシュボードに戻る');
});

test('an unnameable previous page degrades to the old wording, never to a wrong name', () => {
  assert.equal(backLabel('/applications/abc-123', true, false), '戻る');
  assert.equal(backLabel('/applications/abc-123', true, true), 'Back');
  assert.equal(backLabel(null, true, false), '戻る');
});

test('a prefix that is not a section boundary does not match', () => {
  // '/historyXYZ' must not be read as '/history'.
  assert.equal(backLabel('/historyXYZ', true, false), '戻る');
});

console.log('recordPath — the navigate → back → navigate sequence');

/* THE REGRESSION. This used to update inside a useEffect, which React runs AFTER
   children render, so a page read the value from before the navigation that brought it
   there. A cold open hid it — the data fetch forced a second render — but revisiting the
   same application with the query cached did not, and the button fell back to a bare
   「戻る」. Tracking now happens during render, where the parent runs before its children. */
test('revisiting the same application still names the list', () => {
  recordPath('/approvals');
  recordPath('/applications/abc-123');
  assert.equal(backLabel(peekPrevPath(), true, false), '承認待ちに戻る', 'first open');

  recordPath('/approvals');            // 戻る
  recordPath('/applications/abc-123'); // open the same one again
  assert.equal(backLabel(peekPrevPath(), true, false), '承認待ちに戻る',
    'second open must NOT fall back to a bare 戻る');
});

test('a query-string change or replace: true is not a journey', () => {
  recordPath('/history');
  recordPath('/applications/abc-123');
  recordPath('/applications/abc-123'); // the ?print=1 cleanup replace
  assert.equal(backLabel(peekPrevPath(), true, false), '申請履歴に戻る',
    '戻る must not come to point at the page you are already on');
});

test('moving between two applications names neither', () => {
  recordPath('/history');
  recordPath('/applications/aaa');
  recordPath('/applications/bbb');
  assert.equal(backLabel(peekPrevPath(), true, false), '戻る',
    'the previous page is another application, which has no name');
});

console.log(`\n${n} checks passed`);
