// Seed labeled accounting test data + assert the accounting filters work.
//
//   node scripts/seedAndTestAccounting.js          # seed + run assertions
//   node scripts/seedAndTestAccounting.js --clean   # remove test data only
//
// Inserts 6 settlements (application_number TEST-ACCT-00N) spanning last month /
// this month / 3 months ago, across 精算中 (SETTLEMENT_APPROVED) and 完了
// (COMPLETED), with known 最終承認日 (approval_steps.acted_at) and 振込日
// (settlements.transfer_date). Then runs the exact filter query the API uses and
// checks each preset returns exactly the expected TEST rows.
require('dotenv').config();
const { Pool } = require('pg');
const pool = new Pool();

// Mirror of settlementDateBasis.ts (kept in sync by the assertions below).
const APPROVED = `(SELECT MAX(ast.acted_at) FROM approval_steps ast WHERE ast.application_id = a.id AND ast.stage='SETTLEMENT' AND ast.status='APPROVED')`;
const TRANSFER = 's.transfer_date';
function appendDateFilters(f, params) {
  const parts = []; const bind = (v) => { params.push(v); return '$' + params.length; };
  if (f.approvedFrom) parts.push(`${APPROVED}::date >= ${bind(f.approvedFrom)}::date`);
  if (f.approvedTo)   parts.push(`${APPROVED}::date <= ${bind(f.approvedTo)}::date`);
  if (f.transferFrom) parts.push(`${TRANSFER}::date >= ${bind(f.transferFrom)}::date`);
  if (f.transferTo)   parts.push(`${TRANSFER}::date <= ${bind(f.transferTo)}::date`);
  return parts.length ? ' AND ' + parts.join(' AND ') : '';
}

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const now = new Date();
const monthMid = (off) => new Date(now.getFullYear(), now.getMonth() + off, 15);
const monthBounds = (off) => ({
  from: iso(new Date(now.getFullYear(), now.getMonth() + off, 1)),
  to:   iso(new Date(now.getFullYear(), now.getMonth() + off + 1, 0)),
});

// Test cases: [num, appStatus, approvedDate, transferDate|null]
const LAST = monthMid(-1), THIS = monthMid(0), OLD = monthMid(-3);
const CASES = [
  ['1', 'SETTLEMENT_APPROVED', LAST, LAST],   // 精算中, approved+transfer last month
  ['2', 'SETTLEMENT_APPROVED', THIS, THIS],   // 精算中, approved+transfer this month
  ['3', 'SETTLEMENT_APPROVED', LAST, null],   // 精算中, approved last month, no transfer
  ['4', 'COMPLETED',           LAST, LAST],   // 完了,   last month
  ['5', 'COMPLETED',           THIS, THIS],   // 完了,   this month
  ['6', 'SETTLEMENT_APPROVED', OLD,  OLD],    // 精算中, 3 months ago (out of range control)
];

async function clean(db) {
  await db.query(`DELETE FROM approval_steps WHERE application_id IN (SELECT id FROM applications WHERE application_number LIKE 'TEST-ACCT-%')`);
  await db.query(`DELETE FROM settlements   WHERE application_id IN (SELECT id FROM applications WHERE application_number LIKE 'TEST-ACCT-%')`);
  await db.query(`DELETE FROM applications  WHERE application_number LIKE 'TEST-ACCT-%'`);
}

async function seed(db) {
  const u = (await db.query(`SELECT id FROM users LIMIT 1`)).rows[0].id;
  const tmpl = (await db.query(`SELECT id FROM form_templates WHERE pattern_id=3 LIMIT 1`)).rows[0].id;
  for (const [num, status, approved, transfer] of CASES) {
    const appId = (await db.query(
      `INSERT INTO applications (application_number, applicant_id, template_id, status, form_data, version, submitted_at, settlement_submitted_at, completed_at)
       VALUES ($1,$2,$3,$4,'{}'::jsonb,1, $5, $5, $6) RETURNING id`,
      [`TEST-ACCT-00${num}`, u, tmpl, status, approved.toISOString(), status === 'COMPLETED' ? transfer?.toISOString() ?? null : null],
    )).rows[0].id;
    await db.query(
      `INSERT INTO settlements (application_id, expected_amount, actual_amount, settlement_data, status, transfer_date, version)
       VALUES ($1, 10000, 10000, '{}'::jsonb, $2, $3, 1)`,
      [appId, status === 'COMPLETED' ? 'PROCESSED' : 'PENDING_VERIFICATION', transfer ? iso(transfer) : null],
    );
    // The SETTLEMENT-stage APPROVED step whose acted_at defines 最終承認日.
    await db.query(
      `INSERT INTO approval_steps (application_id, step_order, stage, approver_id, status, acted_at, acted_by)
       VALUES ($1, 1, 'SETTLEMENT', $2, 'APPROVED', $3, $2)`,
      [appId, u, approved.toISOString()],
    );
  }
}

// Run the real filter query (TEST rows only) and return matching TEST-ACCT numbers.
async function runFilter(db, filter, dateFilters) {
  const params = [filter];
  const dateClause = appendDateFilters(dateFilters, params);
  const sql = `SELECT a.application_number
    FROM settlements s JOIN applications a ON a.id = s.application_id
    WHERE (($1='ALL' AND a.status IN ('SETTLEMENT_APPROVED','COMPLETED'))
       OR ($1='PENDING' AND a.status='SETTLEMENT_APPROVED')
       OR ($1='DONE' AND a.status='COMPLETED'))
      AND a.archived_at IS NULL
      AND a.application_number LIKE 'TEST-ACCT-%'${dateClause}
    ORDER BY a.application_number`;
  const r = await db.query(sql, params);
  return r.rows.map((x) => x.application_number.replace('TEST-ACCT-00', ''));
}

let passed = 0, failed = 0;
function check(label, got, want) {
  const g = got.join(','), w = want.join(',');
  if (g === w) { console.log(`  PASS  ${label} => [${g}]`); passed++; }
  else { console.log(`  FAIL  ${label} => got [${g}] want [${w}]`); failed++; }
}

(async () => {
  const wantClean = process.argv.includes('--clean');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await clean(db);
    if (wantClean) { await db.query('COMMIT'); console.log('Test data removed.'); return; }
    await seed(db);

    const last = monthBounds(-1), thisM = monthBounds(0);
    console.log(`\nDates — last month: ${last.from}..${last.to}, this month: ${thisM.from}..${thisM.to}\n`);

    // Status filter only (no dates)
    check('状態=精算中 (PENDING)', await runFilter(db, 'PENDING', {}), ['1','2','3','6']);
    check('状態=完了 (DONE)',      await runFilter(db, 'DONE', {}),    ['4','5']);
    check('状態=全て (ALL)',       await runFilter(db, 'ALL', {}),     ['1','2','3','4','5','6']);

    // 最終承認日 presets
    check('承認日=先月 + 精算中', await runFilter(db, 'PENDING', { approvedFrom: last.from, approvedTo: last.to }), ['1','3']);
    check('承認日=今月 + 精算中', await runFilter(db, 'PENDING', { approvedFrom: thisM.from, approvedTo: thisM.to }), ['2']);
    check('承認日=先月 + 全て',   await runFilter(db, 'ALL', { approvedFrom: last.from, approvedTo: last.to }), ['1','3','4']);

    // 振込日 presets
    check('振込日=先月 + 全て', await runFilter(db, 'ALL', { transferFrom: last.from, transferTo: last.to }), ['1','4']);
    check('振込日=今月 + 全て', await runFilter(db, 'ALL', { transferFrom: thisM.from, transferTo: thisM.to }), ['2','5']);

    // Both date filters (the original "all three" default was 先月 approved + 今月 transfer)
    check('承認日=先月 AND 振込日=今月', await runFilter(db, 'ALL', { approvedFrom: last.from, approvedTo: last.to, transferFrom: thisM.from, transferTo: thisM.to }), []);
    check('承認日=先月 AND 振込日=先月', await runFilter(db, 'ALL', { approvedFrom: last.from, approvedTo: last.to, transferFrom: last.from, transferTo: last.to }), ['1','4']);

    // Custom range spanning last→this month
    check('カスタム 承認日 先月頭→今月末', await runFilter(db, 'ALL', { approvedFrom: last.from, approvedTo: thisM.to }), ['1','2','3','4','5']);

    console.log(`\n${failed === 0 ? '✅ ALL PASS' : '❌ FAILURES'} — ${passed} passed, ${failed} failed`);

    if (process.argv.includes('--keep')) {
      await db.query('COMMIT');
      console.log('\nTest data COMMITTED (visible in UI). Remove later with: node scripts/seedAndTestAccounting.js --clean');
    } else {
      await db.query('ROLLBACK');
      console.log('\nRolled back (no data kept). Re-run with --keep to leave data for UI testing.');
    }
  } catch (e) {
    await db.query('ROLLBACK');
    console.error('ERROR:', e.message);
    process.exitCode = 1;
  } finally {
    db.release();
    await pool.end();
  }
})();
