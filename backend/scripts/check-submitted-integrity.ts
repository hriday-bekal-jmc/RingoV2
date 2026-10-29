/**
 * 申請済データが書き変らないか — database check for テストが必要なケース ① ②.
 * Run: npx tsx scripts/check-submitted-integrity.ts   (exits non-zero on failure)
 *
 * Inside ONE transaction that is ALWAYS rolled back (safe on any database, nothing is
 * kept):
 *   1. fingerprint every application (form_data, settlement_data, status) and every
 *      settlement (amounts, data, applied 日当);
 *   2. make every kind of change the sheet lists, all at once:
 *        ①       a dated 日当 change for every user
 *        ② Case 1 a new 通勤ルール version (上限額 +5,000, every band +1,000)
 *        ② Case 2 every user moved to a different 勤務地
 *        ② Case 3 every office address changed, plus a new office
 *   3. assert the fingerprints are identical — no cascade, trigger or job rewrote them;
 *   4. assert a NEW calculation does see the new rules (the change took effect, it just
 *      did not touch history).
 *
 * The code side of the same guarantee — no route outside the applicant's own submit
 * paths writes that data — is src/routes/dataWritePaths.test.ts.
 *
 * Expects migrations 140–142 to be applied.
 */
import assert from 'node:assert/strict';
import { pool } from '../src/config/db';
import { buildComputeContext } from '../src/services/computeContext';

const FINGERPRINT = `
  SELECT
    (SELECT md5(COALESCE(string_agg(md5(id::text || COALESCE(form_data::text,'') || COALESCE(settlement_data::text,'') || status), ',' ORDER BY id), ''))
       FROM applications) AS apps,
    (SELECT md5(COALESCE(string_agg(md5(application_id::text || COALESCE(actual_amount::text,'') || COALESCE(expected_amount::text,'')
                                        || COALESCE(settlement_data::text,'') || COALESCE(daily_rate_applied::text,'')), ',' ORDER BY application_id), ''))
       FROM settlements) AS settlements,
    (SELECT count(*)::int FROM applications) AS n_apps`;

async function main(): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const before = (await c.query(FINGERPRINT)).rows[0];
    const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

    /* A user with a 勤務地 that has bands, and the rules they get today. */
    const probe = (await c.query(`SELECT u.id FROM users u
       WHERE u.work_location_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM commute_allowance_bands b WHERE b.location_id = u.work_location_id)
       LIMIT 1`)).rows[0];
    /* departure_date: 日当 is priced by the trip's date, so the probe needs one. */
    const commuteData = { change_date: today, departure_date: today, old_mode: 'TRAIN', new_mode: 'DRIVE', new_distance: 12 };
    const ctxBefore = probe ? await buildComputeContext(c, probe.id, commuteData) : null;

    /* ①  日当: 2,200円 from today for everyone. */
    await c.query(`INSERT INTO user_daily_rates (user_id, effective_from, amount)
                   SELECT id, $1::date, 2200 FROM users ON CONFLICT DO NOTHING`, [today]);

    /* ② Case 1  new rules from today: 上限額 +5,000, every band +1,000. */
    const base = (await c.query(`SELECT id FROM commute_rule_versions WHERE effective_from <= $1::date
                                  ORDER BY effective_from DESC LIMIT 1`, [today])).rows[0].id;
    const nv = (await c.query(`INSERT INTO commute_rule_versions (effective_from) VALUES ($1::date)
                                ON CONFLICT (effective_from) DO UPDATE SET effective_from = EXCLUDED.effective_from
                                RETURNING id`, [today])).rows[0].id;
    if (nv !== base) {
      await c.query(`INSERT INTO commute_rule_caps (version_id, location_id, cap_yen)
                     SELECT $1, location_id, cap_yen + 5000 FROM commute_rule_caps WHERE version_id = $2`, [nv, base]);
      await c.query(`INSERT INTO commute_allowance_bands (version_id, location_id, min_km, max_km, amount_yen)
                     SELECT $1, location_id, min_km, max_km, amount_yen + 1000 FROM commute_allowance_bands WHERE version_id = $2`, [nv, base]);
    } else {
      await c.query(`UPDATE commute_rule_caps SET cap_yen = cap_yen + 5000 WHERE version_id = $1`, [nv]);
      await c.query(`UPDATE commute_allowance_bands SET amount_yen = amount_yen + 1000 WHERE version_id = $1`, [nv]);
    }

    /* ② Case 3  every office address changes, and a new office is added. */
    await c.query(`UPDATE work_locations SET office_address = COALESCE(office_address, '') || '（移転テスト）'`);
    const newLoc = (await c.query(`INSERT INTO work_locations (code, name, office_address, cap_yen, sort_order)
                                    VALUES ('LOC_INTEGRITY', '整合性テスト拠点', '東京都千代田区丸の内1-1', 30000, 999)
                                    RETURNING id`)).rows[0].id;
    /* Same as the admin route: a new place gets its cap in every rule version. */
    await c.query(`INSERT INTO commute_rule_caps (version_id, location_id, cap_yen)
                   SELECT id, $1, 30000 FROM commute_rule_versions`, [newLoc]);

    /* ② Case 2  every user moves 拠点 (the new office). */
    await c.query(`UPDATE users SET work_location_id = $1`, [newLoc]);

    const after = (await c.query(FINGERPRINT)).rows[0];
    assert.equal(after.n_apps, before.n_apps, 'no application appeared or disappeared');
    assert.equal(after.apps, before.apps, 'stored form_data / settlement_data / status changed');
    assert.equal(after.settlements, before.settlements, 'stored settlement amounts / 日当 changed');
    console.log(`✓ ${before.n_apps} applications and all settlements unchanged after ① ② Case 1–3 changes`);

    /* The changes DID take effect for new calculations — just not for history. */
    if (probe && ctxBefore) {
      const ctxAfter = await buildComputeContext(c, probe.id, commuteData);
      assert.notEqual(ctxAfter._daily_rate, undefined);
      assert.equal(ctxAfter._daily_rate, 2200, '① new 日当 applies to new calculations');
      assert.equal(ctxAfter._commute_cap, 30000, '② Case 2 new 拠点 cap applies to new calculations');
      console.log(`✓ new calculations use the new rules (日当 ${ctxBefore._daily_rate}→${ctxAfter._daily_rate}, `
        + `上限額 ${ctxBefore._commute_cap}→${ctxAfter._commute_cap})`);
    }
  } finally {
    await c.query('ROLLBACK');
    c.release();
    await pool.end();
  }
  console.log('check-submitted-integrity: all checks passed (rolled back — nothing was kept)');
}

main().catch((e) => { console.error('✗', e.message); process.exit(1); });
