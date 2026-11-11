/**
 * 申請取り消し — the withdraw action, in one place.
 *
 * Lived only in the History row menu, where you decide from a table row. An applicant who wants
 * to check what is actually in the request before withdrawing it had to open the detail page,
 * read it, then go back to the list to act — so the action now also sits on the detail page,
 * next to the content it is about.
 *
 * Shared rather than copied because the confirmation text is a PROMISE about retention (30 days
 * in Archived, then permanent deletion, audit record survives). Two copies of that sentence
 * drift, and a stale copy is a promise the system no longer keeps.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import apiClient from '../../services/apiClient';
import ConfirmDialog from '../common/ConfirmDialog';
import { useLang } from '../../context/LanguageContext';

/** Submitted but not finished — the window in which an applicant may withdraw. */
export const CANCELLABLE = new Set([
  'PENDING_APPROVAL', 'RETURNED', 'APPROVED', 'PENDING_SETTLEMENT', 'SETTLEMENT_APPROVED',
]);
/** The server decides (`actions.cancel`, backend services/settlementLifecycle.ts): an
    approved 稟議 is a record and is never cancelled. The status set is only a fallback
    for a response without `actions`. */
export const canCancel = (app: { status: string; actions?: { cancel: boolean } }): boolean =>
  app.actions ? app.actions.cancel : CANCELLABLE.has(app.status);

export default function CancelApplicationDialog({
  applicationId, isOpen, onClose, onDone, showToast,
}: {
  applicationId: string | null;
  isOpen: boolean;
  onClose: () => void;
  /** Fired after the server confirms. */
  onDone?: () => void;
  /* Narrow on purpose: the dialog only ever reports success or failure, so it stays
     compatible with both pages' toast helpers. */
  showToast: (message: string, type?: 'success' | 'error') => void;
}) {
  const { lang } = useLang();
  const queryClient = useQueryClient();

  // 申請取り消し — a state transition, not a delete: the row and its 申請番号 survive, it just
  // leaves every list (see POST /applications/:id/cancel). No reason field; the applicant is
  // withdrawing their own request, so the confirmation is the friction.
  const cancelApp = useMutation({
    mutationFn: async (id: string) => (await apiClient.post(`/applications/${id}/cancel`, {})).data,
    onSuccess: (_d, id) => {
      queryClient.invalidateQueries({ queryKey: ['myApplications'] });
      // The detail page stays open on the same record, so its own query has to be refreshed too
      // — otherwise the page keeps showing the request as live after it was withdrawn.
      queryClient.invalidateQueries({ queryKey: ['application', id] });
      showToast(lang === 'en' ? 'Application cancelled' : '申請を取り消しました');
      onDone?.();
    },
    onError: (e: any) => showToast(
      e?.response?.data?.error ?? (lang === 'en' ? 'Cancel failed' : '取り消しに失敗しました'),
      'error',
    ),
  });

  return (
    <ConfirmDialog
      isOpen={isOpen}
      title={lang === 'en' ? 'Cancel application' : '申請の取り消し'}
      message={lang === 'en'
        /* Says exactly what happens, including the part a user cannot see coming:
           kept a month for admin, then permanently deleted. */
        ? 'Cancel this application? It leaves the approvers’ queues and your active list, and moves to Archived where you can still open it for 30 days. After that it is permanently deleted — only an audit record remains. This cannot be undone; use "Copy as new" to start again.'
        : 'この申請を取り消しますか。承認者の承認待ちから外れ、一覧からも外れて「アーカイブ」に移動します（30日間はアーカイブから確認できます）。30日後に完全に削除され、監査ログの記録のみが残ります。取り消した申請は元に戻せません（再申請は「コピーして作成」から）。'}
      confirmLabel={lang === 'en' ? 'Cancel application' : '取り消す'}
      confirmClass="btn-danger"
      cancelLabel={lang === 'en' ? 'Keep it' : 'やめる'}
      onConfirm={() => { if (applicationId) cancelApp.mutate(applicationId); onClose(); }}
      onCancel={onClose}
    />
  );
}
