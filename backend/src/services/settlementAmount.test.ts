import { describe, it, expect } from 'vitest';
import { pickAmount, resolveFinalAmount } from './settlementAmount';

describe('pickAmount', () => {
  it('finds the amount_field inside a field_group (接待交際費: 金額 lives in 詳細)', () => {
    const schema = { fields: [
      { name: 'kubun', type: 'select' },
      { name: 'group', type: 'field_group', fields: [
        { name: 'total_participants_1', type: 'number', computed: true },
        { name: 'field_7', type: 'number', amount_field: true },
      ] },
    ] };
    expect(pickAmount(schema, { field_7: 30000, total_participants_1: 6 })).toBe(30000);
  });

  it('a grouped formula total wins over plain numbers when nothing is marked', () => {
    const schema = { fields: [
      { name: 'g', type: 'field_group', fields: [
        { name: 'a', type: 'number' },
        { name: 'payout', type: 'number', computed: true, formula: 'a * 2' },
      ] },
    ] };
    expect(pickAmount(schema, { a: 10, payout: 20 })).toBe(20);
  });

  it('ignores repeat_group columns (per row, not the headline)', () => {
    const schema = { fields: [
      { name: 'rows', type: 'repeat_group', fields: [{ name: 'amt', type: 'number', amount_field: true }] },
      { name: 'total', type: 'number' },
    ] };
    expect(pickAmount(schema, { total: 5 })).toBe(5);
  });

  it('accounting override wins', () => {
    expect(resolveFinalAmount('123', { fields: [] }, {})).toBe(123);
  });
});
