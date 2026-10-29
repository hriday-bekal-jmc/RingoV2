/**
 * 未処理リマインド — admin settings (管理者パネル → 通知).
 *
 * The rules themselves are fixed by the spec (backend/src/services/reminders.ts):
 * who is reminded, the 除外条件 (used RINGO on the previous 所定労働日), working days
 * only. What the admin decides is WHEN and HOW OFTEN — send time, how long an item
 * waits before the first reminder, and 再通知. Wording and on/off per kind are the two
 * ⏰ templates in the list below this card.
 *
 * 対象者プレビュー runs the same planner as the job, so what it shows is what would be
 * sent today — the way to check before switching the templates on.
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient from '../../services/apiClient';
import { useLang } from '../../context/LanguageContext';
import { ErrorPanel, errorMessage } from '../common/QueryState';
import TimePicker from '../forms/TimePicker';
import CustomSelect from '../forms/CustomSelect';
import NumberInput from '../forms/NumberInput';

interface Settings {
  send_time: string;
  first_after_days: number;
  repeat_every_days: number | null;
  last_run_on: string | null;
}

interface PreviewRow {
  kind: 'APPROVER' | 'APPLICANT';
  user_id: string;
  user_name: string;
  open: number;
  due: string[];
  oldest_days: number;
  skipped: 'seen' | null;
}

type RepeatMode = 'none' | 'daily' | 'every';

export default function ReminderSettingsCard() {
  /* Text from the i18n dictionary (rm_* keys in i18n/admin.ts) — editable on the dev
     i18n page like the rest of the UI. */
  const { t } = useLang();
  const qc = useQueryClient();

  const settingsQ = useQuery<Settings>({
    queryKey: ['reminderSettings'],
    queryFn: async () => (await apiClient.get('/admin/reminder-settings')).data,
  });

  /* Seeded ONCE from the server row — a background refetch must never overwrite what
     the admin is typing (CLAUDE.md: seed local edit state once). */
  const [form, setForm] = useState<{ time: string; first: number; mode: RepeatMode; every: number } | null>(null);
  useEffect(() => {
    if (form || !settingsQ.data) return;
    const r = settingsQ.data.repeat_every_days;
    setForm({
      time:  settingsQ.data.send_time,
      first: settingsQ.data.first_after_days,
      mode:  r == null ? 'none' : r === 1 ? 'daily' : 'every',
      every: r != null && r > 1 ? r : 2,
    });
  }, [settingsQ.data, form]);

  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async () => {
      const f = form!;
      await apiClient.put('/admin/reminder-settings', {
        send_time:         f.time,
        first_after_days:  f.first,
        repeat_every_days: f.mode === 'none' ? null : f.mode === 'daily' ? 1 : f.every,
      });
    },
    onSuccess: () => {
      setSavedMsg(t('rm_saved'));
      qc.invalidateQueries({ queryKey: ['reminderSettings'] });
      qc.invalidateQueries({ queryKey: ['reminderPreview'] });
    },
  });

  const [showPreview, setShowPreview] = useState(false);
  const previewQ = useQuery<{ today: string; workingDay: boolean; plan: PreviewRow[] }>({
    queryKey: ['reminderPreview'],
    queryFn: async () => (await apiClient.get('/admin/reminders/preview')).data,
    enabled: showPreview,
    staleTime: 0,
  });

  const num = (v: string, fallback: number) => {
    const n = Math.round(Number(v.normalize('NFKC')));
    return Number.isFinite(n) ? Math.min(30, Math.max(1, n)) : fallback;
  };

  return (
    <section className="card space-y-4">
      <div>
        <h3 className="text-sm font-bold text-warmgray-800">⏰ {t('rm_title')}</h3>
        <p className="text-[11px] text-warmgray-400 mt-0.5 leading-relaxed">{t('rm_desc')}</p>
      </div>

      {settingsQ.isError ? (
        <ErrorPanel error={settingsQ.error} onRetry={() => settingsQ.refetch()} />
      ) : !form ? (
        <div className="h-24 rounded-xl bg-warmgray-50 animate-pulse" />
      ) : (
        <>
          {/* The app's own pickers (TimePicker / CustomSelect / NumberInput), not the
              browser's native controls — same look as every form and admin tab. */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <span className="label">{t('rm_send_time')}</span>
              <TimePicker value={form.time} step={5}
                onChange={(v) => { setSavedMsg(null); setForm({ ...form, time: v }); }} />
            </div>
            <div>
              <span className="label">{t('rm_first_after')}</span>
              <div className="flex items-center gap-2">
                <NumberInput className="input w-20 text-center" value={form.first}
                  onChange={(v) => { setSavedMsg(null); setForm({ ...form, first: num(String(v), form.first) }); }} />
                <span className="text-xs text-warmgray-500 whitespace-nowrap">{t('rm_first_after_unit')}</span>
              </div>
            </div>
            <div>
              <span className="label">{t('rm_repeat')}</span>
              <div className="flex items-center gap-2">
                <CustomSelect
                  className="flex-1 min-w-0"
                  value={form.mode}
                  onChange={(v) => { setSavedMsg(null); setForm({ ...form, mode: v as RepeatMode }); }}
                  options={[
                    { value: 'none',  label: t('rm_repeat_none') },
                    { value: 'daily', label: t('rm_repeat_daily') },
                    { value: 'every', label: t('rm_repeat_every') },
                  ]}
                />
                {form.mode === 'every' && (
                  <NumberInput className="input w-16 text-center" value={form.every}
                    onChange={(v) => { setSavedMsg(null); setForm({ ...form, every: num(String(v), form.every) }); }} />
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <button type="button" className="btn-primary text-xs" disabled={save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? t('rm_saving') : t('rm_save')}
            </button>
            <button type="button" className="btn-outline text-xs" onClick={() => { setShowPreview(true); previewQ.refetch(); }}>
              {t('rm_preview')}
            </button>
            {savedMsg && <span className="text-xs text-emerald-600 font-semibold">✓ {savedMsg}</span>}
            {save.isError && <span className="text-xs text-red-600">{errorMessage(save.error, t('rm_save_fail'))}</span>}
            {settingsQ.data?.last_run_on && (
              <span className="text-[11px] text-warmgray-400 ml-auto">
                {t('rm_last_run')}: {settingsQ.data.last_run_on}
              </span>
            )}
          </div>
        </>
      )}

      {showPreview && (
        <div className="rounded-xl border border-warmgray-200 bg-white/70 p-3">
          {previewQ.isError ? (
            <ErrorPanel error={previewQ.error} onRetry={() => previewQ.refetch()} />
          ) : previewQ.isFetching || !previewQ.data ? (
            <div className="h-16 rounded-lg bg-warmgray-50 animate-pulse" />
          ) : (
            <>
              <p className="text-[11px] text-warmgray-500 mb-2">
                {previewQ.data.today}
                {!previewQ.data.workingDay && t('rm_not_working_day')}
                {' · '}
                {t('rm_template_off_note')}
              </p>
              {previewQ.data.plan.length === 0 ? (
                <p className="text-xs text-warmgray-400">{t('rm_nobody')}</p>
              ) : (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[10px] text-warmgray-400">
                      <th className="py-1 font-semibold">{t('rm_col_kind')}</th>
                      <th className="py-1 font-semibold">{t('rm_col_user')}</th>
                      <th className="py-1 font-semibold text-right">{t('rm_col_open')}</th>
                      <th className="py-1 font-semibold text-right">{t('rm_col_oldest')}</th>
                      <th className="py-1 font-semibold">{t('rm_col_result')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previewQ.data.plan.map((p) => (
                      <tr key={`${p.kind}-${p.user_id}`} className="border-t border-warmgray-100">
                        <td className="py-1.5">{p.kind === 'APPROVER' ? t('rm_kind_approver') : t('rm_kind_applicant')}</td>
                        <td className="py-1.5 font-semibold text-warmgray-800">{p.user_name}</td>
                        <td className="py-1.5 text-right tabular-nums">{p.open}</td>
                        <td className="py-1.5 text-right tabular-nums">{p.oldest_days}{t('rm_days_suffix')}</td>
                        <td className="py-1.5">
                          {p.skipped === 'seen'
                            ? <span className="text-warmgray-400">{t('rm_skipped_seen')}</span>
                            : <span className="text-ringo-600 font-semibold">{t('rm_will_send')}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
