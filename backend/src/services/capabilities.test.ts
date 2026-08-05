/**
 * Self-check for the capability resolver. Security logic, so it gets a test.
 * Run: npx tsx src/services/capabilities.test.ts   (exits non-zero on failure)
 *
 * Stubs the role map so it needs no DB/Redis.
 */
import assert from 'node:assert/strict';
import Module from 'node:module';

// ── Stub rolePermissionsCache before capabilities.ts resolves it ──────────────
const ROLES = {
  MEMBER:  { can_submit: true, can_approve: false, can_settle: false, can_admin: false, can_view_all: false, can_approve_all: false },
  MANAGER: { can_submit: true, can_approve: true,  can_settle: false, can_admin: false, can_view_all: false, can_approve_all: false },
  ADMIN:   { can_submit: true, can_approve: true,  can_settle: true,  can_admin: true,  can_view_all: true,  can_approve_all: true  },
};
const origResolve = (Module as any)._resolveFilename;
const origLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.includes('rolePermissionsCache')) {
    return { getRolePermissions: async () => ROLES };
  }
  return origLoad.apply(this, [request, parent, isMain]);
};

async function main(): Promise<void> {
  const { can, capsOf, isSuperAdmin } = await import('./capabilities');

  const member  = { role: 'MEMBER',  is_admin: false, cap_overrides: [] };
  const manager = { role: 'MANAGER', is_admin: false, cap_overrides: [] };
  const admin   = { role: 'ADMIN',   is_admin: true,  cap_overrides: [] };

  // 1. Role defaults are honoured.
  assert.equal(await can(member,  'can_approve'), false, 'MEMBER must not approve');
  assert.equal(await can(manager, 'can_approve'), true,  'MANAGER approves via role');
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

  // 4. An ALLOW override adds without disturbing what the role already grants.
  //    (Revoking is a separate, explicit DENY — see checks 9-12.)
  const oddManager = { role: 'MANAGER', is_admin: false, cap_overrides: ['can_settle'] };
  assert.equal(await can(oddManager, 'can_approve'), true, 'role grant survives');
  assert.equal(await can(oddManager, 'can_settle'),  true, 'override adds');

  // 5. New capabilities resolve from override alone (default false everywhere).
  const viewer = { role: 'MEMBER', is_admin: false, cap_overrides: ['can_view_all'] };
  assert.equal(await can(viewer, 'can_view_all'),    true);
  assert.equal(await can(viewer, 'can_approve_all'), false, 'view-all must NOT imply approve-all');

  // 6. can_admin must never imply super-admin (no self-escalation).
  const delegated = { role: 'MEMBER', is_admin: false, cap_overrides: ['can_admin'] };
  assert.equal(await can(delegated, 'can_admin'), true);
  assert.equal(isSuperAdmin(delegated), false, 'can_admin must NOT satisfy isSuperAdmin');
  assert.equal(isSuperAdmin(admin), true);

  // 7. Missing/unknown actor or role denies everything (fail closed).
  assert.equal(await can(null, 'can_approve'), false);
  assert.equal(await can({ role: 'NOPE', is_admin: false, cap_overrides: [] }, 'can_approve'), false);

  // 8. capsOf matches can() for each capability (one cache read, same answers).
  const caps = await capsOf(settleUser, ['can_settle', 'can_admin', 'can_view_all']);
  assert.deepEqual(caps, { can_settle: true, can_admin: false, can_view_all: false });
  const adminCaps = await capsOf(admin, ['can_settle', 'can_view_all']);
  assert.deepEqual(adminCaps, { can_settle: true, can_view_all: true });

  // 9. DENY beats a ROLE grant — the "everyone in this role except her" case.
  const deniedManager = { role: 'MANAGER', is_admin: false, cap_overrides: [], cap_denies: ['can_approve'] };
  assert.equal(await can(deniedManager, 'can_approve'), false, 'DENY must beat the role grant');

  // 10. DENY is per-capability, not a blanket switch.
  assert.equal(await can({ role: 'MANAGER', is_admin: false, cap_overrides: [], cap_denies: ['can_settle'] },
                         'can_approve'), true, 'denying one cap must not affect others');

  // 11. DENY beats an explicit ALLOW on the same capability (deny always wins).
  assert.equal(await can({ role: 'MEMBER', is_admin: false, cap_overrides: ['can_settle'], cap_denies: ['can_settle'] },
                         'can_settle'), false, 'DENY must beat ALLOW');

  // 12. is_admin stays absolute — a DENY cannot create a half-admin. Remove the
  //     admin flag itself to restrict someone.
  assert.equal(await can({ role: 'ADMIN', is_admin: true, cap_overrides: [], cap_denies: ['can_settle'] },
                         'can_settle'), true, 'is_admin must remain a superset');

  // 13. capsOf applies DENY identically to can().
  const denyCaps = await capsOf(deniedManager, ['can_approve', 'can_submit']);
  assert.deepEqual(denyCaps, { can_approve: false, can_submit: true });

  console.log('capabilities: all 13 checks passed');
}

main().catch((err) => { console.error('FAILED:', err.message); process.exit(1); })
  .finally(() => { (Module as any)._load = origLoad; (Module as any)._resolveFilename = origResolve; });
