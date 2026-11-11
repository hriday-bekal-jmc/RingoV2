const status = {
  ja: {
    status_draft:           '下書き',
    status_pending:         '申請中',
    status_approved:        '稟議承認済',
    status_rejected:        '却下',
    status_returned:        '差し戻し',
    // NOT 未精算 — that name belongs to the "awaiting settlement input" bucket
    // (APPROVED apps). This status = settlement submitted, now in approval.
    status_pending_settle:  '精算承認待ち',
    status_settle_approved: '精算承認済',
    status_completed:       '完了',
    status_completed_unsettled: '完了（精算なし）',
    status_cancelled:       'キャンセル',
  },
  en: {
    status_draft:           'Draft',
    status_pending:         'Pending',
    status_approved:        'Approved',
    status_rejected:        'Rejected',
    status_returned:        'Returned',
    status_pending_settle:  'Settlement Pending',
    status_settle_approved: 'Settlement Approved',
    status_completed:       'Completed',
    status_completed_unsettled: 'Completed (no settlement)',
    status_cancelled:       'Cancelled',
  },
} as const;

export default status;
