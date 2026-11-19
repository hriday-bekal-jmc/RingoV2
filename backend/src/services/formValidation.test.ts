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
      {
        field: 'transport_lines[2].vehicle',
        message: 'Transport lines 2行目のVehicleは必須です',
        message_en: 'Vehicle (row 2 of Transport lines) is required',
      },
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
      { field: 'transport_lines', message: 'Transport linesは3行までです', message_en: 'Transport lines allows up to 3 row(s)' },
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
    expect(errors).toEqual([{ field: 'doron_days_check', message: DORON_MSG, message_en: DORON_MSG }]);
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

/**
 * 「日付は2026-09-15以降の日付を入力してください」 named neither the 明細 row nor the field
 * that set the limit. Messages must say which field to fix, in both languages.
 */
describe('cross-field messages name both fields', () => {
  const trip: FormSchema = {
    fields: [
      { name: 'departure_date', label: '出発日', label_en: 'Departure', type: 'date', required: true },
      { name: 'return_date', label: '帰着日', label_en: 'Return', type: 'date', validation: { date_after_or_equal: 'departure_date' } },
      {
        name: 'transport', label: '交通費明細', label_en: 'Transport', type: 'repeat_group',
        fields: [
          { name: 'travel_date', label: '日付', label_en: 'Date', type: 'date',
            validation: { date_after_or_equal: 'departure_date', date_before_or_equal: 'return_date' } },
        ],
      },
    ],
  };

  it('top-level: names the referenced field', () => {
    expect(validateFormData(trip, { departure_date: '2026-09-15', return_date: '2026-09-14' })).toEqual([{
      field: 'return_date',
      message: '帰着日は「出発日」（2026-09-15）以降の日付を入力してください',
      message_en: 'Return must be on or after Departure (2026-09-15)',
    }]);
  });

  it('明細 row: says group + row + field', () => {
    const errors = validateFormData(trip, {
      departure_date: '2026-09-15', return_date: '2026-09-17',
      transport: [{ travel_date: '2026-09-16' }, { travel_date: '2026-09-14' }],
    });
    expect(errors).toEqual([{
      field: 'transport[2].travel_date',
      message: '交通費明細 2行目の日付は「出発日」（2026-09-15）以降の日付を入力してください',
      message_en: 'Date (row 2 of Transport) must be on or after Departure (2026-09-15)',
    }]);
  });
});

/**
 * 「入力されている／いない場合」 conditions (__filled__ / __empty__). The builder offers them and
 * the client honours them; the server used to compare against the literal sentinel, treat the
 * field as hidden, skip its required check and leave it out of sums.
 */
describe('__filled__ / __empty__ conditions', () => {
  const s: FormSchema = {
    fields: [
      { name: 'vendor', label: '業者', type: 'text' },
      { name: 'fee', label: '手数料', type: 'number', required: true, sum_target: 'total',
        conditional_on: { field: 'vendor', equals: '__filled__' } },
      { name: 'why_none', label: '理由', type: 'text', required: true,
        conditional_on: { field: 'vendor', equals: '__empty__' } },
      { name: 'total', label: '合計', type: 'number', computed: true },
    ],
  };

  it('filled → the dependent field is required and counted in the sum', () => {
    expect(validateFormData(s, { vendor: 'A社' }).map((e) => e.field)).toEqual(['fee']);
    expect(applyComputedFormData(s, { vendor: 'A社', fee: 500 }).total).toBe(500);
  });

  it('empty → the other branch applies instead', () => {
    expect(validateFormData(s, {}).map((e) => e.field)).toEqual(['why_none']);
    expect(applyComputedFormData(s, { fee: 500 }).total ?? 0).toBe(0);
  });
});

/* customForms registry: component_type routes compute + validate to the module. */
describe('custom-renderer forms (registry)', () => {
  const tschema: FormSchema = { fields: [
    { name: 'date', label: '日付', type: 'date', entry_field: true },
    { name: 'other_expense', label: 'その他', type: 'number', entry_field: true },
  ] } as FormSchema;
  it('recomputes totals and ignores client totals, by component_type', () => {
    const out = applyComputedFormData(tschema, { entries: [{ date: '2026-11-20', other_expense: 500 }], grand_total: 999999 }, {}, 'transportation');
    expect(out.grand_total).toBe(500);
  });
  it('does not validate entries[] against the flat schema', () => {
    expect(validateFormData(tschema, { entries: [] }, { componentType: 'transportation', phase: 'settlement' })).toEqual([]);
  });
});
