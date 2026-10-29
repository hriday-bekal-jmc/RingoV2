/**
 * 勤務地 — add, rename, set 会社所在地 and 支給上限額, delete.
 *
 * ONE component, mounted in TWO places: the Users tab's ⚙ (beside the 勤務地
 * filter, exactly as 部署 works) and inside the 通勤・勤務地 admin tab. Writing a
 * second, richer editor for the tab would have let the two drift — the usual way a
 * "quick add" ends up accepting fields the real editor validates.
 *
 * `embedded` only drops the modal chrome. Everything else is identical, including
 * the mutations and the query key, so a change made in either place shows in both.
 */
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import apiClient from '../../services/apiClient';
import { useWorkLocations, type WorkLocation } from '../../hooks/useWorkLocations';
import { ErrorPanel } from '../common/QueryState';
import { numericInputMode } from '../../utils/numericInputMode';

interface Props {
  showToast: (m: string, t?: 'success' | 'error' | 'info') => void;
  /** Rendered inside the 通勤 tab rather than as its own modal. */
  embedded?: boolean;
  onClose?: () => void;
  /** 通勤ルールの改定 (migration 141): 支給上限額 shown/edited for that version.
   *  null / omitted = the version in effect today. Name and address are not versioned. */
  versionId?: string | null;
}

const yen = (n: number) => `${Number(n).toLocaleString('ja-JP')}円`;

export default function WorkLocationsPanel({ showToast, embedded, onClose, versionId }: Props) {
  const queryClient = useQueryClient();
  const { data: locations = [], isLoading, isError, error, refetch } = useWorkLocations(versionId);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ name: string; office_address: string; cap_yen: string }>({
    name: '', office_address: '', cap_yen: '',
  });
  const [draftNew, setDraftNew] = useState({ name: '', office_address: '', cap_yen: '' });
  const [adding, setAdding] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['admin', 'work-locations'] });
  const fail = (verb: string) => (err: unknown) => {
    const msg = (err as { response?: { data?: { error?: string } }; message?: string })
      ?.response?.data?.error ?? (err as { message?: string })?.message;
    showToast(`${verb}に失敗しました: ${msg}`, 'error');
  };

  const createMutation = useMutation({
    /* Everything in one go. The first version took only the name and left the
       address and cap to a second 編集 pass, which meant a newly added place was
       never usable until someone remembered to go back — and a 0 cap pays nothing. */
    mutationFn: async () => (await apiClient.post('/admin/work-locations', {
      name:           draftNew.name.trim(),
      office_address: draftNew.office_address.trim() || null,
      cap_yen:        draftNew.cap_yen.trim() === '' ? 0 : Math.round(Number(draftNew.cap_yen)),
    })).data,
    onSuccess: () => {
      invalidate(); setDraftNew({ name: '', office_address: '', cap_yen: '' });
      setAdding(false); showToast('勤務地を追加しました');
    },
    onError: fail('追加'),
  });

  const newCapValid = draftNew.cap_yen.trim() === '' || Number.isFinite(Number(draftNew.cap_yen));

  const updateMutation = useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: Record<string, unknown> }) =>
      (await apiClient.patch(
        `/admin/work-locations/${id}${versionId ? `?version=${encodeURIComponent(versionId)}` : ''}`, patch)).data,
    onSuccess: () => { invalidate(); setEditingId(null); showToast('勤務地を更新しました'); },
    onError: fail('更新'),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => (await apiClient.delete(`/admin/work-locations/${id}`)).data,
    onSuccess: () => { invalidate(); setConfirmDeleteId(null); showToast('勤務地を削除しました'); },
    onError: fail('削除'),
  });

  const startEdit = (l: WorkLocation) => {
    setEditingId(l.id);
    setDraft({
      name: l.name,
      office_address: l.office_address ?? '',
      /* Kept as a string while editing so the box can be empty mid-typing without
         snapping to 0 — the value is parsed once, on save. */
      cap_yen: String(l.cap_yen),
    });
  };

  const saveEdit = (id: string) => {
    const cap = Number(draft.cap_yen);
    if (!draft.name.trim()) { showToast('勤務地名を入力してください', 'error'); return; }
    if (!Number.isFinite(cap) || cap < 0) { showToast('支給上限額が不正です', 'error'); return; }
    updateMutation.mutate({
      id,
      patch: {
        name: draft.name.trim(),
        office_address: draft.office_address.trim() || null,
        cap_yen: Math.round(cap),
      },
    });
  };

  const body = (
    <div className="space-y-3">
      {isError ? (
        <ErrorPanel error={error} onRetry={() => void refetch()} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-widest text-warmgray-400">
                <th className="py-2 pr-3">勤務地</th>
                <th className="py-2 pr-3">会社所在地</th>
                <th className="py-2 pr-3 whitespace-nowrap">支給上限額</th>
                <th className="py-2 pr-3 whitespace-nowrap">人数</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {/* The add row appears only when asked for. An always-visible empty
                  input reads as a broken row in a list of real ones — the dashed
                  「追加」 button below is the shape the rest of the app uses. */}
              {adding && (
                <tr className="bg-ringo-50/30 align-top">
                  <td className="py-2 pr-3">
                    <input
                      type="text" autoFocus className="input"
                      value={draftNew.name}
                      onChange={(e) => setDraftNew({ ...draftNew, name: e.target.value })}
                      onKeyDown={(e) => { if (e.key === 'Escape') { setAdding(false); } }}
                      placeholder="勤務地名（例）福岡"
                    />
                  </td>
                  <td className="py-2 pr-3">
                    <input
                      type="text" className="input"
                      value={draftNew.office_address}
                      onChange={(e) => setDraftNew({ ...draftNew, office_address: e.target.value })}
                      placeholder="会社所在地（例）福岡県福岡市○○1-2-3"
                    />
                  </td>
                  <td className="py-2 pr-3">
                    <input
                      type="text" inputMode={numericInputMode()} className="input tabular-nums"
                      value={draftNew.cap_yen}
                      onChange={(e) => setDraftNew({ ...draftNew, cap_yen: e.target.value })}
                      placeholder="上限額"
                    />
                  </td>
                  <td className="py-2 pr-3 text-warmgray-300 tabular-nums">0</td>
                  <td className="py-2 text-right whitespace-nowrap">
                    <button type="button"
                      disabled={!draftNew.name.trim() || !newCapValid || createMutation.isPending}
                      onClick={() => createMutation.mutate()}
                      className="text-xs font-bold text-ringo-600 hover:text-ringo-700 disabled:opacity-30">保存</button>
                    <button type="button" onClick={() => setAdding(false)}
                      className="ml-3 text-xs text-warmgray-400 hover:text-warmgray-700">取消</button>
                  </td>
                </tr>
              )}

              {isLoading && (
                <tr><td colSpan={5} className="py-4 text-center text-xs text-warmgray-400">読み込み中…</td></tr>
              )}

              {locations.map((l) => (
                <tr key={l.id} className="border-t border-surface-200/70 align-top">
                  {editingId === l.id ? (
                    <>
                      <td className="py-2 pr-3">
                        <input className="input" value={draft.name} autoFocus
                          onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                      </td>
                      <td className="py-2 pr-3">
                        <input className="input" value={draft.office_address}
                          placeholder="例）高知県高知市○○1-2-3"
                          onChange={(e) => setDraft({ ...draft, office_address: e.target.value })} />
                      </td>
                      <td className="py-2 pr-3">
                        <input className="input tabular-nums" inputMode={numericInputMode()} value={draft.cap_yen}
                          onChange={(e) => setDraft({ ...draft, cap_yen: e.target.value })} />
                      </td>
                      <td className="py-2 pr-3 text-warmgray-400 tabular-nums">{l.user_count}</td>
                      <td className="py-2 text-right whitespace-nowrap">
                        <button type="button" onClick={() => saveEdit(l.id)}
                          className="text-xs font-bold text-ringo-600 hover:text-ringo-700">保存</button>
                        <button type="button" onClick={() => setEditingId(null)}
                          className="ml-3 text-xs text-warmgray-400 hover:text-warmgray-700">取消</button>
                      </td>
                    </>
                  ) : (
                    <>
                      <td className="py-2 pr-3 font-medium text-warmgray-800">{l.name}</td>
                      <td className="py-2 pr-3 text-warmgray-500 break-all">
                        {l.office_address || <span className="text-warmgray-300">未設定</span>}
                      </td>
                      <td className="py-2 pr-3 tabular-nums text-warmgray-700">{yen(l.cap_yen)}</td>
                      <td className="py-2 pr-3 tabular-nums text-warmgray-400">{l.user_count}</td>
                      <td className="py-2 text-right whitespace-nowrap">
                        {confirmDeleteId === l.id ? (
                          <>
                            <button type="button" onClick={() => deleteMutation.mutate(l.id)}
                              className="text-xs font-bold text-red-600 hover:text-red-700">削除する</button>
                            <button type="button" onClick={() => setConfirmDeleteId(null)}
                              className="ml-3 text-xs text-warmgray-400 hover:text-warmgray-700">取消</button>
                          </>
                        ) : (
                          <>
                            <button type="button" onClick={() => startEdit(l)}
                              className="text-xs font-semibold text-warmgray-500 hover:text-ringo-600">編集</button>
                            {/* The server refuses while anyone works there and says how
                                many; the button stays enabled so that message is how an
                                admin finds out, rather than a silently dead control. */}
                            <button type="button" onClick={() => setConfirmDeleteId(l.id)}
                              className="ml-3 text-xs font-semibold text-warmgray-400 hover:text-red-500">削除</button>
                          </>
                        )}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>

          {!adding && (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="mt-3 w-full inline-flex items-center justify-center gap-2 rounded-xl border border-dashed border-ringo-200 bg-ringo-50/30 px-4 py-2.5 text-sm font-semibold text-ringo-600 hover:bg-ringo-50 transition-colors"
            >
              <span className="text-base leading-none">+</span>
              勤務地を追加
            </button>
          )}
        </div>
      )}
    </div>
  );

  if (embedded) return body;

  return createPortal(
    <div className="fixed inset-0 z-modal flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-warmgray-900/50 backdrop-blur-sm" onClick={onClose} />
      <div className="relative glass rounded-2xl shadow-2xl w-full max-w-3xl max-h-[85vh] overflow-y-auto p-5 animate-scale-in">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-warmgray-800">勤務地の管理</h3>
          <button type="button" onClick={onClose}
            className="w-8 h-8 rounded-xl bg-surface-100/80 hover:bg-surface-200/80 text-warmgray-400 hover:text-warmgray-800">×</button>
        </div>
        {body}
      </div>
    </div>,
    document.body,
  );
}
