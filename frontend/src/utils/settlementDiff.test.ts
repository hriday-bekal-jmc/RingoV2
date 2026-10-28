/**
 * Self-check: 申請／精算の差分.
 * Run: npx tsx src/utils/settlementDiff.test.ts   (exits non-zero on failure)
 *
 * Worth pinning because every failure mode here is silent and looks like a design choice:
 *
 *  · A FALSE 変更 is the expensive one. The approver is being told "this number moved"
 *    about a number that did not move, on the screen where they decide whether to pay.
 *    Cry wolf twice and the amber stops being read at all — which costs more than never
 *    having built this.
 *
 *  · A MISSED 変更 is the thing the feature exists to prevent.
 *
 *  · The 新規 classification decides how much of the form gets marked. On 出張伺い 21 of
 *    38 settlement fields are genuinely settlement-only, so a rule that over-reports
 *    paints the whole page and buries the 変更 it sits next to.
 *
 * The repeat_group cases are not hypothetical — the shapes below are the real
 * BUSINESS_TRIP.accommodations and EXPENSE_CLAIM.actual_items schemas.
 */
import { settlementDiff, diffCounts } from './settlementDiff';
import type { MinField } from './copyRingiToSettlement';

/* Local, so this file needs no node types and stays inside the app's own typecheck —
   same shim as timelineRounds.test.ts. */
const assert = {
  equal(a: unknown, b: unknown, msg = '') {
    if (a !== b) throw new Error(`${msg}\n  actual:   ${a}\n  expected: ${b}`);
  },
  deepEqual(a: unknown, b: unknown, msg = '') {
    const [x, y] = [JSON.stringify(a), JSON.stringify(b)];
    if (x !== y) throw new Error(`${msg}\n  actual:   ${x}\n  expected: ${y}`);
  },
};

const f = (name: string, type = 'text', extra: Partial<MinField> = {}): MinField =>
  ({ name, type, ...extra });

function main(): void {
  /* ── Scalars ──────────────────────────────────────────────────────────────── */
  {
    const ringi  = [f('subject'), f('amount', 'number'), f('note', 'textarea')];
    const settle = [f('subject'), f('amount', 'number'), f('note', 'textarea')];

    const d = settlementDiff(
      { subject: '出張', amount: 45000, note: 'x' },
      ringi, settle,
      { subject: '出張', amount: 48000, note: 'x' },
    );

    assert.equal(d.get('amount')!.changed, true, '編集された値は変更');
    assert.equal(d.get('amount')!.ringiValue, 45000, '稟議の値を添えて返す');
    assert.equal(d.get('subject')!.changed, false, '触っていない値は変更ではない');
    assert.equal(d.get('subject')!.origin, 'copied');
  }

  /* A retyped number comes back as a string. Same amount — must NOT light up. */
  {
    const fields = [f('amount', 'number')];
    const d = settlementDiff({ amount: 40000 }, fields, fields, { amount: '40000' });
    assert.equal(d.get('amount')!.changed, false, '40000 と "40000" は同じ金額');
  }

  /* '' / null / undefined all mean "nothing here" in form data. */
  {
    const fields = [f('memo')];
    assert.equal(settlementDiff({ memo: '' }, fields, fields, { memo: null }).get('memo')!.changed,
      false, '空どうしは変更ではない');
  }

  /* ── 申請時にないフィールド ───────────────────────────────────────────────── */
  {
    const ringi  = [f('subject')];
    const settle = [f('subject'), f('expressway_toll', 'number'), f('remarks', 'textarea')];
    const d = settlementDiff({ subject: 'x' }, ringi, settle,
      { subject: 'x', expressway_toll: 12800, remarks: 'r' });

    assert.equal(d.get('expressway_toll')!.origin, 'new', '稟議に対応フィールドなし＝新規');
    assert.equal(d.get('expressway_toll')!.changed, false, '新規は「変更」にはならない');
    assert.equal(d.get('remarks')!.origin, 'new');
  }

  /* （コピーしない）was chosen in the builder: there IS a same-name 稟議 field, but the
     copier is told to ignore it, so it is honestly settlement-only. */
  {
    const ringi  = [f('location')];
    const settle = [f('location', 'text', { copy_from: '__none__' })];
    const d = settlementDiff({ location: '東京' }, ringi, settle, { location: '大阪' });
    assert.equal(d.get('location')!.origin, 'new', '__none__ は新規扱い');
    assert.equal(d.get('location')!.changed, false, '__none__ を変更と呼ばない');
  }

  /* A type-incompatible pair could never have been copied. Reporting it as
     "copied, unchanged" would be a quiet lie; reporting it as 変更 would be a false alarm. */
  {
    const ringi  = [f('when', 'date')];
    const settle = [f('when', 'number')];
    const d = settlementDiff({ when: '2026-01-01' }, ringi, settle, { when: 5 });
    assert.equal(d.get('when')!.origin, 'new', '型不一致はコピー不能＝新規');
    assert.equal(d.get('when')!.changed, false);
  }

  /* computed: never copied, but a different RESULT is shown (参加人数が差分表示されない).
     Real RECREATION shape: actual_count pairs with participant_count via row_compare_with. */
  {
    const ringi  = [f('participant_count', 'number', { computed: true })];
    const settle = [f('actual_count', 'number', { computed: true, row_compare_with: 'participant_count' })];
    const moved = settlementDiff({ participant_count: 5 }, ringi, settle, { actual_count: 7 });
    assert.equal(moved.get('actual_count')!.origin, 'derived');
    assert.equal(moved.get('actual_count')!.changed, true, '自動計算の結果が違えば変更');
    assert.equal(moved.get('actual_count')!.ringiValue, 5);
    assert.equal(settlementDiff({ participant_count: 5 }, ringi, settle, { actual_count: '5' })
      .get('actual_count')!.changed, false, '同じ結果なら変更ではない');

    const sameName = [f('total', 'number', { computed: true })];
    assert.equal(settlementDiff({ total: 100 }, [f('total', 'number')], sameName, { total: 999 })
      .get('total')!.changed, true, '同名の computed も比較');
    assert.equal(settlementDiff({}, [], sameName, { total: 999 }).get('total')!.changed,
      false, '稟議側に対応なし＝比較しない');
  }

  /* user_picker (参加者): identity by id, order-free, and the delta is reported. The
     snapshot's avatar_url differing for the same person must NOT be 変更. */
  {
    const fields = [f('participants', 'user_picker')];
    const ringiPeople = [{ id: 'u1', name: '南部', avatar_url: 'a' }, { id: 'u2', name: '古澤' }, { id: 'u3', name: '山田' }];
    const same = settlementDiff({ participants: ringiPeople }, fields, fields,
      { participants: JSON.stringify([{ id: 'u2', name: '古澤' }, { id: 'u1', name: '南部', avatar_url: 'b' }, { id: 'u3', name: '山田' }]) });
    assert.equal(same.get('participants')!.changed, false, '同じ顔ぶれ（順不同・アバター違い）は変更ではない');

    const moved = settlementDiff({ participants: ringiPeople }, fields, fields,
      { participants: [{ id: 'u1', name: '南部' }, { id: 'u2', name: '古澤' }, { id: 'u4', name: '田中' }, { id: 'u5', name: '土居' }] });
    const d = moved.get('participants')!;
    assert.equal(d.changed, true, '参加者の入れ替えは変更');
    assert.deepEqual(d.people, { added: ['田中', '土居'], removed: ['山田'], from: 3, to: 4 });
  }

  /* ── field_group is walked through, not reported ──────────────────────────── */
  {
    const ringi  = [f('client_name')];
    const settle = [f('info_group', 'field_group', { fields: [f('client_name')] })];
    const d = settlementDiff({ client_name: 'A' }, ringi, settle, { client_name: 'B' });
    assert.equal(d.has('info_group'), false, 'field_group 自体は値を持たない');
    assert.equal(d.get('client_name')!.changed, true, '中身は通常フィールドとして判定');
  }

  /* ── repeat_group: the regression this module's shape exists for ──────────── */

  /* EXPENSE_CLAIM.actual_items ← expense_items. The settlement rows carry purchase_date,
     which the 稟議 rows never had. A JSON.stringify comparison marks this changed on
     every single application — the false 変更 that would discredit the whole feature. */
  {
    const ringi = [f('expense_items', 'repeat_group', {
      fields: [f('amount', 'number'), f('item_description'), f('vendor')],
    })];
    const settle = [f('actual_items', 'repeat_group', {
      copy_from: 'expense_items',
      fields: [f('amount', 'number'), f('item_description'), f('vendor'), f('purchase_date', 'date')],
    })];
    const rows = { expense_items: [
      { id: 'r1', amount: 1000, item_description: '文具', vendor: 'A' },
      { id: 'r2', amount: 2000, item_description: '書籍', vendor: 'B' },
    ] };

    const untouched = settlementDiff(rows, ringi, settle, { actual_items: [
      { id: 'r1', amount: 1000, item_description: '文具', vendor: 'A', purchase_date: '2026-01-05' },
      { id: 'r2', amount: 2000, item_description: '書籍', vendor: 'B', purchase_date: '2026-01-06' },
    ] });
    assert.equal(untouched.get('actual_items')!.origin, 'copied');
    assert.equal(untouched.get('actual_items')!.changed, false,
      '精算側だけの列が増えても「変更」ではない');

    /* An edited amount in one row IS a change. */
    const edited = settlementDiff(rows, ringi, settle, { actual_items: [
      { id: 'r1', amount: 1500, item_description: '文具', vendor: 'A', purchase_date: '2026-01-05' },
      { id: 'r2', amount: 2000, item_description: '書籍', vendor: 'B', purchase_date: '2026-01-06' },
    ] });
    assert.equal(edited.get('actual_items')!.changed, true, '行の金額変更は検出する');

    /* Added and removed rows both count. */
    const added = settlementDiff(rows, ringi, settle, { actual_items: [
      ...(untouched.get('actual_items')!.ringiValue as unknown[]),
      { id: 'r3', amount: 500, item_description: '追加', vendor: 'C' },
    ] });
    assert.equal(added.get('actual_items')!.changed, true, '行の追加は変更');

    const removed = settlementDiff(rows, ringi, settle, {
      actual_items: [{ id: 'r1', amount: 1000, item_description: '文具', vendor: 'A' }],
    });
    assert.equal(removed.get('actual_items')!.changed, true, '行の削除は変更');
  }

  /* BUSINESS_TRIP.accommodations — the real renamed column: the settlement child `amount`
     copies from the 稟議 child `fee_estimate`. Per-row resolution, not global. */
  {
    const ringi = [f('accommodations', 'repeat_group', {
      fields: [f('accommodation_name'), f('fee_estimate', 'number'), f('nights', 'number')],
    })];
    const settle = [f('accommodations', 'repeat_group', {
      fields: [f('accommodation_name'), f('amount', 'number', { copy_from: 'fee_estimate' }),
               f('nights', 'number')],
    })];
    const rows = { accommodations: [
      { id: 'a1', accommodation_name: 'ホテルA', fee_estimate: 45000, nights: 3 },
    ] };

    const same = settlementDiff(rows, ringi, settle, {
      accommodations: [{ id: 'a1', accommodation_name: 'ホテルA', amount: 45000, nights: 3 }],
    });
    assert.equal(same.get('accommodations')!.changed, false, '改名列が一致なら変更なし');

    const moved = settlementDiff(rows, ringi, settle, {
      accommodations: [{ id: 'a1', accommodation_name: 'ホテルA', amount: 48000, nights: 3 }],
    });
    assert.equal(moved.get('accommodations')!.changed, true, '改名列の差も検出する');
  }

  /* An empty 稟議 source means the copier wrote nothing. The applicant filling it in at
     精算 time is a change the approver should see, with no baseline to show beside it. */
  {
    const fields = [f('remarks', 'textarea')];
    const filled = settlementDiff({ remarks: '' }, fields, fields, { remarks: '追記あり' });
    assert.equal(filled.get('remarks')!.origin, 'copied');
    assert.equal(filled.get('remarks')!.changed, true, '空欄が埋められたら変更');
    assert.equal(filled.get('remarks')!.ringiValue, undefined, '比較元は無い');

    const stillEmpty = settlementDiff({ remarks: '' }, fields, fields, { remarks: '' });
    assert.equal(stillEmpty.get('remarks')!.changed, false, '空のままなら変更ではない');
  }

  /* The reverse, seen on real 出張伺い data: the schema carries has_accommodation, the
     copier seeds it from 稟議 "no", but the settlement form renders no input for it so
     the value never reaches settlement_data. Reported as changed — the values really do
     differ — and left to showOnDetail to hide, which is why diffCounts takes a
     visibility predicate. */
  {
    const fields = [f('has_accommodation', 'select')];
    const d = settlementDiff({ has_accommodation: 'no' }, fields, fields, {});
    assert.equal(d.get('has_accommodation')!.changed, true, '消えた値も差分ではある');
    assert.deepEqual(diffCounts(d), { changed: 1, added: 0 });
    assert.deepEqual(diffCounts(d, () => false), { changed: 0, added: 0 },
      '非表示なら件数にも出ない');
  }

  /* ── Degenerate inputs: the page renders before data arrives ──────────────── */
  assert.equal(settlementDiff(null, null, null, null).size, 0, 'null で落ちない');
  assert.equal(settlementDiff({}, [], [], {}).size, 0, '空スキーマは空の結果');

  /* ── The chip ─────────────────────────────────────────────────────────────── */
  {
    const ringi  = [f('subject'), f('amount', 'number')];
    const settle = [f('subject'), f('amount', 'number'), f('toll', 'number'), f('memo')];
    const d = settlementDiff({ subject: 'x', amount: 1 }, ringi, settle,
      { subject: 'x', amount: 2, toll: 500, memo: 'm' });

    assert.deepEqual(diffCounts(d), { changed: 1, added: 2 });

    /* An empty settlement-only field is hidden by showOnDetail, so counting it would
       advertise a row that is not on the screen. */
    assert.deepEqual(diffCounts(d, (n) => n !== 'memo'), { changed: 1, added: 1 },
      '非表示フィールドは数えない');
  }

  console.log('settlementDiff: all checks passed');
}

main();
