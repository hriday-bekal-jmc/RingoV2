/**
 * Self-check: 領収書番号 (pure parts of services/receiptNumbers.ts).
 * Run: npx tsx src/services/receiptNumbers.test.ts   (exits non-zero on failure)
 */
import assert from 'node:assert/strict';
import { formatReceiptNo, autoNumberValue, receiptFileIds, numberedColumns, type NumberField } from './receiptNumbers';

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const C = '33333333-3333-3333-3333-333333333333';

assert.equal(formatReceiptNo('RC-2026-000041', 1), 'RC-2026-000041-001');
assert.equal(formatReceiptNo('RC-2026-000041', 12), 'RC-2026-000041-012');

const prefixed: NumberField = { name: 'receipt_number', type: 'text', auto_number: true, auto_number_locked: true, auto_number_prefix: 'application' };
assert.equal(autoNumberValue(prefixed, 'RC-1', 3), 'RC-1-003', '申請番号つき');
assert.equal(autoNumberValue({ name: 'n', type: 'text', auto_number: true }, 'RC-1', 3), '003', 'text → 003');
assert.equal(autoNumberValue({ name: 'n', type: 'number', auto_number: true }, 'RC-1', 3), 3, 'number → 3');

/* Files: only marked fields, groups opened, repeat rows walked, entries[], each once, in order. */
const fields: NumberField[] = [
  { name: 'g', type: 'field_group', fields: [{ name: 'quote', type: 'file' }] },            // not a receipt
  { name: 'receipts', type: 'file', receipt_number: true },
  { name: 'rows', type: 'repeat_group', fields: [{ name: 'receipt_file', type: 'ai_file_reader', receipt_number: true }] },
  { name: 'receipt', type: 'file', entry_field: true, receipt_number: true },               // 交通費精算
];
const data = {
  quote: `/api/files/${C}`,
  receipts: `/api/files/${A},/api/files/${B}`,
  rows: [{ id: 'r1', receipt_file: `/api/files/${B}` }, { id: 'r2', receipt_file: `/api/files/${C}` }],
  entries: [{ receipt: `/api/files/${A}` }],
};
assert.deepEqual(receiptFileIds(fields, data), [A, B, C], 'order kept, duplicates once, unmarked quote ignored until seen in a marked field');
assert.deepEqual(receiptFileIds(fields, { quote: `/api/files/${C}` }), [], 'unmarked field only → nothing');
assert.deepEqual(receiptFileIds(undefined, data), []);

/* Numbered columns: locked or 申請番号-prefixed only; plain editable 自動採番 is left to the browser. */
const cols = numberedColumns([
  { name: 'receipts', type: 'repeat_group', fields: [prefixed, { name: 'amount', type: 'number' }] },
  { name: 'g', type: 'field_group', fields: [
    { name: 'mileage', type: 'repeat_group', fields: [{ name: 'row_no', type: 'text', auto_number: true }] },
  ] },
]);
assert.deepEqual(cols.map((c) => `${c.group.name}.${c.col.name}`), ['receipts.receipt_number'], 'editable 自動採番 untouched');

console.log('receiptNumbers: all checks passed');
