/**
 * Runnable check:  npx tsx src/components/common/toastPolicy.test.ts
 *
 * Two rules, both easy to regress and both invisible until a user loses a message:
 *   1. an error must never be on a timer
 *   2. nothing quieter than an error may take the slot from an unread error
 *
 * Pure functions, no React, no DOM, no runner needed.
 */
import { AUTO_DISMISS_MS, mayReplace, type ToastType } from './toastPolicy';

const assert = {
  equal(actual: unknown, expected: unknown, msg = '') {
    if (actual !== expected) throw new Error(`${msg}\n  actual:   ${actual}\n  expected: ${expected}`);
  },
};

let n = 0;
const test = (name: string, fn: () => void) => { fn(); n++; console.log('  ok  ' + name); };

console.log('AUTO_DISMISS_MS — severity decides the lifetime');

test('an error NEVER auto-dismisses', () => {
  // The whole point. If this is ever a number again, failures go back on a 4s fuse.
  assert.equal(AUTO_DISMISS_MS.error, null);
});

test('success and info do auto-dismiss, and stay readable', () => {
  for (const t of ['success', 'info'] as ToastType[]) {
    const ms = AUTO_DISMISS_MS[t];
    assert.equal(typeof ms, 'number', `${t} must have a timer`);
    // Long enough to finish a Japanese sentence; hover pauses it beyond this.
    assert.equal((ms as number) >= 3000, true, `${t} disappears too fast: ${ms}ms`);
  }
});

console.log('mayReplace — an unread error is not evictable');

test('a success may NOT bury an unread error', () => {
  // The bug persistence would otherwise introduce: the error vanishes anyway,
  // just less predictably than the old timer did.
  assert.equal(mayReplace('error', 'success'), false);
  assert.equal(mayReplace('error', 'info'), false);
});

test('a newer error DOES replace an older one — it is the current truth', () => {
  assert.equal(mayReplace('error', 'error'), true);
});

test('anything may take a free slot', () => {
  for (const t of ['success', 'error', 'info'] as ToastType[]) {
    assert.equal(mayReplace(null, t), true, `${t} onto empty`);
    assert.equal(mayReplace(undefined, t), true, `${t} onto undefined`);
  }
});

test('ordinary toasts replace each other as before', () => {
  assert.equal(mayReplace('success', 'success'), true);
  assert.equal(mayReplace('info', 'success'), true);
  assert.equal(mayReplace('success', 'error'), true);
});

console.log(`\n${n} checks passed`);
