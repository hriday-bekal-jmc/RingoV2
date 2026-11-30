/** 件名の自動作成.  npx vitest run src/services/subjectTemplate.test.ts */
import { describe, it, expect } from 'vitest';
import { renderSubject, subjectOrAuto, SUBJECT_AUTO_KEY, SUBJECT_MAX } from './subjectTemplate';
import { applyComputedFormData, validateFormData } from './formValidation';

const fields = [
  { name: 'change_type', type: 'select', options: [{ value: 'new', label_ja: '新規' }, { value: 'change', label_ja: '変更' }] },
  { name: 'bank_name', type: 'text' },
  { name: 'client_name', type: 'text' },
  { name: 'planned_date', type: 'date' },
  { name: 'start_date', type: 'date' },
  { name: 'end_date', type: 'date' },
  { name: 'total_amount', type: 'number' },
];

describe('applyComputedFormData + validateFormData', () => {
  const schema = { fields: [
    { name: 'subject', type: 'text', required: true, subject_template: '給与振込口座届（{change_type}）・{bank_name}' },
    ...fields.slice(0, 2),
  ] } as never;
  it('empty 件名: field stays empty, generated text stored aside, required passes', () => {
    const out = applyComputedFormData(schema, { subject: '', change_type: 'new', bank_name: 'みずほ銀行' });
    expect(out.subject).toBe('');
    expect(out[SUBJECT_AUTO_KEY]).toEqual({ subject: '給与振込口座届（新規）・みずほ銀行' });
    expect(subjectOrAuto(out, 'subject')).toBe('給与振込口座届（新規）・みずほ銀行');
    expect(validateFormData(schema, out)).toEqual([]);
  });
  it('typed 件名 is kept and wins; a stale generated value is dropped', () => {
    const out = applyComputedFormData(schema, { subject: '口座変更のお願い', change_type: 'new', [SUBJECT_AUTO_KEY]: { subject: '古い' } });
    expect(out.subject).toBe('口座変更のお願い');
    expect(out[SUBJECT_AUTO_KEY]).toBeUndefined();
    expect(subjectOrAuto(out, 'subject')).toBe('口座変更のお願い');
  });
  it('a client cannot plant its own generated text', () => {
    const out = applyComputedFormData(schema, { change_type: 'change', [SUBJECT_AUTO_KEY]: { subject: '偽' } });
    expect(out[SUBJECT_AUTO_KEY]).toEqual({ subject: '給与振込口座届（変更）' });
  });
});

describe('renderSubject', () => {
  it('select label, text, date, money', () => {
    expect(renderSubject('給与振込口座届（{change_type}）・{bank_name}', fields, { change_type: 'change', bank_name: '三菱UFJ銀行' }))
      .toBe('給与振込口座届（変更）・三菱UFJ銀行');
    expect(renderSubject('接待交際 {client_name}（{planned_date}）', fields, { client_name: 'ABC商事', planned_date: '2026-12-05' }))
      .toBe('接待交際 ABC商事（12/5）');
    expect(renderSubject('備品／消耗品購入（{total_amount}円）', fields, { total_amount: 12800 }))
      .toBe('備品／消耗品購入（12,800円）');
  });
  it('one-day range collapses; a missing end drops out', () => {
    expect(renderSubject('有休 {start_date}〜{end_date}', fields, { start_date: '2026-12-05', end_date: '2026-12-05' })).toBe('有休 12/5');
    expect(renderSubject('有休 {start_date}〜{end_date}', fields, { start_date: '2026-12-08', end_date: '2026-12-09' })).toBe('有休 12/8〜12/9');
    expect(renderSubject('有休 {start_date}〜{end_date}', fields, { start_date: '2026-12-08' })).toBe('有休 12/8');
  });
  it('empty values leave no brackets or separators behind', () => {
    expect(renderSubject('給与振込口座届（{change_type}）・{bank_name}', fields, {})).toBe('給与振込口座届');
    expect(renderSubject('接待交際 {client_name}（{planned_date}）', fields, { client_name: '  ' })).toBe('接待交際');
  });
  it('unknown placeholder renders empty; newlines flattened; capped', () => {
    expect(renderSubject('X {nope}', fields, {})).toBe('X');
    expect(renderSubject('{client_name}', fields, { client_name: 'a\nb' })).toBe('a b');
    expect(Array.from(renderSubject('{client_name}', fields, { client_name: 'あ'.repeat(300) })).length).toBe(SUBJECT_MAX);
  });
});
