/**
 * Self-check: 申請済データが書き変らないか — WHO may write stored application data.
 * Run: npx tsx src/routes/dataWritePaths.test.ts   (exits non-zero on failure)
 *
 * テストが必要なケース asks, for every rate / rule / 拠点 / address change, whether data
 * already submitted stays as it was. It does, because values are computed only when the
 * APPLICANT writes (下書き・提出・再提出・精算) and stored — nothing recomputes on view,
 * approval, or an admin change. This test pins that: it scans every route file for SQL
 * that writes form_data / settlement_data / the settlement amounts, and fails if any
 * handler outside this list starts doing it.
 *
 * Adding a legitimate writer means adding it here, consciously. An admin action or a
 * read path appearing in the failure output is exactly the bug this guards against.
 */
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';

const ALLOWED = new Set([
  'applicationRoutes POST /draft',                    // create a 下書き
  'applicationRoutes PATCH /:id',                     // edit, DRAFT / RETURNED only
  'applicationRoutes POST /:id/submit',               // 提出
  'applicationRoutes POST /:id/resubmit',             // 差し戻し後の再提出
  'applicationRoutes POST /:id/start-settlement',     // 精算の提出
  'applicationRoutes POST /:id/resubmit-settlement',  // 精算の再提出
  'applicationRoutes POST /',                         // direct submit (交通費精算 等)
  'settlementRoutes POST /',                          // 精算 (legacy entry point)
]);

/* SQL assignments only — `col = $n` / `col = EXCLUDED.col` — wherever the column sits
   on its line (a multi-line SET puts it at the start). A JS `form_data = …` never has
   `$` or EXCLUDED right after the `=`, so code is not mistaken for SQL. */
const WRITE = /\b(?:form_data|settlement_data|actual_amount|expected_amount|daily_rate_applied)\s*=\s*(?:\$\d|EXCLUDED\.)|INSERT INTO\s+(?:applications|settlements)\b/;
const HANDLER = /^router\.(get|post|put|patch|delete)\(\s*['`]([^'`]+)['`]/;

function scan(dir: string): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) { found.push(...scan(p)); continue; }
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) continue;
    const name = path.basename(entry.name, '.ts');
    let handler = '(module level)';
    fs.readFileSync(p, 'utf8').split(/\r?\n/).forEach((line, i) => {
      const h = HANDLER.exec(line);
      if (h) handler = `${h[1].toUpperCase()} ${h[2]}`;
      if (WRITE.test(line)) found.push(`${name} ${handler}  (${path.relative(dir, p)}:${i + 1})`);
    });
  }
  return found;
}

const writes = scan(__dirname);
const unexpected = writes.filter((w) => !ALLOWED.has(w.replace(/\s+\(.*\)$/, '')));
assert.equal(unexpected.length, 0,
  `Stored application data is written outside the applicant's own submit paths:\n  ${unexpected.join('\n  ')}`);

/* The scan must actually be finding the known writers — a regex that matches nothing
   would pass vacuously. */
const seen = new Set(writes.map((w) => w.replace(/\s+\(.*\)$/, '')));
for (const a of ALLOWED) assert.ok(seen.has(a), `expected writer not found (scan broken?): ${a}`);

console.log(`dataWritePaths: ${writes.length} writes, all in the ${ALLOWED.size} applicant paths`);
