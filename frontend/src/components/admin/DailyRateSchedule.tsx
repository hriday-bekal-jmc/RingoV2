/**
 * 日当の改定（適用開始日つき） — ユーザー設定, under the base 日当.
 *
 * 「11/21〜 2200円」 is entered here as a dated change. 出張精算 and 交通費精算 then price
 * each day by the rate on its own 日付 (backend/src/services/dailyRates.ts), so a trip
 * that spans the change is paid at both rates. The 日当 select above stays the BASE —
 * the rate before the first change. Only future changes can be deleted: a rate that has
 * taken effect is what past settlements were priced with.
 *
 * Text comes from the i18n dictionary (dr_* keys in i18n/admin.ts) — English, and
 * editable on the dev i18n page. Built from the app's own pieces (CalendarPicker,
 * CustomSelect, label / btn classes, the holiday table's row + chip style).
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient from '../../services/apiClient';
import CalendarPicker from '../forms/CalendarPicker';
import CustomSelect from '../forms/CustomSelect';
import { errorMessage } from '../common/QueryState';
import { useLang } from '../../context/LanguageContext';

interface Row { effective_from: string; amount: number }

export default function DailyRateSchedule({ userId, base, options }: {
  userId: string; base: number; options: readonly number[]; lang?: string;
}) {
  const { t } = useLang();
  const yen = (n: number) => `${t('dr_yen_prefix')}${n.toLocaleString('ja-JP')}${t('dr_yen_suffix')}`;
  const qc = useQueryClient();
  const key = ['userDailyRates', userId];
  const q = useQuery<{ today: string; rates: Row[] }>({
    queryKey: key,
    queryFn: async () => (await apiClient.get(`/admin/users/${userId}/daily-rates`)).data,
  });

  const [date, setDate] = useState('');
  const [amount, setAmount] = useState<number>(options.find((o) => o > base) ?? base);

  const add = useMutation({
    mutationFn: async () => apiClient.post(`/admin/users/${userId}/daily-rates`, { effective_from: date, amount }),
    onSuccess: () => { setDate(''); qc.invalidateQueries({ queryKey: key }); },
  });
  const remove = useMutation({
    mutationFn: async (d: string) => apiClient.delete(`/admin/users/${userId}/daily-rates/${d}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  const today = q.data?.today ?? '';
  const rates = q.data?.rates ?? [];
  const current = [...rates].reverse().find((r) => r.effective_from <= today)?.amount ?? base;
  const failure = add.error ?? remove.error;

  return (
    <div className="mt-3 space-y-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <label className="label !mb-0">{t('dr_title')}</label>
        <span className="text-[11px] text-warmgray-500">
          {t('dr_today')}<span className="font-bold text-warmgray-800 tabular-nums">{yen(current)}</span>
        </span>
      </div>

      {q.isError ? (
        <p className="text-xs text-red-600">{errorMessage(q.error, t('dr_load_fail'))}</p>
      ) : rates.length === 0 ? (
        <p className="text-xs text-warmgray-400">{t('dr_empty')}</p>
      ) : (
        <table className="w-full text-sm">
          <tbody>
            {rates.map((r) => {
              const future = r.effective_from > today;
              return (
                <tr key={r.effective_from} className="border-t border-surface-200/70">
                  <td className="py-1.5 pr-3 tabular-nums text-warmgray-700 whitespace-nowrap">
                    {t('dr_from_prefix')}{r.effective_from.replace(/-/g, '/')}{t('dr_from_suffix')}
                  </td>
                  <td className="py-1.5 pr-3 font-semibold tabular-nums text-warmgray-800">{yen(r.amount)}</td>
                  <td className="py-1.5 pr-3">
                    <span className={`text-[10px] px-1.5 py-0.5 rounded ${
                      future ? 'bg-mustard-100 text-mustard-700' : 'bg-warmgray-100 text-warmgray-500'}`}>
                      {future ? t('dr_scheduled') : t('dr_in_effect')}
                    </span>
                  </td>
                  <td className="py-1.5 text-right">
                    {future && (
                      <button type="button" onClick={() => remove.mutate(r.effective_from)}
                        className="text-xs text-warmgray-400 hover:text-red-500">
                        {t('dr_delete')}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {/* Stacked, not a 3-column row: this sits in the user modal's HALF-width column,
          where three columns squeezed the date picker to its icon and wrapped the label
          one character per line. Date on its own row; amount + 追加 below it. */}
      <div className="space-y-2 rounded-xl border border-surface-200/70 bg-white/50 p-2.5">
        <div>
          <span className="block text-[11px] font-semibold text-warmgray-500 mb-1 whitespace-nowrap">
            {t('dr_effective_from')}
          </span>
          <CalendarPicker value={date} onChange={setDate} />
        </div>
        <div>
          <span className="block text-[11px] font-semibold text-warmgray-500 mb-1 whitespace-nowrap">
            {t('dr_new_rate')}
          </span>
          <div className="flex items-center gap-2">
            <CustomSelect
              className="flex-1 min-w-0"
              options={options.map((v) => ({ value: String(v), label: yen(v) }))}
              value={String(amount)}
              onChange={(v) => setAmount(Number(v))}
            />
            <button type="button" className="btn-primary text-xs shrink-0" disabled={!date || add.isPending} onClick={() => add.mutate()}>
              {add.isPending ? t('dr_saving') : t('dr_add')}
            </button>
          </div>
        </div>
      </div>

      {failure && (
        <p className="text-xs text-red-600">{errorMessage(failure, t('dr_save_fail'))}</p>
      )}
      <p className="text-[10px] text-warmgray-400 leading-snug">{t('dr_note')}</p>
    </div>
  );
}
