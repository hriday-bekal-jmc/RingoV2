import { describe, expect, it } from 'vitest';
import { lifecycleActions } from './settlementLifecycle';

const a = (status: string, pattern_id: number, settlement_returned = false) =>
  lifecycleActions({ status, pattern_id, settlement_returned });

describe('申請 → 精算 lifecycle', () => {
  it('稟議→精算: cancel only before approval; approved records are never deleted', () => {
    expect(a('PENDING_APPROVAL', 3)).toEqual({ cancel: true, withdraw_settlement: false, close_unsettled: false });
    expect(a('RETURNED', 3)).toEqual({ cancel: true, withdraw_settlement: false, close_unsettled: false });
    expect(a('APPROVED', 3)).toEqual({ cancel: false, withdraw_settlement: false, close_unsettled: true });
  });

  it('精算 can be withdrawn any time until 完了, and closed unsettled', () => {
    expect(a('PENDING_SETTLEMENT', 3)).toEqual({ cancel: false, withdraw_settlement: true, close_unsettled: true });
    expect(a('SETTLEMENT_APPROVED', 3)).toEqual({ cancel: false, withdraw_settlement: true, close_unsettled: true });
    expect(a('RETURNED', 3, true)).toEqual({ cancel: false, withdraw_settlement: false, close_unsettled: true });
  });

  it('完了 / 取り消し are final', () => {
    for (const s of ['COMPLETED', 'CANCELLED', 'REJECTED', 'DRAFT']) {
      expect(a(s, 3)).toEqual({ cancel: false, withdraw_settlement: false, close_unsettled: false });
    }
  });

  it('精算 only (pattern 2) keeps a plain cancel, nothing else', () => {
    expect(a('PENDING_SETTLEMENT', 2)).toEqual({ cancel: true, withdraw_settlement: false, close_unsettled: false });
    expect(a('SETTLEMENT_APPROVED', 2).cancel).toBe(true);
    expect(a('COMPLETED', 2).cancel).toBe(false);
  });

  it('稟議 only (pattern 1): cancel before approval', () => {
    expect(a('PENDING_APPROVAL', 1).cancel).toBe(true);
    expect(a('COMPLETED', 1).cancel).toBe(false);
  });
});
