/**
 * ENT_RECREATION (migration 158) money check — reads the live schema from the DB and runs
 * the example through the same server compute every submit uses.
 *   npx tsx scripts/check-ent-recreation.ts
 * 社内6人, 領収書30,000円, 社内参加者分18,000円 → 補助12,000 / 会社精算額12,000 / 自己負担6,000 / 合計24,000
 */
import 'dotenv/config';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db';
import { applyComputedFormData } from '../src/services/formValidation';
import { pickAmount } from '../src/services/settlementAmount';

(async () => {
  const { rows } = await pool.query(
    `SELECT v.schema_definition s, v.settlement_schema ss FROM form_template_versions v
       JOIN form_templates t ON t.id = v.template_id WHERE t.code = 'ENT_RECREATION' AND v.is_active`);
  assert.ok(rows[0], 'ENT_RECREATION missing — run migration 158');
  const { s, ss } = rows[0];

  const ringi = applyComputedFormData(s, { rec_internal: 6, rec_external: 2, rec_external_plan: 12000, field_7: 30000 });
  assert.equal(ringi.rec_total, 8);
  assert.equal(ringi.rec_cap, 12000);
  assert.equal(pickAmount(s, ringi), 30000, '稟議 headline = 予定金額');

  const settle = applyComputedFormData(ss, { rec_internal: 6, rec_external: 2, field_7: 30000, rec_internal_amount: 18000, rec_payout: 1 });
  assert.equal(settle.rec_subsidy, 12000);
  assert.equal(settle.rec_company, 12000);
  assert.equal(settle.rec_self, 6000);
  assert.equal(settle.rec_payout, 24000, 'client value is overwritten');
  assert.equal(pickAmount(ss, settle), 24000, '精算 headline = 補助 + 会社精算額');

  const under = applyComputedFormData(ss, { rec_internal: 6, field_7: 20000, rec_internal_amount: 9000 });
  assert.equal(under.rec_subsidy, 9000, 'subsidy never exceeds what employees spent');
  assert.equal(under.rec_self, 0);
  assert.equal(under.rec_payout, 20000);

  const old = await pool.query(`SELECT v.schema_definition s, v.settlement_schema ss FROM form_template_versions v
       JOIN form_templates t ON t.id = v.template_id WHERE t.code = 'TMPL_B929ABBD' AND v.is_active`);
  assert.equal(pickAmount(old.rows[0].ss, { field_7: 5400 }), 5400, '接待交際費 amount no longer 0');
  console.log('ENT_RECREATION: ok');
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
