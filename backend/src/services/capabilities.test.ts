/**
 * Self-check for the capability resolver. Security logic, so it gets a test.
 * Run: npx tsx src/services/capabilities.test.ts   (exits non-zero on failure)
 *
 * Needs no DB/Redis: nothing in the resolver reads either any more.
 */
import assert from 'node:assert/strict';

async function main(): Promise<void> {
  const { can, capsOf, isSuperAdmin } = await import('./capabilities');

  const member  = { role: 'MEMBER',  is_admin: false, cap_overrides: [] };
  const manager = { role: 'MANAGER', is_admin: false, cap_overrides: ['can_approve', 'can_submit'] };
  const admin   = { role: 'ADMIN',   is_admin: true,  cap_overrides: [] };

  // 1. THE ROLE GRANTS NOTHING (ロールの廃止). It used to be tier 4 of the resolver;
  //    permissions are per user now, and the role is a label. A user with no rows
  //    has no capabilities no matter how senior the role sounds.
  const seniorNoRows = { role: 'MANAGER', is_admin: false, cap_overrides: [] };
  assert.equal(await can(seniorNoRows, 'can_approve'), false, 'the role must grant nothing');
  assert.equal(await can(seniorNoRows, 'can_submit'),  false, 'not even can_submit');
  assert.equal(await can(member,  'can_approve'), false, 'MEMBER must not approve');
  assert.equal(await can(manager, 'can_approve'), true,  'MANAGER approves via its ALLOW row');
  assert.equal(await can(manager, 'can_settle'),  false, 'MANAGER has no settle');

  // 2. is_admin is a superset of EVERY capability — the whole point of the flag.
  for (const cap of ['can_submit','can_approve','can_settle','can_admin','can_view_all','can_approve_all'] as const) {
    assert.equal(await can(admin, cap), true, `admin must have ${cap}`);
  }

  // 3. Per-user override GRANTS — this is the bug that started all of it:
  //    a ticked box must actually take effect.
  const settleUser = { role: 'MEMBER', is_admin: false, cap_overrides: ['can_settle'] };
  assert.equal(await can(settleUser, 'can_settle'),  true,  'override must grant');
  assert.equal(await can(settleUser, 'can_admin'),   false, 'override must not leak to others');

  // 4. Several ALLOW rows coexist; each capability is independent.
  const oddManager = { role: 'MANAGER', is_admin: false, cap_overrides: ['can_approve', 'can_settle'] };
  assert.equal(await can(oddManager, 'can_approve'), true, 'first grant holds');
  assert.equal(await can(oddManager, 'can_settle'),  true, 'second grant holds');
  assert.equal(await can(oddManager, 'can_admin'),   false, 'and nothing else leaks in');

  // 5. New capabilities resolve from override alone (default false everywhere).
  const viewer = { role: 'MEMBER', is_admin: false, cap_overrides: ['can_view_all'] };
  assert.equal(await can(viewer, 'can_view_all'),    true);
  assert.equal(await can(viewer, 'can_approve_all'), false, 'view-all must NOT imply approve-all');

  // 6. can_admin must never imply super-admin (no self-escalation).
  const delegated = { role: 'MEMBER', is_admin: false, cap_overrides: ['can_admin'] };
  assert.equal(await can(delegated, 'can_admin'), true);
  assert.equal(isSuperAdmin(delegated), false, 'can_admin must NOT satisfy isSuperAdmin');
  assert.equal(isSuperAdmin(admin), true);

  // 7. Missing actor denies everything (fail closed). An unknown role is no longer
  //    special — no role is: the value is never consulted.
  assert.equal(await can(null, 'can_approve'), false);
  assert.equal(await can({ role: 'NOPE', is_admin: false, cap_overrides: [] }, 'can_approve'), false);
  assert.equal(await can({ is_admin: false, cap_overrides: ['can_approve'] }, 'can_approve'), true,
               'a user with no role at all still has their own grants');

  // 8. capsOf matches can() for each capability (one cache read, same answers).
  const caps = await capsOf(settleUser, ['can_settle', 'can_admin', 'can_view_all']);
  assert.deepEqual(caps, { can_settle: true, can_admin: false, can_view_all: false });
  const adminCaps = await capsOf(admin, ['can_settle', 'can_view_all']);
  assert.deepEqual(adminCaps, { can_settle: true, can_view_all: true });

  // 9. DENY still wins. Nothing below it grants any more, but a stored DENY is an
  //    explicit statement and must not quietly become a no-op — migration 104 left
  //    every pre-existing DENY row in place for exactly this reason.
  const deniedManager = { role: 'MANAGER', is_admin: false,
                          cap_overrides: ['can_approve'], cap_denies: ['can_approve'] };
  assert.equal(await can(deniedManager, 'can_approve'), false, 'DENY must win');

  // 10. DENY is per-capability, not a blanket switch.
  assert.equal(await can({ role: 'MANAGER', is_admin: false,
                           cap_overrides: ['can_approve'], cap_denies: ['can_settle'] },
                         'can_approve'), true, 'denying one cap must not affect others');

  // 11. DENY beats an explicit ALLOW on the same capability (deny always wins).
  assert.equal(await can({ role: 'MEMBER', is_admin: false, cap_overrides: ['can_settle'], cap_denies: ['can_settle'] },
                         'can_settle'), false, 'DENY must beat ALLOW');

  // 12. is_admin stays absolute — a DENY cannot create a half-admin. Remove the
  //     admin flag itself to restrict someone.
  assert.equal(await can({ role: 'ADMIN', is_admin: true, cap_overrides: [], cap_denies: ['can_settle'] },
                         'can_settle'), true, 'is_admin must remain a superset');

  // 13. capsOf applies DENY identically to can().
  const denyCaps = await capsOf(
    { role: 'MANAGER', is_admin: false, cap_overrides: ['can_approve', 'can_submit'], cap_denies: ['can_approve'] },
    ['can_approve', 'can_submit']);
  assert.deepEqual(denyCaps, { can_approve: false, can_submit: true });

  console.log('capabilities: all 13 checks passed');
}

main().catch((err) => { console.error('FAILED:', err.message); process.exit(1); });
