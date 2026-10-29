/**
 * 通勤ルールの改定 — which dated version of the 勤務地 caps + 距離別通勤手当 the page shows
 * and edits (migration 141).
 *
 * 「11/21〜 支給上限額が変更、通勤手当が増額・減額」 is entered as a new version: pick
 * 改定を追加, choose 11/21, and it starts as a copy of the rules before that date — edit
 * only what changes. A 通勤変更届 is calculated with the version in effect on its 変更日;
 * submitted applications keep their stored amounts. A version can be deleted until a
 * submitted application has been calculated with it (server-decided `deletable`).
 *
 * Text comes from the i18n dictionary (crv_* keys in i18n/admin.ts), so it has English
 * and is editable on the dev i18n page like the rest of the UI. Built from the app's own
 * pieces (CalendarPicker, btn classes, the chip style the holiday list uses).
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient from '../../services/apiClient';
import CalendarPicker from '../forms/CalendarPicker';
import { useLang } from '../../context/LanguageContext';

export interface RuleVersion {
  id: string;
  effective_from: string;
  is_current: boolean;
  is_future: boolean;
  /** No submitted application has been calculated with it yet (server-decided). */
  deletable: boolean;
}

const BASE_DATE = '2000-01-01';

export default function CommuteRuleVersionBar({ selected, onSelect, showToast }: {
  selected: string | null;
  onSelect: (id: string | null) => void;
  showToast: (m: string, t?: 'success' | 'error' | 'info') => void;
}) {
  const { t } = useLang();
  const qc = useQueryClient();
  const { data } = useQuery<{ today: string; versions: RuleVersion[] }>({
    queryKey: ['admin', 'commute-rule-versions'],
    queryFn: async () => (await apiClient.get('/admin/commute-rule-versions')).data,
    staleTime: 60_000,
  });
  const versions = data?.versions ?? [];
  const current = versions.find((v) => v.is_current) ?? null;
  const active = versions.find((v) => v.id === selected) ?? current;

  /* 「当初」 / 「2026/11/21〜」 (ja) — "Original" / "From 2026/11/21" (en). */
  const fmt = (d: string) => (d === BASE_DATE
    ? t('crv_base')
    : `${t('crv_from_prefix')}${d.replace(/-/g, '/')}${t('crv_from_suffix')}`);

  const [adding, setAdding] = useState(false);
  const [date, setDate] = useState('');
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['admin', 'commute-rule-versions'] });
    qc.invalidateQueries({ queryKey: ['admin', 'work-locations'] });
  };
  const errMsg = (e: unknown) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error ?? '';

  const create = useMutation({
    mutationFn: async () => (await apiClient.post('/admin/commute-rule-versions', { effective_from: date })).data as RuleVersion,
    onSuccess: (v) => { refresh(); onSelect(v.id); setAdding(false); setDate(''); showToast(t('crv_toast_created')); },
    onError: (e) => showToast(`${t('crv_toast_create_fail')}: ${errMsg(e)}`, 'error'),
  });
  const remove = useMutation({
    mutationFn: async (id: string) => (await apiClient.delete(`/admin/commute-rule-versions/${id}`)).data,
    onSuccess: () => { refresh(); onSelect(null); showToast(t('crv_toast_deleted')); },
    onError: (e) => showToast(`${t('crv_toast_delete_fail')}: ${errMsg(e)}`, 'error'),
  });

  const viewing = (v: RuleVersion) =>
    v.is_future ? t('crv_viewing_future') : v.is_current ? t('crv_viewing_current') : t('crv_viewing_past');

  return (
    <section className="card space-y-3">
      <header className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-lg font-bold text-warmgray-800">{t('crv_title')}</h2>
          <p className="text-xs text-warmgray-400 mt-0.5">
            {t('crv_desc_before')}<strong className="text-warmgray-600">{t('crv_desc_bold')}</strong>{t('crv_desc_after')}
          </p>
        </div>
        {!adding && (
          <button type="button" className="btn-outline text-xs" onClick={() => setAdding(true)}>{t('crv_add')}</button>
        )}
      </header>

      <div className="flex items-center gap-1.5 flex-wrap">
        {versions.map((v) => {
          const isActive = active?.id === v.id;
          return (
            <button
              key={v.id}
              type="button"
              onClick={() => onSelect(v.is_current ? null : v.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all duration-150 ${
                isActive
                  ? 'bg-ringo-500 text-white border-ringo-500 shadow-sm'
                  : 'bg-white/60 text-warmgray-600 border-white/80 hover:bg-white/90'}`}
            >
              <span className="tabular-nums">{fmt(v.effective_from)}</span>
              <span className={`ml-1.5 text-[10px] px-1.5 py-0.5 rounded ${
                isActive ? 'bg-white/25'
                  : v.is_current ? 'bg-emerald-100 text-emerald-700'
                  : v.is_future ? 'bg-mustard-100 text-mustard-700'
                  : 'bg-warmgray-100 text-warmgray-500'}`}>
                {v.is_current ? t('crv_state_current') : v.is_future ? t('crv_state_future') : t('crv_state_past')}
              </span>
            </button>
          );
        })}
      </div>

      {adding && (
        <div className="flex items-end gap-2 flex-wrap rounded-xl border border-surface-200/70 bg-white/50 p-3">
          <div className="w-44">
            <span className="block text-[11px] font-semibold text-warmgray-500 mb-1 whitespace-nowrap">{t('crv_effective_from')}</span>
            <CalendarPicker value={date} onChange={setDate} />
          </div>
          <button type="button" className="btn-primary text-xs" disabled={!date || create.isPending} onClick={() => create.mutate()}>
            {create.isPending ? t('crv_creating') : t('crv_create')}
          </button>
          <button type="button" className="btn-outline text-xs" onClick={() => { setAdding(false); setDate(''); }}>{t('crv_cancel')}</button>
          <p className="basis-full text-[11px] text-warmgray-400">{t('crv_copy_hint')}</p>
        </div>
      )}

      {active && (
        <div className={`flex items-center justify-between gap-3 flex-wrap rounded-xl px-3 py-2 text-xs border ${
          active.is_future ? 'bg-mustard-50 border-mustard-200 text-mustard-700'
            : active.is_current ? 'bg-white/60 border-surface-200/70 text-warmgray-600'
            : 'bg-warmgray-50 border-warmgray-200 text-warmgray-600'}`}>
          <span>
            <strong className="tabular-nums">{fmt(active.effective_from)}</strong>{viewing(active)}
          </span>
          <span className="flex items-center gap-3">
            {/* Deletable until a submitted application has been calculated with it —
                then it is the record behind real money and stays. To move a date,
                delete and add again while it is still unused. Only an explicit `false`
                is "in use": a missing flag (older server) shows nothing. */}
            {active.deletable === true ? (
              <button type="button" className="text-xs text-warmgray-500 hover:text-red-500"
                onClick={() => remove.mutate(active.id)} disabled={remove.isPending}>{t('crv_delete')}</button>
            ) : active.deletable === false ? (
              <span className="text-[11px] text-warmgray-400">
                {active.effective_from === BASE_DATE ? t('crv_cannot_delete_base') : t('crv_cannot_delete_used')}
              </span>
            ) : null}
            {!active.is_current && (
              <button type="button" className="text-xs font-semibold text-ringo-600 hover:text-ringo-700" onClick={() => onSelect(null)}>
                {t('crv_back_current')}
              </button>
            )}
          </span>
        </div>
      )}
    </section>
  );
}
