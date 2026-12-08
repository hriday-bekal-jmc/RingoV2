/**
 * 接待交際費・会議内容確認書 レクリエーション補助 (migrations 158 + 161) money check — reads the
 * live schema from the DB and runs the example through the same server compute every submit uses.
 *   npx tsx scripts/check-rec-subsidy.ts
 * 社内6人, 領収書30,000円, 社外参加者分合計12,000円 (→ 社内18,000)
 *   → 補助12,000 / 会社精算額12,000 / 自己負担6,000 / 合計24,000
 */
import 'dotenv/config';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db';
import { applyComputedFormData } from '../src/services/formValidation';
import { pickAmount } from '../src/services/settlementAmount';

(async () => {
  const { rows } = await pool.query(
    `SELECT v.schema_definition s, v.settlement_schema ss FROM form_template_versions v
       JOIN form_templates t ON t.id = v.template_id WHERE t.code = 'TMPL_B929ABBD' AND v.is_active`);
  const { s, ss } = rows[0];
  assert.ok(JSON.stringify(ss).includes('rec_flag'), 'レクリエーション補助 missing — run migration 161');

  const ringi = applyComputedFormData(s, { rec_flag: '1', rec_internal: 6, rec_external: 4, rec_external_plan: 15000, field_7: 30000 });
  assert.equal(ringi.rec_total, 10);
  assert.equal(ringi.rec_cap, 12000);
  assert.equal(ringi.rec_company_plan, 27000, '会社精算予定額 = 予定総額 − 自己負担見込 3,000');
  assert.equal(pickAmount(s, ringi), 30000, '稟議 headline = 予定金額');

  const ari = { rec_flag: '1', rec_internal: 6, rec_external: 4, field_7: 30000, rec_external_amount: 12000, rec_payout: 1 };
  const settle = applyComputedFormData(ss, ari);
  assert.equal(settle.rec_subsidy, 12000);
  assert.equal(settle.rec_company, 12000);
  assert.equal(settle.rec_self, 6000);
  assert.equal(settle.rec_payout, 24000, 'client value is overwritten');
  assert.equal(pickAmount(ss, settle), 24000, '精算 headline = 補助 + 会社精算額');

  const under = applyComputedFormData(ss, { ...ari, field_7: 20000, rec_external_amount: 11000 });
  assert.equal(under.rec_subsidy, 9000, 'subsidy never exceeds what employees spent');
  assert.equal(under.rec_self, 0);
  assert.equal(under.rec_payout, 20000);

  const nashi = applyComputedFormData(ss, { ...ari, rec_flag: '0' });
  assert.equal(pickAmount(ss, nashi), 30000, 'なし (even with stale 補助 numbers) → 領収書総額');
  console.log('レクリエーション補助: ok');
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
