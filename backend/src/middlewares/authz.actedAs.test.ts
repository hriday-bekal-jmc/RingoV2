/**
 * Self-check for the acting-authority resolver. Security + audit logic, so it gets a test:
 * this function decides who may act on someone else's approval step, and whether that
 * override leaves a trail.
 *
 * Run: npx tsx src/middlewares/authz.actedAs.test.ts   (exits non-zero on failure)
 *
 * Needs no DB/Redis: the resolver reads only the actor's own rows.
 */
import assert from 'node:assert/strict';

/* Before the import: env.ts reads it once at load. */
process.env.MASTER_ADMIN_EMAILS = 'Master@Example.com';

/** Fake pg client that records the audit rows the resolver writes. */
function fakeClient() {
  const audits: { action: string; actorId: string; metadata: any }[] = [];
  return {
    audits,
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes('audit_logs')) {
        audits.push({
          actorId:  String(params?.[0]),
          action:   'OUT_OF_ROUTE_APPROVAL',
          metadata: JSON.parse(String(params?.[2])),
        });
      }
      return { rows: [] };
    },
  };
}

const STEP  = { id: 'step-1', step_order: 3, approver_id: 'assignee-1', stage: 'SETTLEMENT' };
const APPID = 'app-1';

async function main(): Promise<void> {
  const { resolveActingAuthority } = await import('./authz');

  /* Holds can_approve as its own ALLOW row. Only check 8 (the legacy unassigned
     step) consults the capability at all — an assigned step is authorised by the
     route, never by a flag. */
  const assignee = { id: 'assignee-1', role: 'MANAGER', is_admin: false, cap_overrides: ['can_approve'] };
  const stranger = { id: 'other-1',    role: 'MANAGER', is_admin: false, cap_overrides: [] };
  const admin    = { id: 'admin-1',    role: 'MANAGER', is_admin: true,  cap_overrides: [], email: 'admin@example.com' };
  /* 管理者代行 is env-only now. is_admin false on purpose: the email alone decides. */
  const master   = { id: 'master-1',   role: 'MEMBER',  is_admin: false, cap_overrides: [], email: 'master@example.com' };
  /* 全社承認 is a per-user grant now — the role tier is gone (ロールの廃止), so an
     "AUDITOR" role by itself confers nothing. Both of these carry the same ALLOW row;
     they stay two cases because they used to reach it by two different paths. */
  const auditor  = { id: 'auditor-1',  role: 'AUDITOR', is_admin: false, cap_overrides: ['can_approve_all'] };
  const granted  = { id: 'granted-1',  role: 'MEMBER',  is_admin: false, cap_overrides: ['can_approve_all'] };

  // 1. The assignee acting on their own step: SELF, no audit noise.
  let c = fakeClient();
  assert.equal(await resolveActingAuthority(c as any, assignee, APPID, STEP), 'SELF');
  assert.equal(c.audits.length, 0, 'a normal approval must not write an override audit');

  // 2. SELF wins over the override checks — an admin approving their OWN step is not 管理者代行.
  c = fakeClient();
  const adminAsAssignee = { ...admin, id: 'assignee-1' };
  assert.equal(await resolveActingAuthority(c as any, adminAsAssignee, APPID, STEP), 'SELF');
  assert.equal(c.audits.length, 0);

  // 3. Master admin (env) on someone else's step: ADMIN, audited with who was owed.
  c = fakeClient();
  assert.equal(await resolveActingAuthority(c as any, master, APPID, STEP), 'ADMIN');
  assert.equal(c.audits.length, 1);
  assert.equal(c.audits[0].actorId, 'master-1');
  assert.equal(c.audits[0].metadata.assigned_approver_id, 'assignee-1');
  assert.equal(c.audits[0].metadata.via, 'master_admin');
  assert.equal(c.audits[0].metadata.application_id, APPID);

  // 4. 管理者代行承認も廃止: an ordinary admin, and 全社承認 holders (role or per-user),
  //    can no longer act on someone else's step. 403, no trail.
  for (const who of [admin, auditor, granted]) {
    c = fakeClient();
    await assert.rejects(
      () => resolveActingAuthority(c as any, who, APPID, STEP),
      (e: any) => e.status === 403,
      `${who.id} must not act out of route`,
    );
    assert.equal(c.audits.length, 0);
  }

  // 5. Missing email fails closed.
  c = fakeClient();
  await assert.rejects(() => resolveActingAuthority(c as any, { ...master, email: undefined }, APPID, STEP));

  // 6. Everyone else: 403, nothing written.
  c = fakeClient();
  await assert.rejects(
    () => resolveActingAuthority(c as any, stranger, APPID, STEP),
    (e: any) => e.status === 403,
  );
  assert.equal(c.audits.length, 0, 'a refused action must not leave an override trail');

  // 7. 代理承認 is retired: the resolver must never PRODUCE 'PROXY' again.
  //    'PROXY' stays in the ActedAs union because rows approved before the feature was
  //    withdrawn still carry it and the history views render it — but nothing writes it.
  //    Asserted over every actor shape, so reintroducing a proxy branch trips this.
  for (const who of [assignee, stranger, admin, master, auditor, granted]) {
    c = fakeClient();
    const got = await resolveActingAuthority(c as any, who, APPID, STEP).catch(() => 'THREW');
    assert.notEqual(got, 'PROXY', 'nothing may stamp PROXY now that 代理承認 is removed');
  }

  // 8. Legacy unassigned step: capability-gated, recorded as SELF (nobody specific was owed).
  const unassigned = { ...STEP, approver_id: null };
  c = fakeClient();
  assert.equal(await resolveActingAuthority(c as any, assignee, APPID, unassigned), 'SELF');
  c = fakeClient();
  await assert.rejects(
    () => resolveActingAuthority(c as any, { id: 'm', role: 'MEMBER', is_admin: false, cap_overrides: [] }, APPID, unassigned),
    (e: any) => e.status === 403,
  );

  console.log('authz acted_as: all assertions passed');
}

main().catch((e) => { console.error(e); process.exit(1); });
