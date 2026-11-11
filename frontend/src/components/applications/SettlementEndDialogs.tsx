/**
 * 精算取り消し / 未精算のまま完了 — the two ways a 精算 can end without being paid.
 * Rules and authority live on the server (backend services/settlementLifecycle.ts, which
 * also sends `app.actions`); these dialogs only confirm and post.
 *
 *   withdraw — 精算 comes back, 申請 returns to 未精算 (can settle again).
 *   close    — 申請 ends as 完了（精算なし）; can NEVER be settled again. Reason required.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import apiClient from '../../services/apiClient';
import ConfirmDialog from '../common/ConfirmDialog';
import { useLang } from '../../context/LanguageContext';

export type SettlementEndMode = 'withdraw' | 'close';

export default function SettlementEndDialog({
  applicationId, mode, onClose, onDone, showToast,
}: {
  applicationId: string | null;
  mode: SettlementEndMode | null;
  onClose: () => void;
  onDone?: () => void;
  showToast: (message: string, type?: 'success' | 'error') => void;
}) {
  const { lang } = useLang();
  const en = lang === 'en';
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');

  const run = useMutation({
    mutationFn: async ({ id, m, r }: { id: string; m: SettlementEndMode; r: string }) =>
      (await apiClient.post(`/applications/${id}/${m === 'withdraw' ? 'withdraw-settlement' : 'close-unsettled'}`, { reason: r })).data,
    onSuccess: (_d, { id, m }) => {
      queryClient.invalidateQueries({ queryKey: ['myApplications'] });
      queryClient.invalidateQueries({ queryKey: ['unsettledApps'] });
      queryClient.invalidateQueries({ queryKey: ['application', id] });
      showToast(m === 'withdraw'
        ? (en ? 'Settlement withdrawn — back to unsettled' : '精算を取り消しました（未精算に戻りました）')
        : (en ? 'Completed without settlement' : '精算せずに完了しました'));
      onDone?.();
    },
    onError: (e: any) => showToast(e?.response?.data?.error ?? (en ? 'Failed' : '処理に失敗しました'), 'error'),
  });

  const close = () => { setReason(''); onClose(); };
  const submit = () => {
    if (!applicationId || !mode) return;
    run.mutate({ id: applicationId, m: mode, r: reason.trim() });
    close();
  };

  const isClose = mode === 'close';
  return (
    <ConfirmDialog
      isOpen={!!mode}
      title={isClose
        ? (en ? 'Complete without settlement' : '精算せずに完了')
        : (en ? 'Withdraw settlement' : '精算の取り消し')}
      message={isClose
        ? (en
          ? 'This application will be marked "Completed (no settlement)". It can NEVER be settled afterwards. Use this when the approved trip/expense did not happen.'
          : 'この申請を「完了（精算なし）」にします。今後この申請で精算することはできません。承認されたが実際には行わなかった（出張しなかった等）場合に使用してください。')
        : (en
          ? 'Take this settlement back? It leaves the approvers’ queues and the application returns to Unsettled — you can settle it again or complete it without settlement.'
          : '提出した精算を取り消しますか。承認者の承認待ちから外れ、申請は「未精算」に戻ります。再度精算するか、精算せずに完了できます。')}
      confirmLabel={isClose ? (en ? 'Complete without settlement' : '精算せずに完了する') : (en ? 'Withdraw settlement' : '精算を取り消す')}
      confirmClass={isClose ? 'btn-danger' : 'btn-primary'}
      cancelLabel={en ? 'Back' : 'やめる'}
      confirmDisabled={isClose && reason.trim() === ''}
      onConfirm={submit}
      onCancel={close}
    >
      <label className="block space-y-1">
        <span className="text-xs font-semibold text-warmgray-600">
          {en ? 'Reason' : '理由'}{isClose ? <span className="text-red-500 ml-0.5">*</span> : (en ? ' (optional)' : '（任意）')}
        </span>
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={500}
          rows={3}
          className="input w-full resize-none text-sm"
          placeholder={isClose ? (en ? 'e.g. The trip was cancelled' : '例：出張が中止になったため') : ''}
        />
      </label>
    </ConfirmDialog>
  );
}
