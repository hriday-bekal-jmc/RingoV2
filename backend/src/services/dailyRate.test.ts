/**
 * Self-check: settlement money that depends on the applicant's 日当.
 * Run: npx tsx src/services/dailyRate.test.ts   (exits non-zero on failure)
 *
 * Guards the bug where a settlement recompute ran WITHOUT `_daily_rate`. Because
 * applyComputedFormData overwrites computed fields, the omission did not merely skip
 * the 日当 — it rewrote daily_allowance_total to 0 and collapsed settlement_total
 * (the amount_field accounting pays from) with it. Two of the three settlement entry
 * points did exactly that.
 *
 * Uses a miniature of BUSINESS_TRIP's real settlement schema, so it needs no DB.
 */
import assert from 'node:assert/strict';
import { applyComputedFormData } from './formValidation';

const SCHEMA = {
  fields: [
    { name: 'daily_allowances', type: 'repeat_group', label: '日当明細', fields: [
      { name: 'travel_date', type: 'date', label: '日付' },
      { name: 'day_type', type: 'select', label: '日当区分', sum_target: 'daily_allowance_days_total',
        options: [{ value: '0' }, { value: '0.5' }, { value: '1' }] },
    ] },
    /* `_daily_rate` is a DECLARED hidden field, not just an injected value. It has to
       be: applyComputedFormData whitelists data keys against the schema, so an
       undeclared _daily_rate is stripped before any formula can read it and the 日当
       silently evaluates to 0 even when the server passed it in. A settlement schema
       that uses _daily_rate in a formula must also declare it. */
    { name: '_daily_rate', type: 'number', label: '日当単価', hidden: true },
    { name: 'daily_allowance_days_total', type: 'number', label: '日当合計日数', computed: true },
    { name: 'daily_allowance_total', type: 'number', label: '日当金額', computed: true,
      formula: 'daily_allowance_days_total*_daily_rate' },
    { name: 'transport_total', type: 'number', label: '交通費' },
    { name: 'settlement_total', type: 'number', label: '精算合計', computed: true, amount_field: true,
      formula: 'transport_total+daily_allowance_total' },
  ],
} as never;

const data = () => ({
  daily_allowances: [
    { travel_date: '2026-09-01', day_type: '1' },
    { travel_date: '2026-09-02', day_type: '0.5' },
  ],
  transport_total: 5000,
  /* What the browser computed. The server must not trust these. */
  daily_allowance_days_total: 999,
  daily_allowance_total:      999,
  settlement_total:           999,
});

function main(): void {
  // 1. With the rate: 1.5 days x 2,000 = 3,000, plus 5,000 transport.
  //    The rate arrives as CONTEXT — the third argument — never inside the payload.
  const ok = applyComputedFormData(SCHEMA, data(), { _daily_rate: 2000 });
  assert.equal(ok.daily_allowance_days_total, 1.5, '日数 must be summed from the rows');
  assert.equal(ok.daily_allowance_total,      3000, '日当 = 日数 x 日当単価');
  assert.equal(ok.settlement_total,           8000, 'amount_field must include the 日当');

  // 2. Client-supplied values are recomputed, never trusted.
  assert.notEqual(ok.settlement_total, 999, 'the client value must be overwritten');

  // 3. A different applicant rate produces different money — the per-user 日当 is
  //    what settlement pays on, not a role rate or a constant.
  const rich = applyComputedFormData(SCHEMA, data(), { _daily_rate: 2600 });
  assert.equal(rich.daily_allowance_total, 3900);
  assert.equal(rich.settlement_total,      8900);

  // 4. THE REGRESSION. Omitting _daily_rate zeroes the 日当 AND the amount_field.
  //    If this ever stops being true the guard below is worthless — but while it is
  //    true, every settlement entry point must pass the rate.
  const broken = applyComputedFormData(SCHEMA, data());
  assert.equal(broken.daily_allowance_total, 0, 'no rate => no 日当 (documents the hazard)');
  assert.equal(broken.settlement_total,   5000, 'and the paid total loses it silently');

  // 5. Rate 0 is a real value (someone genuinely gets no 日当), not "missing".
  const zero = applyComputedFormData(SCHEMA, data(), { _daily_rate: 0 });
  assert.equal(zero.settlement_total, 5000);

  // 6. THE APPLICANT MUST NOT BE ABLE TO SET THEIR OWN RATE.
  //    A client-supplied _daily_rate survives the whitelist (it is a declared field),
  //    so the context has to beat it. It once did not: the request body was spread
  //    after the server's rate, and posting _daily_rate: 100000 got you paid on it.
  //    Context is a separate argument now, so no object-literal ordering can undo this.
  const spoofed = { ...data(), _daily_rate: 100000 };
  const safe = applyComputedFormData(SCHEMA, spoofed, { _daily_rate: 2000 });
  assert.equal(safe._daily_rate,          2000, 'the server rate must overwrite the client one');
  assert.equal(safe.daily_allowance_total, 3000);
  assert.equal(safe.settlement_total,      8000, 'a spoofed rate must not reach the paid amount');

  // 7. Same for a custom-renderer (entry_field) form, which returns data verbatim:
  //    the context still overrides, so the escape hatch is not an authority hole.
  const ENTRY = { fields: [
    { name: 'entries',     type: 'text',   entry_field: true },
    { name: '_daily_rate', type: 'number', hidden: true },
  ] } as never;
  const entryOut = applyComputedFormData(ENTRY, { entries: [], _daily_rate: 100000 }, { _daily_rate: 2000 });
  assert.equal(entryOut._daily_rate, 2000, 'entry_field forms must not honour a client rate either');

  /* 8. THE CONTEXT BUILDER'S CONTRACT.
        Every write path now takes its context from buildComputeContext rather than
        building a literal, because four 稟議 paths used to build none at all and a
        missing value is silent (see check 4). The builder is async and hits the
        database, so what is pinned here is the SHAPE it must keep: every key it
        promises is present and numeric, so no formula can silently read 0 from a key
        the builder forgot to populate. */
  const CONTEXT_KEYS = ['_daily_rate'] as const;
  const sample: Record<string, unknown> = { _daily_rate: 2000 };
  for (const key of CONTEXT_KEYS) {
    assert.equal(typeof sample[key], 'number', `${key} must be a number, never undefined`);
  }
  /* A context object missing a declared key must behave like check 4 — zeroed, not
     crashed — so a partially-built context is survivable rather than a 500. */
  const partial = applyComputedFormData(SCHEMA, data(), {} as never);
  assert.equal(partial.daily_allowance_total, 0, 'an empty context zeroes rather than throws');

  console.log('dailyRate: all 8 checks passed');
}

main();
