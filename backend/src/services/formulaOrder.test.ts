/**
 * Self-check: a formula may depend on another formula declared LATER.
 * Run: npx tsx src/services/formulaOrder.test.ts   (exits non-zero on failure)
 *
 * The formula pass used to run once, in schema order, so a field whose dependency
 * was computed further down read it as 0 — silently. 通勤変更届's 支給額 is the case
 * that surfaced it: it sits beside the day counts it divides by, but divides monthly
 * figures defined two groups later, so it stored 0 as the form's amount_field.
 *
 * Field order is the form builder's business. Dragging a field must not be able to
 * zero a money field, so evaluation runs to a fixed point instead.
 */
import assert from 'node:assert/strict';
import { applyComputedFormData } from './formValidation';

/* Deliberately declared in the WORST order: each formula depends on the next. */
const SCHEMA = {
  fields: [
    { name: 'payment_amount', type: 'number', computed: true, amount_field: true,
      formula: 'Math.ceil(old_monthly * days_before / Math.max(work_days, 1))'
             + ' + Math.ceil(new_monthly * days_after / Math.max(work_days, 1))' },
    { name: 'days_after',   type: 'number', computed: true, formula: 'Math.max(work_days - days_before, 0)' },
    { name: 'work_days',    type: 'number' },
    { name: 'days_before',  type: 'number' },
    { name: 'old_routes', type: 'repeat_group', fields: [
      { name: 'pass', type: 'number', sum_target: 'old_total_3m' } ] },
    { name: 'new_routes', type: 'repeat_group', fields: [
      { name: 'pass', type: 'number', sum_target: 'new_total_3m' } ] },
    { name: 'old_total_3m', type: 'number', computed: true },
    { name: 'new_total_3m', type: 'number', computed: true },
    { name: 'old_monthly',  type: 'number', computed: true, formula: 'Math.floor(old_total_3m / 3)' },
    { name: 'new_monthly',  type: 'number', computed: true, formula: 'Math.floor(new_total_3m / 3)' },
  ],
} as never;

function main(): void {
  /* The numbers printed on the 交通費変更申請書 spec sheet: 22 working days split
     3 / 19, old 3-month pass 35,980 and new 34,960. */
  const out = applyComputedFormData(SCHEMA, {
    work_days: 22, days_before: 3,
    old_routes: [{ pass: 35980 }],
    new_routes: [{ pass: 34960 }],
  });

  assert.equal(out.old_monthly, 11993, 'floor(35980/3) — the sheet says 11,993');
  assert.equal(out.new_monthly, 11653, 'floor(34960/3) — the sheet says 11,653');
  assert.equal(out.days_after,  19,    'the change date itself counts as AFTER');

  /* ceil on each half, as the spreadsheet does — the total may exceed one month
     by a yen or two, and that is the rule being paid today. */
  const expected = Math.ceil(11993 * 3 / 22) + Math.ceil(11653 * 19 / 22);
  assert.equal(out.payment_amount, expected, 'the chained formula must not read 0');
  assert.notEqual(out.payment_amount, 0, 'REGRESSION: single-pass evaluation is back');

  /* A half-filled form: work_days is hand-entered, so it passes through 0. NaN or
     Infinity here would be stored as the amount_field and shown to accounting. */
  const partial = applyComputedFormData(SCHEMA, {
    work_days: 0, days_before: 0,
    old_routes: [{ pass: 35980 }], new_routes: [{ pass: 34960 }],
  });
  assert.equal(partial.payment_amount, 0, 'divide-by-zero must yield 0, not NaN');
  assert.ok(Number.isFinite(partial.payment_amount as number));

  /* A cycle must terminate rather than hang. */
  const CYCLE = { fields: [
    { name: 'a', type: 'number', computed: true, formula: 'b + 1' },
    { name: 'b', type: 'number', computed: true, formula: 'a + 1' },
  ] } as never;
  const cyc = applyComputedFormData(CYCLE, {});
  assert.ok(Number.isFinite(cyc.a as number) && Number.isFinite(cyc.b as number));

  console.log('formulaOrder: all checks passed');
}

main();
