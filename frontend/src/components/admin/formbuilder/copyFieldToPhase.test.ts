/**
 * Runnable check for 他フェーズへコピー:
 *   npx tsx src/components/admin/formbuilder/copyFieldToPhase.test.ts
 */
import assert from 'node:assert/strict';
import { copyFieldToPhase } from './copyFieldToPhase';
import type { FormField } from './types';

const f = (name: string, extra: Partial<FormField> = {}): FormField =>
  ({ name, label: name, type: 'text', ...extra });

/* Free name → same name, no copy_from needed; row_role gets its ringi counterpart. */
{
  const { field, removed } = copyFieldToPhase(f('subject', { row_role: 'subject' }), [], 'settlement');
  assert.equal(field.name, 'subject');
  assert.equal(field.copy_from, undefined);
  assert.equal(field.row_compare_with, 'subject');
  assert.deepEqual(removed, []);
}

/* Taken name → suffix + copy_from back to the ringi field. */
{
  const { field } = copyFieldToPhase(f('dest'), [f('dest')], 'settlement');
  assert.equal(field.name, 'dest_2');
  assert.equal(field.copy_from, 'dest');
}

/* To 稟議: settlement-only props go. */
{
  const { field } = copyFieldToPhase(f('x', { copy_from: 'y', row_compare_with: 'y' }), [], 'ringi');
  assert.equal(field.copy_from, undefined);
  assert.equal(field.row_compare_with, undefined);
}

/* Dangling condition / formula / ref dropped; ones that resolve, kept. */
{
  const src = f('total', {
    type: 'number', computed: true, formula: 'nights * _daily_rate',
    conditional_on: { field: 'has_hotel', equals: 'yes' }, count_field: 'people',
  });
  const { field, removed } = copyFieldToPhase(src, [f('people')], 'settlement');
  assert.equal(field.formula, undefined, 'nights missing → formula dropped');
  assert.equal(field.computed, undefined);
  assert.equal(field.conditional_on, undefined);
  assert.equal(field.count_field, 'people', 'present in target → kept');
  assert.equal(removed.length, 2);

  const ok = copyFieldToPhase(src, [f('nights'), f('has_hotel'), f('people')], 'settlement');
  assert.equal(ok.field.formula, 'nights * _daily_rate', '_context vars are not field refs');
  assert.deepEqual(ok.removed, []);
}

/* Refs to the group's own children resolve; one amount_field per schema. */
{
  const grp = f('items', { type: 'repeat_group', fields: [
    f('qty', { type: 'number' }), f('amt', { type: 'number', formula: 'qty * 2', amount_field: true }),
  ] });
  const { field, removed } = copyFieldToPhase(grp, [f('head', { amount_field: true })], 'settlement');
  assert.equal(field.fields![1].formula, 'qty * 2');
  assert.equal(field.fields![1].amount_field, undefined);
  assert.deepEqual(removed, ['amt: 金額項目']);
}

console.log('copyFieldToPhase: ok');
