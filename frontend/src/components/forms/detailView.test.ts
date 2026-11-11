/**
 * Runnable check for the 表形式 view model:
 *   npx tsx src/components/forms/detailView.test.ts
 *
 * The load-bearing rule is PARITY: table mode must show exactly the fields the normal view shows.
 * A view that quietly drops a field is a correctness bug — an approver would sign off on a record
 * whose contents they were never shown.
 */
import {
  buildDetailView, visibleFieldNames, tableViewMode, offersTableView, defaultViewMode, viewPrefKey,
} from './detailView';
import { showOnDetail, conditionMet } from './fieldVisibility';

/* Local, so this file needs no node types and stays inside the app's own typecheck. */
const assert = {
  equal(a: unknown, b: unknown, msg = '') {
    if (a !== b) throw new Error(`${msg}\n  actual:   ${a}\n  expected: ${b}`);
  },
  deepEqual(a: unknown, b: unknown, msg = '') {
    const [x, y] = [JSON.stringify(a), JSON.stringify(b)];
    if (x !== y) throw new Error(`${msg}\n  actual:   ${x}\n  expected: ${y}`);
  },
  ok(v: unknown, msg = 'expected truthy') { if (!v) throw new Error(msg); },
};

// 事務所閉鎖時・早出・作業延長, near enough to the real schema.
const SCHEMA = [
  { name: 'subject', label: '件名', type: 'text' },
  {
    name: 'work_entries', label: '作業予定', type: 'repeat_group', display_mode: 'table',
    fields: [
      { name: 'work_date', label: '日付', type: 'date' },
      { name: 'start_time', label: '開始時間', type: 'time' },
      { name: 'compensatory_leave', label: '代休', type: 'select' },
      { name: 'compensatory_leave_date', label: '代休取得予定日', type: 'date',
        conditional_on: { field: 'compensatory_leave', equals: 'yes' } },
    ],
  },
  { name: 'attachment', label: '添付ファイル', type: 'file' },
];

const DATA = {
  subject: '8月度 早出申請',
  work_entries: [{ work_date: '2026-08-08', start_time: '09:00', compensatory_leave: 'yes', compensatory_leave_date: '2026-08-10' }],
  attachment: null,
};

// ── block shape ──────────────────────────────────────────────────────────────
{
  const blocks = buildDetailView(SCHEMA, DATA);
  // 件名 becomes a 項目/内容 table; the repeat group is its own row table. Schema ORDER is kept —
  // regrouping all the tables together would break the reading order the admin designed.
  assert.deepEqual(blocks.map((b) => b.kind), ['table', 'repeat'], 'one field block, then the group');
  assert.deepEqual(blocks[0].fields.map((f: any) => f.name), ['subject']);
  assert.equal(blocks[1].title, '作業予定');
  // 添付ファイル is null, so neither view shows it — same rule as the field view.
  assert.ok(!visibleFieldNames(SCHEMA, DATA).includes('attachment'), 'empty fields stay hidden');
}

// ── PARITY: the two views agree on what is visible ───────────────────────────
{
  const fieldViewNames = (schema: any[], data: any): string[] => {
    // What DetailFieldGrid renders: flattened leaves passing showOnDetail.
    const out: string[] = [];
    const walk = (fs: any[]) => fs.forEach((f) => {
      if (f.type === 'field_group') return walk(f.fields ?? []);
      if (showOnDetail(f, data)) out.push(f.name);
    });
    walk(schema);
    return out;
  };

  for (const data of [
    DATA,
    { ...DATA, subject: '' },                       // empty text drops out of both
    { ...DATA, attachment: 'x' },                   // filled file appears in both
    { subject: 'only a subject', work_entries: [] },// empty group drops out of both
  ]) {
    assert.deepEqual(
      visibleFieldNames(SCHEMA, data).sort(),
      fieldViewNames(SCHEMA, data).sort(),
      `table and field views must show the same fields for ${JSON.stringify(data).slice(0, 60)}`,
    );
  }
}

// ── field_group children join the surrounding table, they do not fragment it ──
{
  const grouped = [
    { name: 'a', label: 'A', type: 'text' },
    { name: 'g', label: 'グループ', type: 'field_group', fields: [
      { name: 'b', label: 'B', type: 'text' },
      { name: 'c', label: 'C', type: 'text' },
    ] },
    { name: 'd', label: 'D', type: 'text' },
  ];
  const blocks = buildDetailView(grouped, { a: '1', b: '2', c: '3', d: '4' });
  assert.equal(blocks.length, 1, 'one continuous table, not three');
  assert.deepEqual(blocks[0].fields.map((f: any) => f.name), ['a', 'b', 'c', 'd']);
}

// ── a repeat group splits the run, and the fields after it keep their own block ──
{
  const schema = [
    { name: 'a', label: 'A', type: 'text' },
    { name: 'rows', label: '明細', type: 'repeat_group', fields: [{ name: 'x', label: 'X', type: 'text' }] },
    { name: 'z', label: 'Z', type: 'text' },
  ];
  const blocks = buildDetailView(schema, { a: '1', rows: [{ x: '2' }], z: '3' });
  assert.deepEqual(blocks.map((b) => b.kind), ['table', 'repeat', 'table']);
  assert.deepEqual(blocks[2].fields.map((f: any) => f.name), ['z']);
}

// ── the admin setting ────────────────────────────────────────────────────────
assert.equal(tableViewMode({ fields: [] }), 'off', 'a schema with no setting offers nothing');
assert.equal(tableViewMode({ view: { table: 'default' } }), 'default');
assert.equal(tableViewMode({ view: { table: 'nonsense' } }), 'off', 'unknown values fail safe to off');
assert.equal(tableViewMode(null), 'off', 'a missing schema must not throw');
assert.equal(offersTableView({ view: { table: 'optional' } }), true);
assert.equal(offersTableView({ view: { table: 'off' } }), false);
assert.equal(defaultViewMode({ view: { table: 'default' } }), 'table');
assert.equal(defaultViewMode({ view: { table: 'optional' } }), 'fields', 'optional opens as fields');

// The preference is per form, so one form's choice says nothing about another's.
assert.ok(viewPrefKey('OFFICE_OVERTIME') !== viewPrefKey('EXPENSE_CLAIM'));

// ── conditional children inside a repeat row ─────────────────────────────────
// A row's condition is answered by THAT ROW. DynamicForm only watches top-level fields, so the
// repeat group rendered every child regardless and 代休取得予定日 appeared on 代休=無 rows.
// This pins the rule the input, the card view and the table column filter all share.
{
  const cond = { field: 'compensatory_leave', equals: 'yes' };
  const yes = { compensatory_leave: 'yes', compensatory_leave_date: '2026-08-10' };
  const no  = { compensatory_leave: 'none' };

  assert.equal(conditionMet(cond, yes), true,  '代休=有 の行では表示');
  assert.equal(conditionMet(cond, no),  false, '代休=無 の行では非表示');
  // The row is the scope: a sibling row saying 有 must not reveal the field on a 無 row.
  assert.equal(conditionMet(cond, {}), false, 'an unanswered row shows nothing');

  // A table column is shared, so it survives when ANY row needs it — dropping it per row is not
  // something a table can express, and dropping it entirely would hide the rows that do have it.
  const rows = [no, yes];
  assert.equal(rows.some((r) => conditionMet(cond, r)), true, 'column kept when one row uses it');
  assert.equal([no].some((r) => conditionMet(cond, r)), false, 'column dropped when no row does');
}

// A row validator must ask the same question. Requiring a child the row does not show is a
// submit nobody can satisfy — 代休=無 demanded 代休取得予定日 and the form could not be sent.
{
  const children = [
    { name: 'compensatory_leave', required: true },
    { name: 'compensatory_leave_date', required: true,
      conditional_on: { field: 'compensatory_leave', equals: 'yes' } },
  ];
  const visible = (row: Record<string, unknown>) =>
    children.filter((c) => !c.conditional_on || conditionMet(c.conditional_on, row)).map((c) => c.name);

  assert.deepEqual(visible({ compensatory_leave: 'none' }), ['compensatory_leave'],
    '代休=無: only 代休 is required, so the row can be submitted empty of a date');
  assert.deepEqual(visible({ compensatory_leave: 'yes' }),
    ['compensatory_leave', 'compensatory_leave_date'],
    '代休=有: the date becomes required, so comp leave cannot be claimed without a date');
}

console.log('detailView: all checks passed');

// 出張精算: 実費交通費明細 is shown when 実際の交通手段 (a multi-select checkbox) is ANY of the
// listed modes. Two ticked modes hid the 明細 on every read view — only the 合計 was left.
{
  const cond = { field: 'transport_mode', equals: ['shinkansen', 'train', 'bus', 'car'] };
  assert.equal(conditionMet(cond, { transport_mode: ['car', 'bus', 'train'] }), true, 'multi-select: any allowed value shows it');
  assert.equal(conditionMet(cond, { transport_mode: ['shinkansen'] }), true, 'single ticked value');
  assert.equal(conditionMet(cond, { transport_mode: ['walk'] }), false, 'no allowed value → hidden');
  assert.equal(conditionMet(cond, { transport_mode: [] }), false, 'nothing ticked → hidden');
  assert.equal(conditionMet({ field: 'kind', equals: 'yes' }, { kind: ['no', 'yes'] }), true, 'scalar rule vs multi answer');
  console.log('conditionMet multi-select: ok');
}
