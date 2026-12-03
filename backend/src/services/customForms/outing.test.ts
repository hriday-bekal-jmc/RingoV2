import { describe, expect, it } from 'vitest';
import fixture from './outing.fixture.json';
import { outingForm, normalize } from './outing';
import { claimedIntervals } from '../claimDates';
import { applyComputedFormData, validateFormData } from '../formValidation';

const RATES = { base: 2000, history: [{ effective_from: '2026-11-21', amount: 2200 }] };
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const data = () => clone(fixture.data) as Record<string, any>;
const compute = (d: Record<string, unknown>, settings?: unknown) =>
  outingForm.compute(d, { fields: [], dailyRates: RATES, settings }) as Record<string, any>;
const fields = (d: Record<string, unknown>, phase: 'ringi' | 'settlement', settings?: unknown) =>
  outingForm.validate(compute(d, settings), { phase, fields: [], settings }).map((e) => e.field);

describe('外出届 compute', () => {
  it('prices the shared fixture exactly as the client does', () => {
    const out = compute(data());
    expect(out.days.map((d: any) => ({ transport: d.transport_total, allowance: d.allowance_total, total: d.day_total })))
      .toEqual(fixture.expect.days);
    expect([out.transport_total, out.allowance_total, out.grand_total])
      .toEqual([fixture.expect.transport, fixture.expect.allowance, fixture.expect.grand]);
    expect(out.days.map((d: any) => d.allowance_rate)).toEqual([2000, 2200]);   // dated rate, stamped
  });

  it('discards client totals, unknown keys and bad values', () => {
    const d = data();
    Object.assign(d, { grand_total: 999999, evil: 'x', _daily_rate: 9 });
    d.days[0].allowance_days = 5;                       // not 0 / 0.5 / 1 → dropped
    d.days[0].outings[0].segments[0].legs[0].fare = -300; // clamped to 0
    d.days[0].outings[0].segments[0].legs[0].mode = 'rocket';  // unknown → 未選択
    d.days[1].outings[0].segments[0].legs[0].mode = 'shinkansen';  // old 11-mode value → 電車 + flag
    const out = compute(d);
    expect(out.grand_total).toBe(1550 + 1100);  // day 1: fare clamped to 0, bad 日当 dropped
    expect(out.evil).toBeUndefined();
    expect(out._daily_rate).toBeUndefined();
    expect(out.days[0].allowance_days).toBeUndefined();
    expect(out.days[0].outings[0].segments[0].legs[0].mode).toBe('');
    expect(out.days[1].outings[0].segments[0].legs[0]).toMatchObject({ mode: 'train', shinkansen: true });
  });

  it('keeps segments = visits + 1', () => {
    const d = data();
    d.days[0].outings[0].segments = [];
    expect(normalize(d).days[0].outings[0].segments).toHaveLength(2);
    d.days[0].outings[0].segments = Array.from({ length: 9 }, () => ({ legs: [] }));
    expect(normalize(d).days[0].outings[0].segments).toHaveLength(2);
  });

  it('keeps 直行 / 直帰 ticks (true only) without touching amounts', () => {
    const d = data();
    const before = compute(d).grand_total;
    Object.assign(d.days[0].outings[0], { direct_start: 'yes', direct_end: true });
    const o = normalize(d).days[0].outings[0];
    expect(o.direct_end).toBe(true);
    expect(o.direct_start).toBeUndefined();
    expect(compute(d).grand_total).toBe(before);
  });

  it('keeps 同行者 (colleague id + outside name), drops junk, no effect on amounts', () => {
    const d = data();
    const before = compute(d).grand_total;
    const uid = '4cdae360-c9ae-4ef1-b38b-07aaca3a2cfd';
    Object.assign(d.days[0], { companions: [{ id: uid, name: '田中 太郎', email: 'x@y' }, { name: '山田様', id: 'not-a-uuid' }, { name: '  ' }, 'junk'] });
    expect(normalize(d).days[0].companions).toEqual([{ id: uid, name: '田中 太郎' }, { name: '山田様' }]);
    expect(compute(d).grand_total).toBe(before);
    Object.assign(d.days[0], { companions: [] });
    expect('companions' in normalize(d).days[0]).toBe(false);
  });

  it('never throws on a half-filled draft', () => {
    expect(compute({}).grand_total).toBe(0);
    expect(compute({ days: [{ outings: [{}] }] }).days[0].outings[0].segments).toHaveLength(1);
  });
});

describe('外出届 validate', () => {
  it('fixture passes at both phases (it uses no special transport)', () => {
    expect(fields(data(), 'ringi')).toEqual([]);
    expect(fields(data(), 'settlement')).toEqual([]);
  });

  it('settlement requires route, amount and evidence; ringi does not', () => {
    const d = data();
    const l = d.days[1].outings[0].segments[1].legs[0];
    Object.assign(l, { from: '', fare: '', evidence: '' });
    expect(fields(d, 'settlement')).toEqual([
      'days[2].outings[1].segments[2].legs[1].route',
      'days[2].outings[1].segments[2].legs[1].fare',
    ]);
    l.fare = 500;
    expect(fields(d, 'settlement')).toContain('days[2].outings[1].segments[2].legs[1].evidence');
    /* route is optional at 申請 — but a route left blank asks for the confirmation */
    expect(fields(d, 'ringi')).toEqual(['confirm_no_special']);
  });

  it('ringi requires the confirmation for special transport or a missing route', () => {
    const d = data();
    d.days[0].outings[0].segments[0].legs[0].mode = 'shinkansen';
    expect(fields(d, 'ringi')).toEqual(['confirm_no_special']);
    d.confirm_no_special = true;
    expect(fields(d, 'ringi')).toEqual([]);
    const e = data();
    e.days[0].outings[0].segments[1].legs = [];
    expect(fields(e, 'ringi')).toEqual(['confirm_no_special']);
  });

  it('names the field to fix, in both languages', () => {
    const d = data();
    d.days[1].date = '2026-11-20';
    d.days[0].outings[0].visits[0].purpose = '';
    const errs = outingForm.validate(compute(d), { phase: 'ringi', fields: [], settings: undefined });
    expect(errs.map((e) => e.field)).toEqual(['days[1].outings[1].visits[1].purpose', 'days[2].date']);
    expect(errs[0].message).toBe('訪問日 11/20 外出1 訪問先1: 訪問目的を入力してください');
    expect(errs[0].message_en).toBe('Date 11/20 outing 1 visit 1: enter the purpose');
  });
});

describe('外出届 through the shared paths', () => {
  /* 件名 + a field an admin added in the builder (備考) — header fields. */
  const schema = { fields: [
    { name: 'title', label: '件名', type: 'text', required: true },
    { name: 'memo', label: '備考', type: 'text', required: true },
  ] } as never;

  it('applyComputedFormData / validateFormData dispatch on component_type', () => {
    const out = applyComputedFormData(schema, { ...data(), grand_total: 1 }, { _daily_rates: RATES } as never, 'outing');
    expect(out.grand_total).toBe(fixture.expect.grand);
    expect(validateFormData(schema, { days: [] }, { componentType: 'outing', phase: 'ringi' }).map((e) => e.field))
      .toEqual(['title', 'memo', 'days']);
  });

  it('keeps builder header fields, drops unknown keys', () => {
    const out = applyComputedFormData(schema, { ...data(), memo: '同行あり', evil: 1 }, { _daily_rates: RATES } as never, 'outing');
    expect([out.title, out.memo, out.evil]).toEqual(['11月 外出', '同行あり', undefined]);
  });

  it('every 訪問日 is a claimed day (duplicate check + KOT)', () => {
    expect(claimedIntervals((schema as { fields: never[] }).fields, data(), 'outing')).toEqual([
      { from: '2026-11-20', to: '2026-11-20' }, { from: '2026-11-24', to: '2026-11-24' },
    ]);
  });
});

describe('外出届 builder settings (schema.custom_settings)', () => {
  it('allowance off: 日当 never paid, whatever was sent', () => {
    const out = compute(data(), { allowance: false });
    expect([out.allowance_total, out.grand_total]).toEqual([0, fixture.expect.transport]);
  });
  it('evidence not required', () => {
    const d = data();
    d.days[1].outings[0].segments[1].legs[0].evidence = '';
    expect(fields(d, 'settlement')).toEqual(['days[2].outings[1].segments[2].legs[1].evidence']);
    expect(fields(d, 'settlement', { evidence_required: false })).toEqual([]);
  });
  it('modes and places limit what may be filed', () => {
    expect(fields(data(), 'ringi', { modes: ['train', 'bus'] }))   // その他 switched off
      .toEqual(['days[2].outings[1].segments[1].legs[2].mode', 'days[2].outings[1].segments[2].legs[1].mode']);
    expect(fields(data(), 'ringi', { places: ['office'] }))
      .toEqual(['days[1].outings[1].start', 'days[2].outings[1].end']);
  });
  it('junk settings are ignored, not trusted', () => {
    expect(fields(data(), 'ringi', { modes: ['rocket'], places: 'x', allowance: 'no' })).toEqual([]);
  });
});

describe('外出届 2026-11-17 spec additions', () => {
  it('その他費用 counts; アポイント時刻 / 備考 / 領収書 are kept; a bad time is dropped', () => {
    const d = data();
    Object.assign(d.days[0].outings[0], { other_cost: 500, note: '駐車場', receipt: '/api/files/r' });
    d.days[1].outings[0].visits[0].appointment = '25:99';
    const out = compute(d);
    expect(out.grand_total).toBe(fixture.expect.grand + 500);
    expect(out.days[0].outings[0]).toMatchObject({ other_cost: 500, note: '駐車場', receipt: '/api/files/r' });
    expect(out.days[0].outings[0].visits[0].appointment).toBe('10:00');
    expect(out.days[1].outings[0].visits[0].appointment).toBeUndefined();
  });
  it('定期 全区間 covers the fare, never a 新幹線・特急 charge', () => {
    const d = data();
    Object.assign(d.days[0].outings[0].segments[1].legs[0], { express: true, fare: 1000 });
    expect(compute(d).grand_total).toBe(fixture.expect.grand + 1000);
  });
  it('車 + 高速道路 needs both ICs at 精算; mode must be chosen at 精算 only', () => {
    const d = data();
    Object.assign(d.days[1].outings[0].segments[1].legs[0], { mode: 'car', from: '会社', to: '自宅', highway: true, ic_in: '中之島' });
    expect(fields(d, 'settlement')).toEqual(['days[2].outings[1].segments[2].legs[1].ic']);
    d.days[1].outings[0].segments[1].legs[0].mode = '';
    expect(fields(d, 'settlement')).toContain('days[2].outings[1].segments[2].legs[1].mode_missing');
  });
});

describe('外出届 日当 is a 精算 item', () => {
  it('at 申請 a sent allowance_days is dropped — the route amount cannot be inflated', () => {
    const out = outingForm.compute(data(), { fields: [], dailyRates: RATES, settings: undefined, phase: 'ringi' }) as Record<string, any>;
    expect([out.allowance_total, out.grand_total]).toEqual([0, fixture.expect.transport]);
    expect(out.days[0].allowance_days).toBeUndefined();
  });
  it('at 精算 it is priced by the dated rate', () => {
    const out = outingForm.compute(data(), { fields: [], dailyRates: RATES, settings: undefined, phase: 'settlement' }) as Record<string, any>;
    expect(out.grand_total).toBe(fixture.expect.grand);
  });
});
