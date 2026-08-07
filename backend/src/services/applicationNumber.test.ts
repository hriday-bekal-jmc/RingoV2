/**
 * Allocator check — runs against the real database inside a transaction that always rolls
 * back, so it needs no fixtures and leaves nothing behind.
 *
 *   npx tsx src/services/applicationNumber.test.ts
 *
 * Covers the two failures that caused a production outage:
 *   1. a form with no prefix must fail LOUDLY (400), not fall back to a shared default
 *   2. a counter sitting behind the numbers already issued must not re-mint an existing one
 */
import 'dotenv/config';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { ensureApplicationNumber, nextApplicationNumber } from './applicationNumber';

const YEAR = new Date().getFullYear();
const pool = new Pool();

async function main(): Promise<void> {
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const pattern = await client.query('SELECT id FROM workflow_patterns ORDER BY id LIMIT 1');
    const user = await client.query('SELECT id FROM users ORDER BY created_at LIMIT 1');
    const patternId = pattern.rows[0].id;
    const userId = user.rows[0].id;

    const mkTemplate = async (code: string, prefix: string | null): Promise<string> => {
      const r = await client.query(
        `INSERT INTO form_templates (pattern_id, code, title, title_ja, schema_definition, app_number_prefix, app_number_digits)
         VALUES ($1, $2, $2, $2, '{"fields":[]}'::jsonb, $3, 6) RETURNING id`,
        [patternId, code, prefix],
      );
      return r.rows[0].id as string;
    };
    const mkApp = async (templateId: string, number: string | null): Promise<string> => {
      const r = await client.query(
        `INSERT INTO applications (applicant_id, template_id, form_data, status, application_number)
         VALUES ($1, $2, '{}'::jsonb, 'DRAFT', $3) RETURNING id`,
        [userId, templateId, number],
      );
      return r.rows[0].id as string;
    };

    // ensureApplicationNumber is the real submit-path entry point: it PERSISTS the number,
    // so using it here is what actually exercises the unique constraint.
    const minted: string[] = [];
    const mint = async (appId: string): Promise<string> => {
      const n = await ensureApplicationNumber(client, appId);
      minted.push(n);
      return n;
    };

    // ── 1. a fresh prefix starts at 1, and the counter advances ──────────────
    const tA = await mkTemplate('ZZ_TEST_A', 'ZZA');
    const a1 = await mkApp(tA, null);
    const a2 = await mkApp(tA, null);
    assert.equal(await mint(a1), `ZZA-${YEAR}-000001`);
    assert.equal(await mint(a2), `ZZA-${YEAR}-000002`);

    // ── 2. already numbered = no new number (idempotent, no counter burn) ────
    assert.equal(await ensureApplicationNumber(client, a1), `ZZA-${YEAR}-000001`);

    // ── 3. counter BEHIND the numbers already issued must skip past them ─────
    // The wedged state a rolled-back submit leaves behind: last_seq stays low while the
    // number it tried to claim already exists. A naive +1 re-mints it forever.
    const tB = await mkTemplate('ZZ_TEST_B', 'ZZB');
    await mkApp(tB, `ZZB-${YEAR}-000009`);
    await client.query(
      `INSERT INTO application_number_sequences (template_id, year, prefix, last_seq)
       VALUES ($1, $2, 'ZZB', 1)
       ON CONFLICT (template_id, year, prefix) DO UPDATE SET last_seq = 1`,
      [tB, YEAR],
    );
    const b1 = await mkApp(tB, null);
    assert.equal(
      await mint(b1), `ZZB-${YEAR}-000010`,
      'must continue past the highest issued number, not re-mint 000002',
    );

    // ── 4. two forms sharing a prefix still cannot collide ───────────────────
    // Belt and braces BENEATH the unique index: the allocator reads the numbers actually
    // issued, not just its own per-template counter. This is the exact production failure.
    //
    // Migration 093 makes a shared prefix impossible to create, so the index has to come off
    // to stage the scenario at all — which is the point: this asserts the layer that still
    // holds if the index is ever missing (an un-migrated database, a restored dump). Dropped
    // inside the transaction, so the ROLLBACK puts it back.
    await client.query('DROP INDEX IF EXISTS uq_form_templates_app_number_prefix');
    const tC = await mkTemplate('ZZ_TEST_C', 'ZZC_TMP');
    await client.query(`UPDATE form_templates SET app_number_prefix = 'ZZB' WHERE id = $1`, [tC]);
    const c1 = await mkApp(tC, null);
    assert.equal(
      await mint(c1), `ZZB-${YEAR}-000011`,
      'a second form on the same prefix must not restart at 000001',
    );

    assert.equal(new Set(minted).size, minted.length, `duplicate minted: ${minted.join(', ')}`);

    // ── 5. no prefix = loud, actionable failure (never a shared fallback) ────
    // The column is NOT NULL (migration 031), so in practice "no prefix" is the empty
    // string — which is exactly what the sanitiser produces from junk input.
    const tD = await mkTemplate('ZZ_TEST_D', '');
    const d1 = await mkApp(tD, null);
    await assert.rejects(
      () => nextApplicationNumber(client, d1),
      (e: Error & { status?: number }) => {
        assert.equal(e.status, 400, 'must be a 400, not an unexpected 500');
        assert.match(e.message, /プレフィックス/);
        assert.match(e.message, /ZZ_TEST_D/, 'must name the offending form');
        return true;
      },
    );

    // Blank string is the same as missing — the sanitiser can produce ''.
    await client.query(`UPDATE form_templates SET app_number_prefix = '  ' WHERE id = $1`, [tD]);
    await assert.rejects(() => nextApplicationNumber(client, d1), /プレフィックス/);

    console.log('applicationNumber: all checks passed');
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error('FAILED:', e);
  process.exit(1);
});
