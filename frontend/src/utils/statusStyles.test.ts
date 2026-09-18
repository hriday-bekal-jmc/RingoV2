/**
 * Runnable check for the one status→appearance map:
 *   npx tsx src/utils/statusStyles.test.ts
 *
 * Nine pages used to carry their own copy of this and had drifted apart. The point of the
 * module is that there is exactly one answer per status, so what is worth pinning is not
 * the colours (those are judged by eye) but the two properties a future edit could break:
 *
 *   1. every status resolves to a class that ACTUALLY EXISTS in index.css — a typo'd
 *      `badge-*` name renders an unstyled pill, which looks like "no status" rather than
 *      like a bug, so nobody reports it;
 *   2. an unknown status never renders empty — the API can grow a status before the
 *      frontend knows it, and a bare word with no pill reads as a broken row.
 */
import {
  APP_STATUSES,
  badgeClass,
  rowDotClass,
  rowToneClass,
  isVoided,
  statusLabelKey,
} from './statusStyles';
import status from '../i18n/status';

/* Local, so this file needs no node types and stays inside the app's own typecheck. */
const assert = {
  ok(v: unknown, msg = '') {
    if (!v) throw new Error(msg || 'expected truthy');
  },
  equal(a: unknown, b: unknown, msg = '') {
    if (a !== b) throw new Error(`${msg}\n  actual:   ${a}\n  expected: ${b}`);
  },
};

/** The `.badge-*` classes defined in index.css. Keep in sync if one is added there. */
const BADGE_CLASSES = new Set([
  'badge-draft',
  'badge-pending',
  'badge-approved',
  'badge-rejected',
  'badge-returned',
  'badge-mustard',
  'badge-teal',
  'badge-indigo',
  'badge-cancelled',
]);

function main(): void {
  for (const s of APP_STATUSES) {
    assert.ok(BADGE_CLASSES.has(badgeClass(s)), `${s}: badge "${badgeClass(s)}" is not in index.css`);
    assert.ok(rowDotClass(s).startsWith('bg-'), `${s}: row dot must be a bg- class`);
    /* The label must be a key the translator can actually resolve, in BOTH languages —
       a missing key renders the raw key, e.g. 「status_cancelled」, in the pill. */
    const key = statusLabelKey(s) as keyof typeof status.ja;
    assert.ok(status.ja[key], `${s}: no ja string for ${key}`);
    assert.ok(status.en[key], `${s}: no en string for ${key}`);
  }

  /* An unknown status degrades to the neutral pill rather than to nothing. */
  assert.equal(badgeClass('SOMETHING_NEW'), 'badge-draft');
  assert.equal(rowDotClass('SOMETHING_NEW'), 'bg-warmgray-300');
  assert.equal(statusLabelKey('SOMETHING_NEW'), 'status_draft');

  /* 取り消し is the one status that recedes, and the ONLY one — dimming an in-progress row
     would hide live work, which is the bug this replaced. */
  assert.ok(rowToneClass('CANCELLED').includes('opacity'), 'CANCELLED row must be dimmed');
  assert.ok(isVoided('CANCELLED'));
  for (const s of APP_STATUSES) {
    if (s === 'CANCELLED') continue;
    assert.equal(rowToneClass(s), '', `${s} must keep full contrast`);
    assert.equal(isVoided(s), false, `${s} must not read as struck through`);
  }

  /* 下書き and 取り消し shared one grey pill and were indistinguishable. */
  assert.ok(badgeClass('CANCELLED') !== badgeClass('DRAFT'), '取り消し must not look like 下書き');

  console.log(`statusStyles: all checks passed (${APP_STATUSES.length} statuses)`);
}

main();
