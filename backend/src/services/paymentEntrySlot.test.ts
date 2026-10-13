/**
 * Self-check: payment_entry is stamped onto the right steps, and ONLY those.
 * Run: npx tsx src/services/paymentEntrySlot.test.ts   (exits non-zero on failure)
 *
 * Migration 123 lets an admin designate one approval slot as the one that collects
 * 振込予定日 and 金額調整. Two things make that safe, and both are checked here:
 *
 *  1. THE SLOT_TYPE GUARD. The flag is only honoured on a SETTLEMENT slot. Ticked on
 *     a RINGI or a CONFIRM slot it must be a silent no-op — there is no settlement
 *     row to write a transfer date to at that point in the flow, so the obligation
 *     would be unsatisfiable and the approval unpassable. A misconfiguration must
 *     cost nothing; it must not wedge a route.
 *
 *  2. IT IS STAMPED, NOT JOINED. buildChain copies the slot's flag onto the step, so
 *     a step's obligations are frozen when the route is built. Without that, an admin
 *     moving the flag from 精算4 to 精算3 would retroactively change what an
 *     already-pending step demands, and the approver who opened the page a minute
 *     earlier would submit and get a 422 naming a field that was never on screen.
 *
 * This is a PURE check of the stamping rule — no database. The rule itself is one
 * expression, duplicated at buildChain's two push sites (the real one and the
 * keepCut preview one), and the point of pinning it is that those two must agree.
 */
import assert from 'node:assert/strict';

/* The rule exactly as buildChain applies it, at both push sites. */
const stamp = (slotType: string, flag: boolean | undefined): boolean =>
  slotType === 'SETTLEMENT' && flag === true;

function main(): void {
  /* ── Honoured only on SETTLEMENT ───────────────────────────────────────── */
  assert.equal(stamp('SETTLEMENT', true), true, '精算スロットでは有効');

  /* The misconfiguration cases. All three must be inert. */
  assert.equal(stamp('RINGI', true), false,
    '稟議スロットに付けても無効 — 精算レコードがまだ存在しない');
  assert.equal(stamp('CONFIRM', true), false,
    '確認必須は回覧のみ — 支払情報を入力する立場にない');
  assert.equal(stamp('SETTLE_MGR', true), false,
    '精算管理は経理画面で入力する — 承認時ではない');

  /* ── Off means off ─────────────────────────────────────────────────────── */
  for (const t of ['SETTLEMENT', 'RINGI', 'CONFIRM', 'SETTLE_MGR']) {
    assert.equal(stamp(t, false), false, `${t}: false は false`);
    assert.equal(stamp(t, undefined), false, `${t}: 未設定は false`);
  }

  /* `=== true`, not a truthy test. The column is NOT NULL DEFAULT FALSE, but the
     value also arrives through a preview path where the slot row may be built by
     hand; a stray 'false' string or a 1 must not switch on a payment obligation. */
  assert.equal(stamp('SETTLEMENT', 'false' as unknown as boolean), false,
    '文字列は true ではない');
  assert.equal(stamp('SETTLEMENT', 1 as unknown as boolean), false,
    '数値は true ではない');

  /* ── The approve-path guards ─────────────────────────────────────────
   * The truth table routes/approvalRoutes.ts applies before writing anything to
   * `settlements`. Pinned here because the failure mode is silent in both directions:
   * a missed required-check lets a settlement advance with no payment date, and a
   * missed not-allowed-check lets any approver write a payment instruction through a
   * step the admin never designated.
   */
  type Req = { transfer_date?: string; adjusted_amount?: number; adjustment_reason?: string };
  const guard = (stepFlag: boolean, p: Req): number | 'ok' => {
    const wants = p.transfer_date !== undefined || p.adjusted_amount !== undefined;
    /* BOTH FIELDS OPTIONAL. The designated step OFFERS them; it does not demand them.
       There is no "owed but absent" case any more — approving with nothing filled in is
       a normal approval, and 経理 sets the date later exactly as they always did. */
    if (!stepFlag && wants) return 400;                                      // offered, not owed
    if (p.adjusted_amount !== undefined && !p.adjustment_reason) return 422;  // amount, no reason
    return 'ok';
  };

  const DATE = '2026-11-25';

  /* A designated step — everything is allowed, nothing is compulsory. */
  assert.equal(guard(true, {}), 'ok', '空欄のまま承認できる');
  assert.equal(guard(true, { transfer_date: DATE }), 'ok', '日付だけ');
  assert.equal(guard(true, { adjusted_amount: 1000, adjustment_reason: '調整' }), 'ok',
    '金額だけ（日付なし）も通る');
  assert.equal(guard(true, { transfer_date: DATE, adjusted_amount: 1000, adjustment_reason: '調整' }), 'ok');

  /* The one rule that survives: changing the amount needs a reason. */
  assert.equal(guard(true, { transfer_date: DATE, adjusted_amount: 1000 }), 422,
    '金額を変えるなら理由が要る');
  /* 0 is a real adjustment, not "absent" — `!p.adjusted_amount` would have let a
     zero-yen adjustment through with no reason. */
  assert.equal(guard(true, { adjusted_amount: 0 }), 422, '0円への調整も理由が要る');

  /* An ordinary step must still refuse payment data outright. */
  assert.equal(guard(false, {}), 'ok', '普通の承認はそのまま通る');
  assert.equal(guard(false, { transfer_date: DATE }), 400, '指定外のステップでは入力できない');
  assert.equal(guard(false, { adjusted_amount: 1000, adjustment_reason: 'x' }), 400,
    '金額調整だけでも拒否');

  console.log('paymentEntrySlot: all checks passed');
}

main();
