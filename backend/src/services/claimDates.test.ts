/**
 * Self-check: 利用日の抽出と重複判定.
 * Run: npx tsx src/services/claimDates.test.ts   (exits non-zero on failure)
 *
 * Both failure modes are silent and both end the feature:
 *
 *  · A FALSE duplicate on every repeat filing teaches people to click through the
 *    warning — which is the exact click the real case depends on. The 申請日 case below
 *    is the one this whole opt-in design exists to prevent, so it is a test, not a
 *    comment.
 *
 *  · A MISSED duplicate is what the feature is for. Off-by-one on an inclusive range
 *    and an unpaired start/end are the two ways to get there quietly.
 */
import assert from 'node:assert/strict';
import { claimedIntervals, intersectIntervals, type ClaimField } from './claimDates';

const f = (name: string, claim?: ClaimField['claim_date'], extra: Partial<ClaimField> = {}): ClaimField =>
  ({ name, type: 'date', claim_date: claim, ...extra });

function main(): void {
  /* ── The real 出張伺い shape ──────────────────────────────────────────────── */
  const TRIP: ClaimField[] = [
    f('departure_date', 'start'),
    f('return_date',    'end'),
    /* Present on 9 real rows, never assigned. Four of them share 2026-05-28 purely
       because they were filed that morning — the case the opt-in default exists for. */
    f('application_date'),
    { name: 'destination', type: 'text' },
  ];
  const trip = claimedIntervals(TRIP, {
    departure_date: '2026-05-07', return_date: '2026-05-19',
    application_date: '2026-05-28', destination: '大阪',
  });
  assert.deepEqual(trip, [{ from: '2026-05-07', to: '2026-05-19' }],
    '出発日〜帰着日が1つの期間になる');

  /* THE false-positive case. Four real BUSINESS_TRIP rows share application_date
     2026-05-28 only because they were filed that day. Unmarked, so invisible. */
  assert.equal(trip.some((i) => i.from === '2026-05-28' || i.to === '2026-05-28'), false,
    '申請日は未設定なので対象外 — ここが崩れると毎回の申請が互いに警告し合う');

  /* THE DEFAULT. A date nobody configured contributes nothing, so a form joins the
     comparison only when an admin says which of its dates means 利用日. Flipping this
     is what turned 15 forms into noise. */
  assert.deepEqual(
    claimedIntervals([f('some_new_date')], { some_new_date: '2026-09-01' }),
    [], '未設定の日付は対象外');
  assert.deepEqual(
    claimedIntervals([f('some_new_date', 'none')], { some_new_date: '2026-09-01' }),
    [], 'none も同じく対象外');

  /* Only real date fields. A text field holding something date-shaped is not a claim. */
  assert.deepEqual(
    claimedIntervals([{ name: 'memo', type: 'text' }], { memo: '2026-09-01' }),
    [], 'テキスト項目は日付として扱わない');

  /* ── Overlap, and the off-by-one either side ─────────────────────────────── */
  const day = (d: string) => [{ from: d, to: d }];
  assert.equal(intersectIntervals(trip, day('2026-05-15')).length, 1, '期間内の1日は重複');
  assert.equal(intersectIntervals(trip, day('2026-05-07')).length, 1, '初日も重複（inclusive）');
  assert.equal(intersectIntervals(trip, day('2026-05-19')).length, 1, '最終日も重複（inclusive）');
  assert.equal(intersectIntervals(trip, day('2026-05-06')).length, 0, '前日は重複しない');
  assert.equal(intersectIntervals(trip, day('2026-05-20')).length, 0, '翌日は重複しない');

  /* The reported overlap is the intersection, not either whole range — the notice says
     which days actually clash. */
  assert.deepEqual(
    intersectIntervals(trip, [{ from: '2026-05-18', to: '2026-05-25' }]),
    [{ from: '2026-05-18', to: '2026-05-19' }], '重なった範囲だけを返す');

  /* ── A form nobody configured takes no part at all ───────────────────────── */
  assert.deepEqual(
    claimedIntervals([f('change_date'), f('application_date')],
      { change_date: '2026-05-15', application_date: '2026-05-15' }),
    [], '未設定のフォームは一切対象外');

  /* ── A lone start or end is ignored, never guessed ───────────────────────── */
  assert.deepEqual(
    claimedIntervals([f('departure_date', 'start')], { departure_date: '2026-05-07' }),
    [], '開始日だけでは期間にならない');
  assert.deepEqual(
    claimedIntervals([f('return_date', 'end')], { return_date: '2026-05-19' }),
    [], '終了日だけでも期間にならない');

  /* Reversed data is read forgivingly rather than silently producing nothing. */
  assert.deepEqual(
    claimedIntervals(TRIP, { departure_date: '2026-05-19', return_date: '2026-05-07' }),
    [{ from: '2026-05-07', to: '2026-05-19' }], '逆順でも期間として読む');

  /* ── field_group children live FLAT in form_data ─────────────────────────── */
  const grouped: ClaimField[] = [{
    name: 'period_group', type: 'field_group',
    fields: [f('start_date', 'start'), f('end_date', 'end')],
  }];
  assert.deepEqual(
    claimedIntervals(grouped, { start_date: '2026-06-01', end_date: '2026-06-03' }),
    [{ from: '2026-06-01', to: '2026-06-03' }], 'field_group の中でも開始・終了が対になる');

  /* ── repeat_group: one interval per row, and rows do NOT pair across ─────── */
  const items: ClaimField[] = [{
    name: 'expense_items', type: 'repeat_group',
    fields: [f('purchase_date', 'single'), { name: 'amount', type: 'number' }],
  }];
  assert.deepEqual(
    claimedIntervals(items, { expense_items: [
      { purchase_date: '2026-08-07', amount: 1000 },
      { purchase_date: '2026-08-09', amount: 2000 },
      { amount: 3000 },
    ] }),
    [{ from: '2026-08-07', to: '2026-08-07' }, { from: '2026-08-09', to: '2026-08-09' }],
    '明細は行ごと。日付のない行は無視');

  /* ── 交通費精算 — the spec's own form, and the awkward one ────────────────
     The schema declares `date` at the top level with entry_field, but the values live
     in form_data.entries[]. Without the escape hatch this resolves to nothing, i.e.
     the example in the spec would never fire. */
  const TRANSPORT: ClaimField[] = [
    { name: 'title', type: 'text' },
    f('date', 'single', { entry_field: true }),
  ];
  const transport = claimedIntervals(TRANSPORT, {
    title: '2026年7月分',
    entries: [
      { date: '2026-07-15', destination: 'A社' },
      { date: '2026-07-16', destination: 'B社' },
    ],
  }, 'transportation');
  assert.deepEqual(transport,
    [{ from: '2026-07-15', to: '2026-07-15' }, { from: '2026-07-16', to: '2026-07-16' }],
    'entries[] の各行から利用日を取る');

  /* Same schema WITHOUT the component_type: the dates are unreachable and the result is
     empty rather than wrong. */
  assert.deepEqual(
    claimedIntervals(TRANSPORT, { entries: [{ date: '2026-07-15' }] }),
    [], 'component_type なしでは entries を読まない');

  /* A lone 'start' whose partner is unassigned must not quietly become a single day. */
  assert.deepEqual(
    claimedIntervals([f('departure_date', 'start'), f('return_date')],
      { departure_date: '2026-05-07', return_date: '2026-05-19' }),
    [], '相方が未設定の開始日は単日に化けない');

  /* ── 同じフォーム同士の重複 — explicitly asked for, so explicitly pinned ──── */
  {
    const a = claimedIntervals(TRIP, { departure_date: '2026-06-01', return_date: '2026-06-05' });
    const b = claimedIntervals(TRIP, { departure_date: '2026-06-04', return_date: '2026-06-09' });
    assert.deepEqual(intersectIntervals(a, b), [{ from: '2026-06-04', to: '2026-06-05' }],
      '同じフォーム同士でも期間が重なれば検出する');
    const far = claimedIntervals(TRIP, { departure_date: '2026-07-01', return_date: '2026-07-05' });
    assert.deepEqual(intersectIntervals(a, far), [], '離れた期間は重複しない');
  }

  /* The spec's actual scenario, end to end. */
  assert.equal(
    intersectIntervals(claimedIntervals(TRIP, {
      departure_date: '2026-07-14', return_date: '2026-07-20',
    }), transport).length, 2, '出張期間と交通費2日分が重なる');

  /* ── Degenerate input: these run on every submit ─────────────────────────── */
  assert.deepEqual(claimedIntervals(null, null), []);
  assert.deepEqual(claimedIntervals([], {}), []);
  assert.deepEqual(claimedIntervals(TRIP, {}), [], '未入力で落ちない');
  assert.deepEqual(claimedIntervals(TRIP, { departure_date: '', return_date: 'not-a-date' }), [],
    '不正な日付は無視する');
  assert.deepEqual(claimedIntervals(TRIP, { departure_date: 20260507, return_date: null }), [],
    '文字列以外でも落ちない');
  assert.deepEqual(claimedIntervals(items, { expense_items: 'nonsense' }), [],
    '明細が配列でなくても落ちない');
  assert.deepEqual(intersectIntervals([], []), []);

  /* Duplicate spans are reported once — the notice should name a day once. */
  assert.deepEqual(
    intersectIntervals([{ from: '2026-05-15', to: '2026-05-15' }],
                       [{ from: '2026-05-15', to: '2026-05-15' },
                        { from: '2026-05-10', to: '2026-05-20' }]),
    [{ from: '2026-05-15', to: '2026-05-15' }], '同じ重なりは1回だけ');

  console.log('claimDates: all checks passed');
}

main();
