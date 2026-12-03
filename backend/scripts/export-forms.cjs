/* Read-only: print every form's active version as gzip+base64 (paste-sized).
   On prod:  cd /home/ubuntu/Ringo/backend && node scripts/export-forms.cjs
   Locally:  decode to JSON, then  npx tsx scripts/import-prod-forms.ts <file>   (see that file). */
require('dotenv').config();
const { Client } = require('pg');
const zlib = require('zlib');

(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  const r = await c.query(`
    SELECT to_jsonb(t) - 'schema_definition' - 'settlement_schema' AS template,
           v.schema_definition, v.settlement_schema,
           (SELECT count(*) FROM form_template_versions x WHERE x.template_id = t.id) AS version_count
      FROM form_templates t
      LEFT JOIN form_template_versions v ON v.template_id = t.id AND v.is_active
     ORDER BY t.code`);
  await c.end();
  const json = JSON.stringify({ exported_at: new Date().toISOString(), forms: r.rows });
  process.stdout.write(zlib.gzipSync(json).toString('base64') + '\n');
  console.error(`forms: ${r.rows.length} | json bytes: ${json.length}`);
})().catch((e) => { console.error(e.message); process.exit(1); });
