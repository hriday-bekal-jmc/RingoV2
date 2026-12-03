/**
 * Make LOCAL forms match PROD — dev-only, writes to the DB in backend/.env.
 *
 *   1. On prod (SSM, sudo su), export every form's active version (read-only):
 *        cd /home/ubuntu/Ringo/backend && node scripts/export-forms.cjs   → prints base64
 *      (or the inline export block from the 2026-12-03 session — same output)
 *   2. Save the decoded JSON locally, then:
 *        npx tsx scripts/import-prod-forms.ts <prod_forms.json>          (dry run: plan only)
 *        npx tsx scripts/import-prod-forms.ts <prod_forms.json> --apply  (commit)
 *
 * Per prod form (matched by code):
 *   - local exists  → template columns + canonical schema set to prod's; if the active local
 *                     version differs, a NEW active version is added with prod's schemas.
 *                     Old versions stay, so local applications locked to them still open.
 *   - local missing → created with prod's id and one active version.
 * Local-only forms are left alone. pattern_id is copied only if that pattern exists locally.
 * ponytail: form_template_patterns (allowed route patterns) is not synced; add when needed.
 */
import 'dotenv/config';
import fs from 'fs';
import { Client } from 'pg';

type Json = Record<string, unknown> | null;
interface ProdForm { template: Record<string, unknown>; schema_definition: Json; settlement_schema: Json }

const COLS = ['title', 'title_ja', 'description_ja', 'description_en', 'is_active', 'component_type',
  'icon', 'gradient', 'icon_tone', 'app_number_prefix', 'app_number_digits', 'is_protected'] as const;

async function main() {
  const [file, flag] = process.argv.slice(2);
  if (!file) throw new Error('usage: import-prod-forms.ts <prod_forms.json> [--apply]');
  const apply = flag === '--apply';
  const forms = (JSON.parse(fs.readFileSync(file, 'utf8')) as { forms: ProdForm[] }).forms;

  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  const patterns = new Set((await c.query('SELECT id FROM workflow_patterns')).rows.map((r) => r.id));
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const log: string[] = [];

  await c.query('BEGIN');
  try {
    /* app_number_prefix is UNIQUE and prod can swap prefixes between forms (ET moved from
       立替 to 接待交際費). Park every synced form on a temporary prefix first, and move a
       local-only form that holds a prefix prod uses to `<prefix>_L`. */
    const prodCodes = forms.map((p) => String(p.template.code));
    const prodPrefixes = forms.map((p) => String(p.template.app_number_prefix));
    await c.query(`UPDATE form_templates SET app_number_prefix = '~' || substr(md5(code), 1, 8) WHERE code = ANY($1)`, [prodCodes]);
    const moved = await c.query(
      `UPDATE form_templates SET app_number_prefix = left(app_number_prefix, 8) || '_L'
        WHERE NOT (code = ANY($1)) AND app_number_prefix = ANY($2) RETURNING code, app_number_prefix`, [prodCodes, prodPrefixes]);
    for (const m of moved.rows) log.push(`moved local-only ${m.code} prefix → ${m.app_number_prefix}`);

    for (const p of forms) {
      const t = p.template;
      const code = String(t.code);
      const skip = async (why: string) => {
        await c.query('UPDATE form_templates SET app_number_prefix = $2 WHERE code = $1', [code, t.app_number_prefix]);
        log.push(`skip  ${code}: ${why}`);
      };
      if (!p.schema_definition) { await skip('no active version on prod'); continue; }
      const local = (await c.query(
        `SELECT t.id, t.pattern_id, v.schema_definition, v.settlement_schema
           FROM form_templates t LEFT JOIN form_template_versions v ON v.template_id = t.id AND v.is_active
          WHERE t.code = $1`, [code])).rows[0];
      const pattern = patterns.has(t.pattern_id) ? t.pattern_id : (local?.pattern_id ?? null);
      if (pattern == null) { await skip(`pattern ${t.pattern_id} missing locally`); continue; }

      if (!local) {
        await c.query(
          `INSERT INTO form_templates (id, code, pattern_id, schema_definition, settlement_schema, ${COLS.join(', ')})
           VALUES ($1, $2, $3, $4, $5, ${COLS.map((_, i) => `$${i + 6}`).join(', ')})`,
          [t.id, code, pattern, p.schema_definition, p.settlement_schema, ...COLS.map((k) => t[k] ?? null)]);
        await c.query(
          `INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
           VALUES ($1, 1, $2, $3, TRUE, 'prod sync')`, [t.id, p.schema_definition, p.settlement_schema]);
        log.push(`NEW   ${code} ${t.title_ja}`);
        continue;
      }

      await c.query(
        `UPDATE form_templates SET pattern_id = $2, schema_definition = $3, settlement_schema = $4,
                ${COLS.map((k, i) => `${k} = $${i + 5}`).join(', ')}, updated_at = NOW()
          WHERE id = $1`,
        [local.id, pattern, p.schema_definition, p.settlement_schema, ...COLS.map((k) => t[k] ?? null)]);
      if (same(local.schema_definition, p.schema_definition) && same(local.settlement_schema, p.settlement_schema)) {
        log.push(`same  ${code}`);
        continue;
      }
      await c.query('UPDATE form_template_versions SET is_active = FALSE WHERE template_id = $1', [local.id]);
      await c.query(
        `INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
         SELECT $1, COALESCE(MAX(version_number), 0) + 1, $2, $3, TRUE, 'prod sync'
           FROM form_template_versions WHERE template_id = $1`,
        [local.id, p.schema_definition, p.settlement_schema]);
      log.push(`SYNC  ${code} ${t.title_ja} → new active version`);
    }
    await c.query(apply ? 'COMMIT' : 'ROLLBACK');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    await c.end();
  }
  console.log(log.join('\n'));
  console.log(apply ? '\nAPPLIED.' : '\nDry run — nothing written. Re-run with --apply.');
  console.log('Clear the template caches afterwards: redis-cli DEL admin:ref:templates:v1 + templates:active:*');
}

main().catch((e) => { console.error(e.message); process.exit(1); });
