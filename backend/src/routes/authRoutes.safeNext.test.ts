/**
 * Self-check: post-login landing path for the Google login (oauth_next cookie).
 * Open-redirect guard — mirrors frontend/src/utils/safeNext.ts.
 * Run: npx tsx src/routes/authRoutes.safeNext.test.ts   (exits non-zero on failure)
 */
import assert from 'node:assert/strict';
import { safeNext } from './authRoutes';

assert.equal(safeNext('/applications/abc'), '/applications/abc');
assert.equal(safeNext('/applications/abc?print=1'), '/applications/abc?print=1');
for (const bad of ['//evil.com', '/\\evil.com', 'https://evil.com', 'javascript:alert(1)',
                   'evil.com', '/a\\b', '/x\n', '/login', '', undefined, ['/a'], 5]) {
  assert.equal(safeNext(bad), '/dashboard', `must reject ${JSON.stringify(bad)}`);
}
console.log('safeNext (server): all checks passed');
process.exit(0);
