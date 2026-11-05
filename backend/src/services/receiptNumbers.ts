/**
 * 領収書番号 — 「申請番号-001」, assigned by the server and never changed (migration 143).
 *
 * Two things get a number:
 *   · each receipt FILE in a field marked `receipt_number` (any form: 接待交際費,
 *     立替精算, 交通費精算, 定期領収 …) — keyed by the uploaded file's id;
 *   · each ROW of a repeat group whose 自動採番 column is `auto_number_locked`
 *     (レクリエーション費's 領収書番号) — keyed by the row's id, and the value is written
 *     into the row.
 *
 * The record is `receipt_numbers` (application, kind, key) → seq. A number, once given,
 * is never reassigned or reused: deleting a receipt leaves a gap, reordering changes
 * nothing, and whatever the browser posts for a locked column is overwritten. The
 * visible number is `${application_number}-${seq padded to 3}`.
 *
 * Runs inside the submit / resubmit / 精算 transaction, AFTER the data is written and the
 * 申請番号 exists (a draft has none; it is numbered on its first 提出). Not a route, so
 * the dataWritePaths guard does not list it — it is only ever called from those paths.
 */
import type pg from 'pg';

export interface NumberField {
  name: string;
  type: string;
  fields?: NumberField[];
  entry_field?: boolean;
  receipt_number?: boolean;
  auto_number?: boolean;
  auto_number_locked?: boolean;
  auto_number_prefix?: string;
}

const FILE_ID = /\/api\/files\/([0-9a-f-]{36})/gi;

export const formatReceiptNo = (applicationNumber: string, seq: number): string =>
  `${applicationNumber}-${String(seq).padStart(3, '0')}`;

/** The 自動採番 value for a seq: 申請番号-001 / 001 / 1. */
export function autoNumberValue(col: NumberField, applicationNumber: string, seq: number): string | number {
  if (col.auto_number_prefix === 'application') return formatReceiptNo(applicationNumber, seq);
  return col.type === 'number' ? seq : String(seq).padStart(3, '0');
}

const idsIn = (v: unknown): string[] =>
  [...JSON.stringify(v ?? '').matchAll(FILE_ID)].map((m) => m[1].toLowerCase());

/**
 * Receipt file ids in form order (field groups opened, repeat rows walked, and the
 * 交通費精算 `entries[]` shape), each once.
 */
export function receiptFileIds(fields: NumberField[] | undefined, data: Record<string, unknown> | null | undefined): string[] {
  if (!fields || !data) return [];
  const out: string[] = [];
  const walk = (fs: NumberField[], obj: Record<string, unknown>) => {
    for (const f of fs) {
      if (f.type === 'field_group') { walk(f.fields ?? [], obj); continue; }
      if (f.type === 'repeat_group') {
        const rows = obj[f.name];
        if (Array.isArray(rows)) for (const r of rows) if (r && typeof r === 'object') walk(f.fields ?? [], r as Record<string, unknown>);
        continue;
      }
      if (f.receipt_number) out.push(...idsIn(obj[f.name]));
    }
  };
  walk(fields, data);
  /* Entry-renderer forms keep per-entry values in data.entries[] (交通費精算). */
  const entryReceipts = fields.filter((f) => f.entry_field && f.receipt_number);
  if (entryReceipts.length && Array.isArray(data.entries)) {
    for (const e of data.entries as Record<string, unknown>[]) {
      if (e && typeof e === 'object') for (const f of entryReceipts) out.push(...idsIn(e[f.name]));
    }
  }
  return [...new Set(out)];
}

/** Repeat groups (at any field_group depth) and their numbered 自動採番 columns. */
export function numberedColumns(fields: NumberField[] | undefined): { group: NumberField; col: NumberField }[] {
  const out: { group: NumberField; col: NumberField }[] = [];
  const walk = (fs: NumberField[]) => {
    for (const f of fs) {
      if (f.type === 'field_group') { walk(f.fields ?? []); continue; }
      if (f.type !== 'repeat_group') continue;
      for (const c of f.fields ?? []) {
        if (c.auto_number && (c.auto_number_locked || c.auto_number_prefix === 'application')) out.push({ group: f, col: c });
      }
    }
  };
  walk(fields ?? []);
  return out;
}

/** Stamp numbers for one application. No 申請番号 yet → nothing to do. */
export async function stampReceiptNumbers(client: pg.PoolClient, appId: string): Promise<void> {
  const r = await client.query(
    `SELECT a.application_number, a.form_data,
            COALESCE(a.settlement_data, s.settlement_data) AS settlement_data,
            a.settlement_data IS NOT NULL AS settle_on_app,
            COALESCE(v.schema_definition, t.schema_definition) AS sd,
            COALESCE(v.settlement_schema, t.settlement_schema) AS ss
       FROM applications a
       JOIN form_templates t ON t.id = a.template_id
       LEFT JOIN form_template_versions v ON v.id = a.template_version_id
       LEFT JOIN settlements s ON s.application_id = a.id
      WHERE a.id = $1
      FOR UPDATE OF a`,
    [appId],
  );
  const row = r.rows[0];
  const appNo = row?.application_number as string | null | undefined;
  if (!row || !appNo) return;

  const known = new Map<string, Map<string, number>>();
  const maxSeq = new Map<string, number>();
  for (const e of (await client.query(
    `SELECT kind, item_key, seq FROM receipt_numbers WHERE application_id = $1`, [appId])).rows) {
    if (!known.has(e.kind)) known.set(e.kind, new Map());
    known.get(e.kind)!.set(e.item_key, e.seq);
    maxSeq.set(e.kind, Math.max(maxSeq.get(e.kind) ?? 0, e.seq));
  }
  const seqFor = async (kind: string, key: string): Promise<number> => {
    const have = known.get(kind)?.get(key);
    if (have) return have;
    const next = (maxSeq.get(kind) ?? 0) + 1;
    await client.query(
      `INSERT INTO receipt_numbers (application_id, kind, item_key, seq) VALUES ($1, $2, $3, $4)`,
      [appId, kind, key, next]);
    if (!known.has(kind)) known.set(kind, new Map());
    known.get(kind)!.set(key, next);
    maxSeq.set(kind, next);
    return next;
  };

  /* Receipt files — both phases, form order, one sequence per application. */
  const sd = row.sd as { fields?: NumberField[] } | null;
  const ss = row.ss as { fields?: NumberField[] } | null;
  for (const id of [...receiptFileIds(sd?.fields, row.form_data), ...receiptFileIds(ss?.fields, row.settlement_data)]) {
    await seqFor('file', id);
  }

  /* Numbered row columns — written back into the stored data. */
  const phases: Array<{ phase: 'ringi' | 'settle'; schema: typeof sd; data: Record<string, unknown> | null }> = [
    { phase: 'ringi',  schema: sd, data: row.form_data },
    { phase: 'settle', schema: ss, data: row.settlement_data },
  ];
  for (const p of phases) {
    if (!p.data) continue;
    let changed = false;
    const data: Record<string, unknown> = { ...p.data };
    for (const { group, col } of numberedColumns(p.schema?.fields)) {
      const rows = data[group.name];
      if (!Array.isArray(rows)) continue;
      const kind = `${p.phase}:${group.name}.${col.name}`;
      const next: unknown[] = [];
      for (let i = 0; i < rows.length; i++) {
        const rowObj = rows[i];
        if (!rowObj || typeof rowObj !== 'object') { next.push(rowObj); continue; }
        const cur = rowObj as Record<string, unknown>;
        const empty = cur[col.name] == null || cur[col.name] === '';
        /* Unlocked + 申請番号 prefix: fill only empty cells, never overwrite a typed one. */
        if (!col.auto_number_locked && !empty) { next.push(cur); continue; }
        const key = typeof cur.id === 'string' && cur.id ? cur.id : `idx:${i}`;
        const value = autoNumberValue(col, appNo, await seqFor(kind, key));
        if (cur[col.name] !== value) { changed = true; next.push({ ...cur, [col.name]: value }); }
        else next.push(cur);
      }
      data[group.name] = next;
    }
    if (!changed) continue;
    if (p.phase === 'ringi') {
      await client.query(`UPDATE applications SET form_data = $2::jsonb WHERE id = $1`, [appId, JSON.stringify(data)]);
    } else {
      if (row.settle_on_app) {
        await client.query(`UPDATE applications SET settlement_data = $2::jsonb WHERE id = $1`, [appId, JSON.stringify(data)]);
      }
      await client.query(`UPDATE settlements SET settlement_data = $2::jsonb WHERE application_id = $1`, [appId, JSON.stringify(data)]);
    }
  }
}

/** Receipt numbers for files, for display (detail page, PDF 添付ファイル一覧). */
export async function receiptNumbersForFiles(
  db: { query: pg.PoolClient['query'] } | pg.PoolClient, appId: string, applicationNumber: string | null,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!applicationNumber) return out;
  const r = await db.query(
    `SELECT item_key, seq FROM receipt_numbers WHERE application_id = $1 AND kind = 'file'`, [appId]);
  for (const e of r.rows as { item_key: string; seq: number }[]) out.set(e.item_key, formatReceiptNo(applicationNumber, e.seq));
  return out;
}
