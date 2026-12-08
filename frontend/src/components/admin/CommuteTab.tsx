/**
 * 通勤・勤務地 — one admin page for everything the 通勤変更届 computes from.
 *
 *   1. 勤務地        add / rename / 会社所在地 / 支給上限額   (WorkLocationsPanel)
 *   2. 距離別通勤手当  the band grid per location
 *   3. 会社休日カレンダー  — Phase 4; the section is here so the page is not
 *                          re-laid-out when it lands
 *
 * Why the rates are data rather than a formula: the schema expression language has
 * no comparisons, so a six-step distance table cannot be written as a formula at
 * all. The band is resolved server-side and injected — see
 * backend/src/services/commuteRates.ts.
 */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient from '../../services/apiClient';
import { useWorkLocations, type CommuteBand, type WorkLocation } from '../../hooks/useWorkLocations';
import WorkLocationsPanel from './WorkLocationsPanel';
import CommuteRuleVersionBar from './CommuteRuleVersionBar';
import HolidayCalendar from './HolidayCalendar';
import { numericInputMode, decimalInputMode } from '../../utils/numericInputMode';
import { useLang } from '../../context/LanguageContext';
import type { DictKey } from '../../i18n';

type HolidayKind = 'PUBLIC' | 'COMPANY' | 'WORKDAY';
interface Holiday { holiday_date: string; label: string; kind: HolidayKind }
/** Mirrors services/holidaySync.ts — the last 国民の祝日 sync run. */
interface HolidaySyncStatus {
  ran_at: string; ok: boolean; years: number[];
  added: number; updated: number; removed: number;
  /** 'YYYY: reason' for any year the feed was refused — a year not yet published, usually. */
  skipped: string[];
}

const KIND_LABEL = {
  PUBLIC: 'cmt_kind_public', COMPANY: 'cmt_kind_company', WORKDAY: 'cmt_kind_workday',
} as const satisfies Record<HolidayKind, DictKey>;
/* 土日出勤 is emerald everywhere — it is the one kind that ADDS a working day
   rather than removing one, and the colour says so in the list as in the grid. */
const KIND_CHIP: Record<HolidayKind, string> = {
  PUBLIC:  'bg-ringo-50 text-ringo-600',
  COMPANY: 'bg-mustard-100 text-mustard-700',
  WORKDAY: 'bg-emerald-100 text-emerald-700',
};

interface Props {
  showToast: (m: string, t?: 'success' | 'error' | 'info') => void;
}

export default function CommuteTab({ showToast }: Props) {
  const { t, lang } = useLang();
  const yen = (n: number) => `${t('cmt_yen_prefix')}${Number(n).toLocaleString('ja-JP')}${t('cmt_yen_suffix')}`;
  const bandLabel = (b: CommuteBand) =>
    b.max_km === null
      ? `${b.min_km}${t('cmt_km_and_over')}`
      : `${b.min_km}${t('cmt_km_from')} ${b.max_km}${t('cmt_km_under')}`;
  const queryClient = useQueryClient();
  /* 通勤ルールの改定 being viewed / edited (migration 141). null = in effect today. */
  const [versionId, setVersionId] = useState<string | null>(null);
  const vq = versionId ? `?version=${encodeURIComponent(versionId)}` : '';
  const { data: locations = [], isLoading } = useWorkLocations(versionId);

  const [editing, setEditing] = useState<{ locId: string; minKm: number } | null>(null);
  const [amountDraft, setAmountDraft] = useState('');
  /* Which 勤務地 the rate editor is pointed at. null = "the first one", so it is
     correct before the query resolves and does not need a seeding effect. */
  const [activeLoc, setActiveLoc] = useState<string | null>(null);
  const [compare, setCompare]     = useState(false);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['admin', 'work-locations'] });

  /* 会社休日. Separate key from the locations because the list is long and changes
     on a different rhythm — a 祝日 edit should not refetch every band. */
  const { data: holidays = [] } = useQuery<Holiday[]>({
    queryKey:  ['admin', 'holidays'],
    queryFn:   async () => (await apiClient.get('/admin/holidays')).data,
    staleTime: 5 * 60 * 1000,
  });
  const [selectedDate, setSelectedDate] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [kindFilter, setKindFilter] = useState<'ALL' | HolidayKind | 'WEEKEND'>('ALL');
  const now = new Date();
  const [calYear, setCalYear]   = useState(now.getFullYear());
  const [calMonth, setCalMonth] = useState(now.getMonth());

  /* Weekends are a RULE, not rows — there is nothing in the table to list. So the
     土日 tab GENERATES the Sat/Sun of whichever month the calendar is showing, which
     is why the month lives here rather than inside the calendar. Each one carries
     whether it has been overridden to 土日出勤. */
  const weekendRows = useMemo(() => {
    const daysIn = new Date(Date.UTC(calYear, calMonth + 1, 0)).getUTCDate();
    const rows: { date: string; dow: number; override?: Holiday }[] = [];
    for (let d = 1; d <= daysIn; d++) {
      const dt = new Date(Date.UTC(calYear, calMonth, d));
      const dow = dt.getUTCDay();
      if (dow !== 0 && dow !== 6) continue;
      const date = dt.toISOString().slice(0, 10);
      rows.push({ date, dow, override: holidays.find((h) => h.holiday_date === date) });
    }
    return rows;
  }, [calYear, calMonth, holidays]);
  const visibleHolidays = kindFilter === 'ALL'
    ? holidays
    : holidays.filter((h) => h.kind === kindFilter);
  const invalidateHolidays = () => queryClient.invalidateQueries({ queryKey: ['admin', 'holidays'] });

  const addHoliday = useMutation({
    mutationFn: async (v: { date: string; label: string; kind: HolidayKind }) =>
      (await apiClient.post('/admin/holidays', {
        holiday_date: v.date, label: v.label, kind: v.kind,
      })).data,
    onSuccess: () => { invalidateHolidays(); setNewLabel(''); showToast(t('cmt_hol_toast_registered')); },
    onError: () => showToast(t('cmt_hol_toast_register_fail'), 'error'),
  });

  /* 国民の祝日 auto-sync. The cron does this monthly; the button is here so an admin can
     SEE that it works and force a run — an invisible scheduled job that quietly stopped
     would surface first as a wrong 所定労働日数 in someone's 支給額. */
  const { data: syncStatus } = useQuery<{ status: HolidaySyncStatus | null }>({
    queryKey: ['admin', 'holiday-sync'],
    queryFn:  async () => (await apiClient.get('/admin/holidays/sync')).data,
    staleTime: 5 * 60 * 1000,
  });
  const syncHolidays = useMutation({
    mutationFn: async () => (await apiClient.post('/admin/holidays/sync')).data as { status: HolidaySyncStatus },
    onSuccess: ({ status }) => {
      invalidateHolidays();
      queryClient.invalidateQueries({ queryKey: ['admin', 'holiday-sync'] });
      const changed = status.added + status.updated + status.removed;
      showToast(changed === 0
        ? t('cmt_hol_toast_up_to_date')
        : `${t('cmt_hol_toast_synced')}${status.added}${t('cmt_hol_toast_synced_updated')}${status.updated}${t('cmt_hol_toast_synced_removed')}${status.removed}${t('cmt_hol_toast_synced_close')}`);
    },
    onError: (e: any) => showToast(
      `${t('cmt_hol_toast_sync_fail')}: ${e.response?.data?.error ?? e.message}`, 'error'),
  });

  const removeHoliday = useMutation({
    mutationFn: async (date: string) => (await apiClient.delete(`/admin/holidays/${date}`)).data,
    onSuccess: () => { invalidateHolidays(); showToast(t('cmt_hol_toast_deleted')); },
    onError: () => showToast(t('cmt_hol_toast_delete_fail'), 'error'),
  });

  const saveBand = useMutation({
    mutationFn: async ({ locId, band, amount }: { locId: string; band: CommuteBand; amount: number }) =>
      (await apiClient.post(`/admin/work-locations/${locId}/bands${vq}`, {
        min_km: band.min_km, max_km: band.max_km, amount_yen: amount,
      })).data,
    onSuccess: () => { invalidate(); setEditing(null); showToast(t('cmt_band_toast_saved')); },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      showToast(`${t('cmt_toast_update_fail')}: ${msg ?? ''}`, 'error');
    },
  });

  /* A 距離区分 is a shared scale across every 勤務地 — only the amounts differ, which
     is how the spec sheet is drawn. So editing / adding / removing a RANGE is a
     row operation applied to all locations at once, server-side and atomically. */
  const [editRange, setEditRange] = useState<{ minKm: number; min: string; max: string } | null>(null);
  const [addingBand, setAddingBand] = useState(false);
  const [newBand, setNewBand] = useState({ min: '', max: '' });

  const rowErr = (failKey: DictKey) => (err: unknown) => {
    const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
    showToast(`${t(failKey)}: ${msg ?? ''}`, 'error');
  };

  const saveRange = useMutation({
    mutationFn: async (v: { oldMin: number; min: number; max: number | null }) =>
      (await apiClient.patch(`/admin/bands/row/${v.oldMin}${vq}`, { min_km: v.min, max_km: v.max })).data,
    onSuccess: () => { invalidate(); setEditRange(null); showToast(t('cmt_band_toast_range_updated')); },
    onError: rowErr('cmt_toast_update_fail'),
  });

  const addBandRow = useMutation({
    mutationFn: async (v: { min: number; max: number | null }) =>
      (await apiClient.post(`/admin/bands/row${vq}`, { min_km: v.min, max_km: v.max })).data,
    onSuccess: () => { invalidate(); setAddingBand(false); setNewBand({ min: '', max: '' }); showToast(t('cmt_band_toast_range_added')); },
    onError: rowErr('cmt_toast_add_fail'),
  });

  const deleteBandRow = useMutation({
    mutationFn: async (minKm: number) => (await apiClient.delete(`/admin/bands/row/${minKm}${vq}`)).data,
    onSuccess: () => { invalidate(); showToast(t('cmt_band_toast_range_deleted')); },
    onError: rowErr('cmt_toast_delete_fail'),
  });

  /** '' in the max box means "and above" — the open-ended top band. */
  const parseMax = (v: string): number | null => (v.trim() === '' ? null : Number(v));

  const commit = (loc: WorkLocation, band: CommuteBand) => {
    const n = Number(amountDraft);
    if (!Number.isFinite(n) || n < 0) { showToast(t('cmt_band_toast_amount_invalid'), 'error'); return; }
    saveBand.mutate({ locId: loc.id, band, amount: Math.round(n) });
  };

  /* Every distinct band across all locations, so the grid has one row per 距離区分
     even when a location is missing one — a hole is then visible rather than
     silently shifting the columns. */
  const allBands = Array.from(
    new Map(
      locations.flatMap((l) => l.bands).map((b) => [`${b.min_km}-${b.max_km ?? 'x'}`, b]),
    ).values(),
  ).sort((a, b) => a.min_km - b.min_km);

  return (
    <div className="space-y-8">
      {/* ── 1. 勤務地 ─────────────────────────────────────────────────────── */}
      <section className="card">
        <header className="mb-3">
          <h2 className="text-lg font-bold text-warmgray-800">{t('cmt_loc_title')}</h2>
          <p className="text-xs text-warmgray-400 mt-0.5">
            {t('cmt_loc_desc')}
          </p>
        </header>
        <WorkLocationsPanel showToast={showToast} embedded versionId={versionId} />
      </section>

      {/* ── 2. 距離別通勤手当 ──────────────────────────────────────────────── */}
      {/* MASTER-DETAIL, not a cross-tab. One column per 勤務地 reads beautifully at
          three and breaks at ten — the table only grows sideways, and sideways is
          the one direction a screen does not have. So: pick a 勤務地, edit its
          rates. That is how every system with "N things x M rates" does it —
          shipping zones, pricing tiers, pay grades — and it is flat in N.
          The cross-tab survives as a read-only 比較 view, which is what it was
          always good at. */}
      <section className="card">
        <header className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-warmgray-800">{t('cmt_band_title')}</h2>
            <p className="text-xs text-warmgray-400 mt-0.5">
              {t('cmt_band_desc')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setCompare((v) => !v)}
            className={`shrink-0 text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors ${
              compare ? 'bg-ringo-500 text-white' : 'bg-surface-100 text-warmgray-500 hover:bg-surface-200'}`}
          >
            {compare ? t('cmt_band_back_to_edit') : t('cmt_band_compare')}
          </button>
        </header>

        {isLoading ? (
          <p className="text-xs text-warmgray-400 py-4 text-center">{t('cmt_loading')}</p>
        ) : locations.length === 0 ? (
          <p className="text-xs text-warmgray-400 py-4 text-center">{t('cmt_band_no_locations')}</p>
        ) : compare ? (
          /* Read-only comparison. Still one column per 勤務地, but nothing here is
             clickable, so it can scroll sideways without costing anyone an edit. */
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-max">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-widest text-warmgray-400">
                  <th className="py-2 pr-4 whitespace-nowrap">{t('cmt_band_col_distance')}</th>
                  {locations.map((l) => (
                    <th key={l.id} className="py-2 pr-4 whitespace-nowrap text-right">{l.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {allBands.map((row) => (
                  <tr key={`${row.min_km}-${row.max_km ?? 'x'}`} className="border-t border-surface-200/70">
                    <td className="py-2 pr-4 whitespace-nowrap text-warmgray-600">{bandLabel(row)}</td>
                    {locations.map((l) => {
                      const band = l.bands.find((b) => b.min_km === row.min_km);
                      return (
                        <td key={l.id} className="py-2 pr-4 text-right tabular-nums text-warmgray-700">
                          {band ? yen(band.amount_yen) : <span className="text-warmgray-300">—</span>}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <>
            {/* The master. A row of pills scrolls sideways happily; a table of
                editable cells does not. */}
            <div className="flex gap-1.5 mb-4 overflow-x-auto pb-1">
              {locations.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  onClick={() => setActiveLoc(l.id)}
                  className={`shrink-0 text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors ${
                    (activeLoc ?? locations[0]?.id) === l.id
                      ? 'bg-ringo-500 text-white'
                      : 'bg-surface-100 text-warmgray-500 hover:bg-surface-200'}`}
                >
                  {l.name}
                  <span className="ml-1 opacity-60">{l.bands.length}</span>
                </button>
              ))}
            </div>

            {(() => {
              const loc = locations.find((l) => l.id === (activeLoc ?? locations[0]?.id)) ?? locations[0];
              if (!loc) return null;
              return (
                <>
                  <p className="text-[11px] text-warmgray-400 mb-2">
                    {loc.name}{t('cmt_band_cap_label')}{yen(loc.cap_yen)}
                  </p>
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-[11px] uppercase tracking-widest text-warmgray-400">
                        <th className="py-2 pr-4">{t('cmt_band_col_distance')}</th>
                        <th className="py-2 pr-4 text-right whitespace-nowrap">{t('cmt_band_amount_prefix')}{loc.name}{t('cmt_band_amount_suffix')}</th>
                        <th className="py-2" />
                      </tr>
                    </thead>
                    <tbody>
                      {allBands.map((row) => {
                        const band = loc.bands.find((b) => b.min_km === row.min_km);
                        const isEditing = editing?.locId === loc.id && editing.minKm === row.min_km;
                        return (
                          <tr key={`${row.min_km}-${row.max_km ?? 'x'}`} className="border-t border-surface-200/70">
                            {editRange?.minKm === row.min_km ? (
                              <td className="py-2 pr-4 whitespace-nowrap">
                                <div className="flex items-center gap-1">
                                  <input className="input w-16 text-right tabular-nums" inputMode={decimalInputMode()} autoFocus
                                    value={editRange.min}
                                    onChange={(e) => setEditRange({ ...editRange, min: e.target.value })} />
                                  <span className="text-[11px] text-warmgray-400">{t('cmt_km_from')}</span>
                                  <input className="input w-16 text-right tabular-nums" inputMode={decimalInputMode()} placeholder="∞"
                                    value={editRange.max}
                                    onChange={(e) => setEditRange({ ...editRange, max: e.target.value })} />
                                  <span className="text-[11px] text-warmgray-400">{t('cmt_km_under')}</span>
                                </div>
                              </td>
                            ) : (
                              <td className="py-2 pr-4 whitespace-nowrap text-warmgray-600">{bandLabel(row)}</td>
                            )}

                            <td className="py-2 pr-4 text-right tabular-nums">
                              {isEditing ? (
                                <input
                                  className="input text-right tabular-nums w-28 inline-block"
                                  inputMode={numericInputMode()} autoFocus value={amountDraft}
                                  onChange={(e) => setAmountDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' && band) commit(loc, band);
                                    if (e.key === 'Escape') setEditing(null);
                                  }}
                                  onBlur={() => band && commit(loc, band)}
                                />
                              ) : band ? (
                                <button type="button"
                                  onClick={() => { setEditing({ locId: loc.id, minKm: row.min_km }); setAmountDraft(String(band.amount_yen)); }}
                                  className="hover:text-ringo-600 hover:underline">
                                  {yen(band.amount_yen)}
                                </button>
                              ) : (
                                <span className="text-warmgray-300">—</span>
                              )}
                            </td>

                            <td className="py-2 text-right whitespace-nowrap">
                              {editRange?.minKm === row.min_km ? (
                                <>
                                  <button type="button"
                                    onClick={() => saveRange.mutate({
                                      oldMin: row.min_km, min: Number(editRange.min), max: parseMax(editRange.max),
                                    })}
                                    className="text-xs font-bold text-ringo-600 hover:text-ringo-700">{t('cmt_save')}</button>
                                  <button type="button" onClick={() => setEditRange(null)}
                                    className="ml-2 text-xs text-warmgray-400 hover:text-warmgray-700">{t('cmt_cancel')}</button>
                                </>
                              ) : (
                                <>
                                  {/* A 区分 edit hits every 勤務地 — the scale is shared,
                                      so the labels say so rather than surprising. */}
                                  <button type="button"
                                    title={t('cmt_band_range_title')}
                                    onClick={() => setEditRange({
                                      minKm: row.min_km, min: String(row.min_km),
                                      max: row.max_km === null ? '' : String(row.max_km),
                                    })}
                                    className="text-xs font-semibold text-warmgray-500 hover:text-ringo-600">{t('cmt_band_range_btn')}</button>
                                  <button type="button"
                                    title={t('cmt_band_delete_title')}
                                    onClick={() => deleteBandRow.mutate(row.min_km)}
                                    className="ml-2 text-xs font-semibold text-warmgray-400 hover:text-red-500">{t('cmt_delete')}</button>
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      })}

                      {addingBand && (
                        <tr className="bg-ringo-50/30 border-t border-surface-200/70">
                          <td className="py-2 pr-4 whitespace-nowrap">
                            <div className="flex items-center gap-1">
                              <input className="input w-16 text-right tabular-nums" inputMode={decimalInputMode()} autoFocus
                                value={newBand.min} onChange={(e) => setNewBand({ ...newBand, min: e.target.value })} />
                              <span className="text-[11px] text-warmgray-400">{t('cmt_km_from')}</span>
                              <input className="input w-16 text-right tabular-nums" inputMode={decimalInputMode()} placeholder="∞"
                                value={newBand.max} onChange={(e) => setNewBand({ ...newBand, max: e.target.value })} />
                              <span className="text-[11px] text-warmgray-400">{t('cmt_km_under')}</span>
                            </div>
                          </td>
                          <td className="py-2 pr-4 text-[11px] text-warmgray-400 text-right">{t('cmt_band_add_hint')}</td>
                          <td className="py-2 text-right whitespace-nowrap">
                            <button type="button" disabled={newBand.min.trim() === ''}
                              onClick={() => addBandRow.mutate({ min: Number(newBand.min), max: parseMax(newBand.max) })}
                              className="text-xs font-bold text-ringo-600 hover:text-ringo-700 disabled:opacity-30">{t('cmt_save')}</button>
                            <button type="button" onClick={() => { setAddingBand(false); setNewBand({ min: '', max: '' }); }}
                              className="ml-2 text-xs text-warmgray-400 hover:text-warmgray-700">{t('cmt_cancel')}</button>
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>

                  {!addingBand && (
                    <button
                      type="button"
                      onClick={() => setAddingBand(true)}
                      className="mt-3 w-full inline-flex items-center justify-center gap-2 rounded-xl border border-dashed border-ringo-200 bg-ringo-50/30 px-4 py-2.5 text-sm font-semibold text-ringo-600 hover:bg-ringo-50 transition-colors"
                    >
                      <span className="text-base leading-none">+</span>
                      {t('cmt_band_add')}
                    </button>
                  )}
                </>
              );
            })()}
          </>
        )}
      </section>

      {/* ── 住宅手当 (migration 153) ───────────────────────────────────────── */}
      <HousingAllowancePanel locations={locations} vq={vq} onSaved={invalidate} showToast={showToast} en={lang === 'en'} />

      {/* ── 3. 会社休日カレンダー ──────────────────────────────────────────── */}
      <section className="card">
        <header className="mb-3 flex items-start justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-warmgray-800">{t('cmt_hol_title')}</h2>
            <p className="text-xs text-warmgray-400 mt-0.5">
              {t('cmt_hol_desc')}
            </p>
            <p className="text-[11px] text-warmgray-400 mt-1">
              {t('cmt_hol_sync_note')}
              {syncStatus?.status && (
                <span className="ml-1 tabular-nums">
                  {t('cmt_hol_last_sync')}{new Date(syncStatus.status.ran_at).toLocaleString(lang === 'en' ? 'en-US' : 'ja-JP')}
                  {syncStatus.status.skipped.length > 0 && (
                    <span className="text-amber-600 font-semibold ml-1">
                      {t('cmt_hol_sync_skipped')}
                    </span>
                  )}
                </span>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => syncHolidays.mutate()}
            disabled={syncHolidays.isPending}
            title={t('cmt_hol_sync_title')}
            className="shrink-0 text-xs px-3 py-1.5 rounded-lg font-semibold border
                       bg-white/60 text-warmgray-600 border-warmgray-300/70
                       hover:bg-warmgray-100 hover:text-warmgray-800
                       disabled:opacity-50 transition-colors"
          >
            {syncHolidays.isPending ? t('cmt_hol_syncing') : t('cmt_hol_sync')}
          </button>
        </header>

        {/* Calendar first — clicking a day selects it, and the panel below acts on
            that one date. An always-open add form made every date look unregistered
            and buried what was already there. */}
        <HolidayCalendar
          holidays={holidays}
          selected={selectedDate}
          onPick={setSelectedDate}
          year={calYear}
          month={calMonth}
          onMonthChange={(y, m) => { setCalYear(y); setCalMonth(m); }}
        />

        {selectedDate && (() => {
          const existing = holidays.find((h) => h.holiday_date === selectedDate);
          const dow = new Date(`${selectedDate}T00:00:00Z`).getUTCDay();
          const isWeekend = dow === 0 || dow === 6;
          return (
            <div className="rounded-2xl border border-ringo-200/70 bg-white/80 p-4 mb-4 max-w-sm mx-auto space-y-2.5">
              <div className="flex items-center justify-between">
                <p className="text-sm font-bold text-warmgray-800 tabular-nums">{selectedDate}</p>
                <button type="button" onClick={() => setSelectedDate('')}
                  className="text-xs text-warmgray-400 hover:text-warmgray-700">{t('cmt_hol_close')}</button>
              </div>

              {existing ? (
                <>
                  <p className="text-xs text-warmgray-600">
                    {t(KIND_LABEL[existing.kind])}{t('cmt_colon')}{existing.label}
                  </p>
                  <button type="button"
                    onClick={() => { removeHoliday.mutate(selectedDate); setSelectedDate(''); }}
                    className="w-full rounded-lg border border-warmgray-200 text-xs font-semibold text-warmgray-500 hover:text-red-600 hover:border-red-200 py-2 transition-colors">
                    {t('cmt_hol_delete_entry')}
                  </button>
                </>
              ) : (
                <>
                  <input
                    className="input"
                    autoFocus
                    placeholder={isWeekend ? t('cmt_hol_ph_weekend') : t('cmt_hol_ph_weekday')}
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                  />
                  <div className="flex gap-2">
                    {/* A weekend is already non-working, so the useful action there is
                        the opposite one — declaring it worked. */}
                    {isWeekend ? (
                      <button type="button" disabled={!newLabel.trim()}
                        onClick={() => addHoliday.mutate({ date: selectedDate, label: newLabel.trim(), kind: 'WORKDAY' })}
                        className="flex-1 rounded-lg bg-emerald-600 text-white text-xs font-bold py-2 hover:bg-emerald-700 disabled:opacity-30 transition-colors">
                        {t('cmt_hol_register_workday')}
                      </button>
                    ) : (
                      <button type="button" disabled={!newLabel.trim()}
                        onClick={() => addHoliday.mutate({ date: selectedDate, label: newLabel.trim(), kind: 'COMPANY' })}
                        className="flex-1 rounded-lg bg-ringo-500 text-white text-xs font-bold py-2 hover:bg-ringo-600 disabled:opacity-30 transition-colors">
                        {t('cmt_hol_register_company')}
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          );
        })()}

        {/* Filter tabs — 土日出勤 is its own list because it is the one kind that
            ADDS a working day, and a wrong one is the easiest to miss. */}
        <div className="flex flex-wrap gap-1.5 mb-2">
          {(['ALL', 'PUBLIC', 'COMPANY', 'WORKDAY', 'WEEKEND'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKindFilter(k)}
              className={`text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors ${
                kindFilter === k
                  ? 'bg-ringo-500 text-white'
                  : 'bg-surface-100 text-warmgray-500 hover:bg-surface-200'}`}
            >
              {k === 'ALL' ? t('cmt_hol_filter_all') : k === 'WEEKEND' ? `${t('cmt_hol_weekend_tab_prefix')}${calMonth + 1}${t('cmt_hol_weekend_tab_suffix')}` : t(KIND_LABEL[k])}
              <span className="ml-1 opacity-60">
                {k === 'ALL' ? holidays.length
                  : k === 'WEEKEND' ? weekendRows.length
                  : holidays.filter((h) => h.kind === k).length}
              </span>
            </button>
          ))}
        </div>

        {kindFilter === 'WEEKEND' ? (
          <div className="max-h-72 overflow-y-auto dropdown-scroll">
            <table className="w-full text-sm">
              <tbody>
                {weekendRows.map((w) => (
                  <tr key={w.date}
                    className={`border-t border-surface-200/70 cursor-pointer hover:bg-surface-50 ${
                      w.date === selectedDate ? 'bg-ringo-50/50' : ''}`}
                    onClick={() => setSelectedDate(w.date)}>
                    <td className="py-1.5 pr-3 tabular-nums text-warmgray-700 whitespace-nowrap">{w.date}</td>
                    <td className={`py-1.5 pr-3 text-xs font-semibold ${w.dow === 0 ? 'text-red-400' : 'text-sky-500'}`}>
                      {w.dow === 0 ? t('cmt_hol_sun') : t('cmt_hol_sat')}
                    </td>
                    <td className="py-1.5 pr-3">
                      {w.override ? (
                        <span className={`text-[10px] px-1.5 py-0.5 rounded ${KIND_CHIP[w.override.kind]}`}>
                          {t(KIND_LABEL[w.override.kind])}{t('cmt_colon')}{w.override.label}
                        </span>
                      ) : (
                        <span className="text-[10px] text-warmgray-400">{t('cmt_hol_default_off')}</span>
                      )}
                    </td>
                    <td className="py-1.5 text-right">
                      {w.override ? (
                        <button type="button"
                          onClick={(e) => { e.stopPropagation(); removeHoliday.mutate(w.date); }}
                          className="text-xs text-warmgray-400 hover:text-red-500">{t('cmt_hol_unset')}</button>
                      ) : (
                        <span className="text-[10px] text-warmgray-300">{t('cmt_hol_click_to_edit')}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : visibleHolidays.length === 0 ? (
          <p className="text-xs text-warmgray-400 py-2">{t('cmt_hol_empty')}</p>
        ) : (
          <div className="max-h-72 overflow-y-auto dropdown-scroll">
            <table className="w-full text-sm">
              <tbody>
                {visibleHolidays.map((h) => (
                  <tr key={h.holiday_date}
                    className={`border-t border-surface-200/70 cursor-pointer hover:bg-surface-50 ${
                      h.holiday_date === selectedDate ? 'bg-ringo-50/50' : ''}`}
                    onClick={() => setSelectedDate(h.holiday_date)}>
                    <td className="py-1.5 pr-3 tabular-nums text-warmgray-700 whitespace-nowrap">{h.holiday_date}</td>
                    <td className="py-1.5 pr-3 text-warmgray-600">{h.label}</td>
                    <td className="py-1.5 pr-3">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded ${KIND_CHIP[h.kind]}`}>
                        {t(KIND_LABEL[h.kind])}
                      </span>
                    </td>
                    <td className="py-1.5 text-right">
                      <button type="button"
                        onClick={(e) => { e.stopPropagation(); removeHoliday.mutate(h.holiday_date); }}
                        className="text-xs text-warmgray-400 hover:text-red-500">{t('cmt_delete')}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ── 4. 通勤ルールの改定 — last on the page (rarely touched; the everyday edits are
          above). Still decides which dated version sections 1 and 2 show / edit. ── */}
      <CommuteRuleVersionBar selected={versionId} onSelect={setVersionId} showToast={showToast} />
    </div>
  );
}

/**
 * 住宅手当 per 勤務地, in the rule version being viewed. 入社時申請 decides エリア from the
 * 勤務地's エリア地図 (migration 160): 現住所 inside the 近距離 zone = 近距離, outside = 遠距離,
 * and pays that エリア's amount (backend services/commuteRates.ts housingAllowance). The
 * map is a snapshot taken from a Google My Maps link or its KML export. Blank = 未設定: the
 * form then shows no エリア and 0円, so leaving a value empty is a valid, deliberate state.
 */
type HousingDraft = { near_yen: string; far_yen: string };
type Zone = NonNullable<NonNullable<WorkLocation['housing']>['zone']>;

/** Outline of the zone polygons, north up — enough to see the right map was loaded. */
function ZoneOutline({ zone, w, h }: { zone: Zone; w: number; h: number }) {
  const pts = zone.polygons.flatMap((p) => p.outer);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = Math.cos(((y0 + y1) / 2) * Math.PI / 180);          // lng degrees are narrower
  const sx = (x1 - x0) * k || 1e-9, sy = y1 - y0 || 1e-9;
  const s = Math.min((w - 4) / sx, (h - 4) / sy);
  const ox = (w - sx * s) / 2, oy = (h - sy * s) / 2;
  const d = (r: [number, number][]) =>
    r.map(([x, y], i) => `${i ? 'L' : 'M'}${(ox + (x - x0) * k * s).toFixed(1)} ${(oy + (y1 - y) * s).toFixed(1)}`).join('') + 'Z';
  return (
    <svg width={w} height={h} className="rounded-md bg-surface-100 border border-surface-200 shrink-0" aria-hidden>
      {zone.polygons.map((p, i) => (
        <path key={i} d={[p.outer, ...p.holes].map(d).join('')} fillRule="evenodd"
          className="fill-ringo-200/70 stroke-ringo-500" strokeWidth={1} />
      ))}
    </svg>
  );
}

function HousingAllowancePanel({ locations, vq, onSaved, showToast, en }: {
  locations: WorkLocation[]; vq: string; onSaved: () => void; en: boolean;
  showToast: (msg: string, type?: 'success' | 'error') => void;
}) {
  const [drafts, setDrafts] = useState<Record<string, HousingDraft>>({});
  const [mapOpen, setMapOpen] = useState<string | null>(null);
  const [link, setLink] = useState('');
  const str = (v: number | null | undefined) => (v == null ? '' : String(v));
  const draftOf = (l: WorkLocation): HousingDraft => drafts[l.id] ?? {
    near_yen: str(l.housing?.near_yen), far_yen: str(l.housing?.far_yen),
  };
  const num = (v: string) => (v.trim() === '' ? null : Number(v));
  const errMsg = (err: unknown) => (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
  const save = useMutation({
    mutationFn: async ({ id, d }: { id: string; d: HousingDraft }) =>
      (await apiClient.put(`/admin/work-locations/${id}/housing${vq}`, {
        near_yen: num(d.near_yen), far_yen: num(d.far_yen),
      })).data,
    onSuccess: (_r, { id }) => {
      setDrafts((p) => { const n = { ...p }; delete n[id]; return n; });
      onSaved();
      showToast(en ? 'Housing allowance saved' : '住宅手当を保存しました');
    },
    onError: (err: unknown) => {
      const msg = errMsg(err);
      showToast(`${en ? 'Save failed' : '保存に失敗しました'}${msg ? `: ${msg}` : ''}`, 'error');
    },
  });
  const setZone = useMutation({
    mutationFn: async ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      (await apiClient.post(`/admin/work-locations/${id}/housing-zone${vq}`, body)).data,
    onSuccess: (_r, { body }) => {
      onSaved();
      setLink('');
      if (body.clear) setMapOpen(null);
      showToast(body.clear ? (en ? 'Area map removed' : 'エリア地図を外しました') : (en ? 'Area map loaded' : 'エリア地図を取り込みました'));
    },
    onError: (err: unknown) => {
      const msg = errMsg(err);
      showToast(`${en ? 'Could not load the map' : '地図を取り込めませんでした'}${msg ? `: ${msg}` : ''}`, 'error');
    },
  });
  const upload = (id: string, file: File | undefined) => {
    if (!file) return;
    void file.text().then((kml) => setZone.mutate({ id, body: { kml, filename: file.name } }));
  };
  const cell = (l: WorkLocation, k: keyof HousingDraft) => (
    <div className="flex items-center gap-1 justify-end">
      <input className="input w-24 text-right tabular-nums" inputMode={numericInputMode()}
        placeholder={en ? 'unset' : '未設定'} value={draftOf(l)[k]} aria-label={`${l.name} ${k}`}
        onChange={(e) => setDrafts((p) => ({ ...p, [l.id]: { ...draftOf(l), [k]: e.target.value } }))} />
      <span className="text-[11px] text-warmgray-400 w-5">円</span>
    </div>
  );
  const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('ja-JP') : '');
  return (
    <section className="card">
      <header className="mb-3">
        <h2 className="text-lg font-bold text-warmgray-800">{en ? 'Housing allowance' : '住宅手当'}</h2>
        <p className="text-xs text-warmgray-400 mt-0.5">
          {en
            ? 'Used by 入社時申請. A home inside the location’s area map is short distance, outside is long distance; that area’s amount is paid. Load the map from a Google My Maps link or its KML export. Leave a value empty for "not set".'
            : '入社時申請で使用します。現住所が勤務地のエリア地図の内側なら近距離、外側なら遠距離として、そのエリアの金額を表示します。地図は Google マイマップのリンクか KML ファイルから取り込みます。空欄は「未設定」です。'}
        </p>
      </header>
      {locations.length === 0 ? (
        <p className="text-xs text-warmgray-400 py-4 text-center">{en ? 'No work locations yet' : '勤務地がありません'}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[620px]">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-widest text-warmgray-400">
                <th className="py-2 pr-4">{en ? 'Location' : '勤務地'}</th>
                <th className="py-2 pr-4">{en ? 'Area map' : 'エリア地図'}</th>
                <th className="py-2 pr-4 text-right">{en ? 'Short distance' : '近距離'}</th>
                <th className="py-2 pr-4 text-right">{en ? 'Long distance' : '遠距離'}</th>
                <th className="py-2" />
              </tr>
            </thead>
            {locations.map((l) => {
              const zone = l.housing?.zone ?? null;
              const open = mapOpen === l.id;
              return (
                <tbody key={l.id}>
                  <tr className="border-t border-surface-200/70">
                    <td className="py-2 pr-4 whitespace-nowrap text-warmgray-700 font-semibold">{l.name}</td>
                    <td className="py-2 pr-4">
                      <button type="button" onClick={() => { setMapOpen(open ? null : l.id); setLink(''); }}
                        className="flex items-center gap-2 text-left group">
                        {zone ? <ZoneOutline zone={zone} w={44} h={32} /> : null}
                        <span className="text-xs">
                          {zone
                            ? <span className="text-warmgray-600">{en ? `${zone.polygons.length} area(s)` : `${zone.polygons.length} 区域`}<span className="text-warmgray-400"> · {fmtDate(l.housing?.zone_fetched_at)}</span></span>
                            : <span className="text-warmgray-400">{en ? 'not set' : '未設定'}</span>}
                          <span className="block text-ringo-600 font-bold group-hover:text-ringo-700">
                            {open ? (en ? 'Close' : '閉じる') : zone ? (en ? 'Change' : '変更') : (en ? 'Set map' : '地図を設定')}
                          </span>
                        </span>
                      </button>
                    </td>
                    <td className="py-2 pr-4">{cell(l, 'near_yen')}</td>
                    <td className="py-2 pr-4">{cell(l, 'far_yen')}</td>
                    <td className="py-2 text-right whitespace-nowrap">
                      <button type="button" disabled={!drafts[l.id] || save.isPending}
                        onClick={() => save.mutate({ id: l.id, d: draftOf(l) })}
                        className="text-xs font-bold text-ringo-600 hover:text-ringo-700 disabled:opacity-30">
                        {en ? 'Save' : '保存'}
                      </button>
                    </td>
                  </tr>
                  {open && (
                    <tr>
                      <td colSpan={5} className="pb-4">
                        <div className="sticky left-0 max-w-[calc(100vw-4rem)] md:max-w-none rounded-xl border border-surface-200 bg-surface-50/60 p-3 flex flex-col md:flex-row gap-4">
                          {zone && (
                            <div className="flex flex-col items-center gap-1">
                              <ZoneOutline zone={zone} w={220} h={160} />
                              <p className="text-[10px] text-warmgray-400 max-w-[220px] text-center break-all">
                                {zone.polygons.map((p) => p.name || (en ? '(no name)' : '（名前なし）')).join(' / ')}
                              </p>
                            </div>
                          )}
                          <div className="flex-1 space-y-3 min-w-0">
                            <label className="block">
                              <span className="label">{en ? 'Google My Maps link' : 'Google マイマップのリンク'}</span>
                              <div className="flex gap-2">
                                <input className="input flex-1 min-w-0 text-xs" value={link} onChange={(e) => setLink(e.target.value)}
                                  placeholder="https://www.google.com/maps/d/edit?mid=…" />
                                <button type="button" disabled={!link.trim() || setZone.isPending}
                                  onClick={() => setZone.mutate({ id: l.id, body: { url: link } })}
                                  className="btn-primary text-xs px-3 whitespace-nowrap">
                                  {setZone.isPending ? '…' : (zone ? (en ? 'Re-fetch' : '再取得') : (en ? 'Fetch' : '取得'))}
                                </button>
                              </div>
                              <span className="text-[10px] text-warmgray-400">
                                {en ? 'The map must be shared as “anyone with the link can view”.' : '共有設定を「リンクを知っている全員が閲覧可」にしてください。'}
                              </span>
                            </label>
                            <label className="block">
                              <span className="label">{en ? 'or upload KML' : 'または KML ファイル'}</span>
                              <input type="file" accept=".kml,application/vnd.google-earth.kml+xml" className="text-xs"
                                disabled={setZone.isPending}
                                onChange={(e) => { upload(l.id, e.target.files?.[0]); e.target.value = ''; }} />
                              <span className="block text-[10px] text-warmgray-400">
                                {en ? 'My Maps: ⋮ → Export to KML/KMZ → tick “Export to a .KML file”.' : 'マイマップ：⋮ →「KML/KMZ にエクスポート」→「.KML ファイルにエクスポート」にチェック。'}
                              </span>
                            </label>
                            {zone && (
                              <p className="text-[10px] text-warmgray-400 break-all">
                                {en ? 'Source: ' : '取得元：'}{l.housing?.zone_source}
                                <button type="button" disabled={setZone.isPending}
                                  onClick={() => setZone.mutate({ id: l.id, body: { clear: true } })}
                                  className="ml-3 font-bold text-warmgray-500 hover:text-red-600">
                                  {en ? 'Remove map' : '地図を外す'}
                                </button>
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </tbody>
              );
            })}
          </table>
        </div>
      )}
    </section>
  );
}
