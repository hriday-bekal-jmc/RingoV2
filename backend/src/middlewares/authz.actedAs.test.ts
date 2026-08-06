/**
 * Self-check for the acting-authority resolver. Security + audit logic, so it gets a test:
 * this function decides who may act on someone else's approval step, and whether that
 * override leaves a trail.
 *
 * Run: npx tsx src/middlewares/authz.actedAs.test.ts   (exits non-zero on failure)
 *
 * Stubs the role map so it needs no DB/Redis (same trick as capabilities.test.ts).
 */
import assert from 'node:assert/strict';
import Module from 'node:module';

const ROLES = {
  MEMBER:  { can_submit: true, can_approve: false, can_settle: false, can_admin: false, can_view_all: false, can_approve_all: false },
  MANAGER: { can_submit: true, can_approve: true,  can_settle: false, can_admin: false, can_view_all: false, can_approve_all: false },
  AUDITOR: { can_submit: true, can_approve: true,  can_settle: false, can_admin: false, can_view_all: true,  can_approve_all: true  },
};
const origLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.includes('rolePermissionsCache')) {
    return { getRolePermissions: async () => ROLES };
  }
  return origLoad.apply(this, [request, parent, isMain]);
};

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

  const assignee = { id: 'assignee-1', role: 'MANAGER', is_admin: false, cap_overrides: [] };
  const stranger = { id: 'other-1',    role: 'MANAGER', is_admin: false, cap_overrides: [] };
  const admin    = { id: 'admin-1',    role: 'MANAGER', is_admin: true,  cap_overrides: [] };
  const auditor  = { id: 'auditor-1',  role: 'AUDITOR', is_admin: false, cap_overrides: [] };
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

  // 3. Admin on someone else's step: ADMIN, audited with who was supposed to act.
  c = fakeClient();
  assert.equal(await resolveActingAuthority(c as any, admin, APPID, STEP), 'ADMIN');
  assert.equal(c.audits.length, 1);
  assert.equal(c.audits[0].actorId, 'admin-1');
  assert.equal(c.audits[0].metadata.assigned_approver_id, 'assignee-1');
  assert.equal(c.audits[0].metadata.via, 'is_admin');
  assert.equal(c.audits[0].metadata.application_id, APPID);

  // 4. 全社承認 by role flag: APPROVE_ALL, audited. (This is the unified authority — before,
  //    return/reject allowed it while approve returned 403.)
  c = fakeClient();
  assert.equal(await resolveActingAuthority(c as any, auditor, APPID, STEP), 'APPROVE_ALL');
  assert.equal(c.audits[0].metadata.via, 'can_approve_all');

  // 5. 全社承認 by per-user override: same. Regression guard for the bug where loose fields
  //    were passed and cap_overrides silently vanished.
  c = fakeClient();
  assert.equal(await resolveActingAuthority(c as any, granted, APPID, STEP), 'APPROVE_ALL');
  assert.equal(c.audits.length, 1);

  // 6. Everyone else: 403, nothing written.
  c = fakeClient();
  await assert.rejects(
    () => resolveActingAuthority(c as any, stranger, APPID, STEP),
    (e: any) => e.status === 403,
  );
  assert.equal(c.audits.length, 0, 'a refused action must not leave an override trail');

  // 7. Proxy route names itself, whoever the actor is (the caller verified the downstream step).
  c = fakeClient();
  assert.equal(await resolveActingAuthority(c as any, stranger, APPID, STEP, { proxy: true }), 'PROXY');
  assert.equal(c.audits.length, 0, 'proxy is a sanctioned route, not an override');

  // 7b. The assignee reaching their OWN step through the proxy route: still SELF.
  //     Bulk 代理承認 walks the chain and hits the actor's own step; labelling that PROXY
  //     rendered "Acted for <themselves>".
  c.audits.length = 0;
  assert.equal(await resolveActingAuthority(c as any, assignee, APPID, STEP, { proxy: true }), 'SELF');
  assert.equal(c.audits.length, 0, 'own step via proxy route is not an override');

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
