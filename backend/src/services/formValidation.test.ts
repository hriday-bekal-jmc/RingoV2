import { describe, expect, it } from 'vitest';
import { applyComputedFormData, validateFormData, type FormSchema } from './formValidation';

const schema: FormSchema = {
  fields: [
    {
      name: 'manual_fee',
      label: 'Manual fee',
      type: 'number',
      sum_target: 'total_amount',
    },
    {
      name: 'total_amount',
      label: 'Total amount',
      type: 'number',
      computed: true,
    },
    {
      name: 'transport_lines',
      label: 'Transport lines',
      type: 'repeat_group',
      required: true,
      min_rows: 1,
      max_rows: 3,
      fields: [
        { name: 'date', label: 'Date', type: 'date', required: true },
        { name: 'vehicle', label: 'Vehicle', type: 'text', required: true },
        { name: 'amount', label: 'Amount', type: 'number', required: true, sum_target: 'total_amount', validation: { min: 0 } },
        { name: 'receipt', label: 'Receipt', type: 'file' },
      ],
    },
  ],
};

describe('validateFormData repeat_group', () => {
  it('accepts bounded row objects', () => {
    const errors = validateFormData(schema, {
      transport_lines: [
        { date: '2026-05-15', vehicle: 'Train', amount: 1200, receipt: '/api/files/abc' },
        { date: '2026-05-16', vehicle: 'Taxi', amount: 0 },
      ],
    });

    expect(errors).toEqual([]);
  });

  it('ignores empty optional rows but enforces required child fields on filled rows', () => {
    const errors = validateFormData(schema, {
      transport_lines: [
        {},
        { date: '2026-05-15', amount: 500 },
      ],
    });

    expect(errors).toEqual([
      { field: 'transport_lines[2].vehicle', message: 'Vehicle is required' },
    ]);
  });

  it('rejects too many rows before nested validation work', () => {
    const errors = validateFormData(schema, {
      transport_lines: [
        { date: '2026-05-15', vehicle: 'Train', amount: 1 },
        { date: '2026-05-16', vehicle: 'Bus', amount: 2 },
        { date: '2026-05-17', vehicle: 'Taxi', amount: 3 },
        { date: '2026-05-18', vehicle: 'Plane', amount: 4 },
      ],
    });

    expect(errors).toEqual([
      { field: 'transport_lines', message: 'Transport lines allows up to 3 row(s)' },
    ]);
  });

  it('recomputes top-level totals from direct and repeat-group sources', () => {
    const normalized = applyComputedFormData(schema, {
      manual_fee: 300,
      total_amount: 999999,
      transport_lines: [
        { date: '2026-05-15', vehicle: 'Train', amount: 1200 },
        { date: '2026-05-16', vehicle: 'Taxi', amount: 800 },
      ],
    });

    expect(normalized.total_amount).toBe(2300);
  });
});

/**
 * 休暇申請's rules (migration 110). They are worth pinning because neither is written
 * as a validator: both fall out of `conditional_on` gating an otherwise ordinary field,
 * so a change to condition handling would silently switch them off rather than fail
 * loudly. The real request path normalizes before validating
 * (applicationRoutes.ts: `validateFormData(schema, normalizedFormData)`), so these do
 * the same.
 */
describe('休暇申請 conditional rules', () => {
  const DORON_MSG = 'ドロン休暇は1日のみ申請できます。2日以上に分けて申請してください。';

  const leave: FormSchema = {
    fields: [
      { name: 'leave_type', label: '休暇区分', type: 'select', required: true },
      { name: 'start_date', label: '開始日', type: 'date', required: true },
      { name: 'end_date', label: '終了日', type: 'date', required: true },
      {
        name: 'compensatory_work_date', label: '出勤日（代休対象）', type: 'date',
        required: true,
        conditional_on: { field: 'leave_type', equals: 'compensatory' },
      },
      {
        name: 'doron_days_check', label: 'ドロン休暇日数', type: 'number',
        computed: true, hidden: true,
        date_diff_from: 'start_date', date_diff_to: 'end_date',
        conditional_on: { field: 'leave_type', equals: 'doron' },
        validation: { max: 1, message: DORON_MSG },
      },
    ],
  };

  const check = (data: Record<string, unknown>) =>
    validateFormData(leave, applyComputedFormData(leave, data));

  it('rejects ドロン休暇 of 2 days or more, in Japanese', () => {
    const errors = check({
      leave_type: 'doron', start_date: '2026-07-01', end_date: '2026-07-02',
    });
    expect(errors).toEqual([{ field: 'doron_days_check', message: DORON_MSG }]);
  });

  it('accepts ドロン休暇 of exactly 1 day', () => {
    expect(check({
      leave_type: 'doron', start_date: '2026-07-01', end_date: '2026-07-01',
    })).toEqual([]);
  });

  it('leaves the ドロン rule dormant for every other 休暇区分', () => {
    // 5 days of 有休 is ordinary; the gate must not fire just because the span is long.
    expect(check({
      leave_type: 'paid', start_date: '2026-07-01', end_date: '2026-07-05',
    })).toEqual([]);
  });

  it('requires 出勤日 when 代休 is chosen', () => {
    const errors = check({
      leave_type: 'compensatory', start_date: '2026-07-01', end_date: '2026-07-01',
    });
    expect(errors.map((e) => e.field)).toEqual(['compensatory_work_date']);
  });

  it('accepts 代休 once 出勤日 is given', () => {
    expect(check({
      leave_type: 'compensatory', start_date: '2026-07-01', end_date: '2026-07-01',
      compensatory_work_date: '2026-06-28',
    })).toEqual([]);
  });

  it('does not require 出勤日 for any other 休暇区分', () => {
    expect(check({
      leave_type: 'paid', start_date: '2026-07-01', end_date: '2026-07-01',
    })).toEqual([]);
  });
});
