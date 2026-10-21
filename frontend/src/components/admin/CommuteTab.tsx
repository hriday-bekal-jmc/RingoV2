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
import HolidayCalendar from './HolidayCalendar';
import { numericInputMode, decimalInputMode } from '../../utils/numericInputMode';

type HolidayKind = 'PUBLIC' | 'COMPANY' | 'WORKDAY';
interface Holiday { holiday_date: string; label: string; kind: HolidayKind }
/** Mirrors services/holidaySync.ts — the last 国民の祝日 sync run. */
interface HolidaySyncStatus {
  ran_at: string; ok: boolean; years: number[];
  added: number; updated: number; removed: number;
  /** 'YYYY: reason' for any year the feed was refused — a year not yet published, usually. */
  skipped: string[];
}

const KIND_LABEL: Record<HolidayKind, string> = {
  PUBLIC: '祝日', COMPANY: '会社休日', WORKDAY: '土日出勤',
};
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

const yen = (n: number) => `${Number(n).toLocaleString('ja-JP')}円`;
const bandLabel = (b: CommuteBand) =>
  b.max_km === null ? `${b.min_km}km以上` : `${b.min_km}km以上 ${b.max_km}km未満`;

export default function CommuteTab({ showToast }: Props) {
  const queryClient = useQueryClient();
  const { data: locations = [], isLoading } = useWorkLocations();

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
    onSuccess: () => { invalidateHolidays(); setNewLabel(''); showToast('登録しました'); },
    onError: () => showToast('登録に失敗しました', 'error'),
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
        ? '祝日は最新です'
        : `祝日を同期しました（追加 ${status.added} / 更新 ${status.updated} / 削除 ${status.removed}）`);
    },
    onError: (e: any) => showToast(
      `同期に失敗しました: ${e.response?.data?.error ?? e.message}`, 'error'),
  });

  const removeHoliday = useMutation({
    mutationFn: async (date: string) => (await apiClient.delete(`/admin/holidays/${date}`)).data,
    onSuccess: () => { invalidateHolidays(); showToast('休日を削除しました'); },
    onError: () => showToast('休日の削除に失敗しました', 'error'),
  });

  const saveBand = useMutation({
    mutationFn: async ({ locId, band, amount }: { locId: string; band: CommuteBand; amount: number }) =>
      (await apiClient.post(`/admin/work-locations/${locId}/bands`, {
        min_km: band.min_km, max_km: band.max_km, amount_yen: amount,
      })).data,
    onSuccess: () => { invalidate(); setEditing(null); showToast('通勤手当を更新しました'); },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      showToast(`更新に失敗しました: ${msg ?? ''}`, 'error');
    },
  });

  /* A 距離区分 is a shared scale across every 勤務地 — only the amounts differ, which
     is how the spec sheet is drawn. So editing / adding / removing a RANGE is a
     row operation applied to all locations at once, server-side and atomically. */
  const [editRange, setEditRange] = useState<{ minKm: number; min: string; max: string } | null>(null);
  const [addingBand, setAddingBand] = useState(false);
  const [newBand, setNewBand] = useState({ min: '', max: '' });

  const rowErr = (verb: string) => (err: unknown) => {
    const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
    showToast(`${verb}に失敗しました: ${msg ?? ''}`, 'error');
  };

  const saveRange = useMutation({
    mutationFn: async (v: { oldMin: number; min: number; max: number | null }) =>
      (await apiClient.patch(`/admin/bands/row/${v.oldMin}`, { min_km: v.min, max_km: v.max })).data,
    onSuccess: () => { invalidate(); setEditRange(null); showToast('区分を更新しました'); },
    onError: rowErr('更新'),
  });

  const addBandRow = useMutation({
    mutationFn: async (v: { min: number; max: number | null }) =>
      (await apiClient.post('/admin/bands/row', { min_km: v.min, max_km: v.max })).data,
    onSuccess: () => { invalidate(); setAddingBand(false); setNewBand({ min: '', max: '' }); showToast('区分を追加しました'); },
    onError: rowErr('追加'),
  });

  const deleteBandRow = useMutation({
    mutationFn: async (minKm: number) => (await apiClient.delete(`/admin/bands/row/${minKm}`)).data,
    onSuccess: () => { invalidate(); showToast('区分を削除しました'); },
    onError: rowErr('削除'),
  });

  /** '' in the max box means "and above" — the open-ended top band. */
  const parseMax = (v: string): number | null => (v.trim() === '' ? null : Number(v));

  const commit = (loc: WorkLocation, band: CommuteBand) => {
    const n = Number(amountDraft);
    if (!Number.isFinite(n) || n < 0) { showToast('金額が不正です', 'error'); return; }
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
          <h2 className="text-lg font-bold text-warmgray-800">勤務地</h2>
          <p className="text-xs text-warmgray-400 mt-0.5">
            会社所在地は通勤距離の自動計算で目的地として使用されます。支給上限額は公共交通機関の
            定期代日割りの上限です。
          </p>
        </header>
        <WorkLocationsPanel showToast={showToast} embedded />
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
            <h2 className="text-lg font-bold text-warmgray-800">距離に応じた通勤手当</h2>
            <p className="text-xs text-warmgray-400 mt-0.5">
              徒歩・自転車・車で通勤する場合の金額です。距離区分は全勤務地で共通です。
            </p>
          </div>
          <button
            type="button"
            onClick={() => setCompare((v) => !v)}
            className={`shrink-0 text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors ${
              compare ? 'bg-ringo-500 text-white' : 'bg-surface-100 text-warmgray-500 hover:bg-surface-200'}`}
          >
            {compare ? '編集に戻る' : '比較表示'}
          </button>
        </header>

        {isLoading ? (
          <p className="text-xs text-warmgray-400 py-4 text-center">読み込み中…</p>
        ) : locations.length === 0 ? (
          <p className="text-xs text-warmgray-400 py-4 text-center">勤務地が登録されていません。</p>
        ) : compare ? (
          /* Read-only comparison. Still one column per 勤務地, but nothing here is
             clickable, so it can scroll sideways without costing anyone an edit. */
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-max">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-widest text-warmgray-400">
                  <th className="py-2 pr-4 whitespace-nowrap">距離</th>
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
                    {loc.name}：支給上限額 {yen(loc.cap_yen)}
                  </p>
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-[11px] uppercase tracking-widest text-warmgray-400">
                        <th className="py-2 pr-4">距離</th>
                        <th className="py-2 pr-4 text-right whitespace-nowrap">{loc.name}の金額</th>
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
                                  <span className="text-[11px] text-warmgray-400">km以上</span>
                                  <input className="input w-16 text-right tabular-nums" inputMode={decimalInputMode()} placeholder="∞"
                                    value={editRange.max}
                                    onChange={(e) => setEditRange({ ...editRange, max: e.target.value })} />
                                  <span className="text-[11px] text-warmgray-400">km未満</span>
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
                                    className="text-xs font-bold text-ringo-600 hover:text-ringo-700">保存</button>
                                  <button type="button" onClick={() => setEditRange(null)}
                                    className="ml-2 text-xs text-warmgray-400 hover:text-warmgray-700">取消</button>
                                </>
                              ) : (
                                <>
                                  {/* A 区分 edit hits every 勤務地 — the scale is shared,
                                      so the labels say so rather than surprising. */}
                                  <button type="button"
                                    title="距離区分を変更（全勤務地共通）"
                                    onClick={() => setEditRange({
                                      minKm: row.min_km, min: String(row.min_km),
                                      max: row.max_km === null ? '' : String(row.max_km),
                                    })}
                                    className="text-xs font-semibold text-warmgray-500 hover:text-ringo-600">区分</button>
                                  <button type="button"
                                    title="この距離区分を全勤務地から削除"
                                    onClick={() => deleteBandRow.mutate(row.min_km)}
                                    className="ml-2 text-xs font-semibold text-warmgray-400 hover:text-red-500">削除</button>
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
                              <span className="text-[11px] text-warmgray-400">km以上</span>
                              <input className="input w-16 text-right tabular-nums" inputMode={decimalInputMode()} placeholder="∞"
                                value={newBand.max} onChange={(e) => setNewBand({ ...newBand, max: e.target.value })} />
                              <span className="text-[11px] text-warmgray-400">km未満</span>
                            </div>
                          </td>
                          <td className="py-2 pr-4 text-[11px] text-warmgray-400 text-right">全勤務地に0円で追加</td>
                          <td className="py-2 text-right whitespace-nowrap">
                            <button type="button" disabled={newBand.min.trim() === ''}
                              onClick={() => addBandRow.mutate({ min: Number(newBand.min), max: parseMax(newBand.max) })}
                              className="text-xs font-bold text-ringo-600 hover:text-ringo-700 disabled:opacity-30">保存</button>
                            <button type="button" onClick={() => { setAddingBand(false); setNewBand({ min: '', max: '' }); }}
                              className="ml-2 text-xs text-warmgray-400 hover:text-warmgray-700">取消</button>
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
                      距離区分を追加
                    </button>
                  )}
                </>
              );
            })()}
          </>
        )}
      </section>

      {/* ── 3. 会社休日カレンダー ──────────────────────────────────────────── */}
      <section className="card">
        <header className="mb-3 flex items-start justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-warmgray-800">会社休日カレンダー</h2>
            <p className="text-xs text-warmgray-400 mt-0.5">
              変更月度の所定労働日数・変更前の日数の自動計算に使用します。これらは支給額の
              除数になるため、祝日の登録漏れはそのまま支給額のずれになります。
            </p>
            <p className="text-[11px] text-warmgray-400 mt-1">
              国民の祝日は毎月自動で同期されます（会社休日は対象外）。
              {syncStatus?.status && (
                <span className="ml-1 tabular-nums">
                  最終同期: {new Date(syncStatus.status.ran_at).toLocaleString('ja-JP')}
                  {syncStatus.status.skipped.length > 0 && (
                    <span className="text-amber-600 font-semibold ml-1">
                      （一部スキップ）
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
            title="国民の祝日を今すぐ取得します。会社休日には影響しません。"
            className="shrink-0 text-xs px-3 py-1.5 rounded-lg font-semibold border
                       bg-white/60 text-warmgray-600 border-warmgray-300/70
                       hover:bg-warmgray-100 hover:text-warmgray-800
                       disabled:opacity-50 transition-colors"
          >
            {syncHolidays.isPending ? '同期中…' : '祝日を同期'}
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
                  className="text-xs text-warmgray-400 hover:text-warmgray-700">閉じる</button>
              </div>

              {existing ? (
                <>
                  <p className="text-xs text-warmgray-600">
                    {KIND_LABEL[existing.kind]}：{existing.label}
                  </p>
                  <button type="button"
                    onClick={() => { removeHoliday.mutate(selectedDate); setSelectedDate(''); }}
                    className="w-full rounded-lg border border-warmgray-200 text-xs font-semibold text-warmgray-500 hover:text-red-600 hover:border-red-200 py-2 transition-colors">
                    この登録を削除
                  </button>
                </>
              ) : (
                <>
                  <input
                    className="input"
                    autoFocus
                    placeholder={isWeekend ? '例）休日出勤' : '例）年末年始休暇'}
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
                        土日出勤として登録
                      </button>
                    ) : (
                      <button type="button" disabled={!newLabel.trim()}
                        onClick={() => addHoliday.mutate({ date: selectedDate, label: newLabel.trim(), kind: 'COMPANY' })}
                        className="flex-1 rounded-lg bg-ringo-500 text-white text-xs font-bold py-2 hover:bg-ringo-600 disabled:opacity-30 transition-colors">
                        会社休日として登録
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
              {k === 'ALL' ? 'すべて' : k === 'WEEKEND' ? `土日（${calMonth + 1}月）` : KIND_LABEL[k]}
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
                      {w.dow === 0 ? '日' : '土'}
                    </td>
                    <td className="py-1.5 pr-3">
                      {w.override ? (
                        <span className={`text-[10px] px-1.5 py-0.5 rounded ${KIND_CHIP[w.override.kind]}`}>
                          {KIND_LABEL[w.override.kind]}：{w.override.label}
                        </span>
                      ) : (
                        <span className="text-[10px] text-warmgray-400">休日（既定）</span>
                      )}
                    </td>
                    <td className="py-1.5 text-right">
                      {w.override ? (
                        <button type="button"
                          onClick={(e) => { e.stopPropagation(); removeHoliday.mutate(w.date); }}
                          className="text-xs text-warmgray-400 hover:text-red-500">解除</button>
                      ) : (
                        <span className="text-[10px] text-warmgray-300">クリックで編集</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : visibleHolidays.length === 0 ? (
          <p className="text-xs text-warmgray-400 py-2">該当する登録がありません。</p>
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
                        {KIND_LABEL[h.kind]}
                      </span>
                    </td>
                    <td className="py-1.5 text-right">
                      <button type="button"
                        onClick={(e) => { e.stopPropagation(); removeHoliday.mutate(h.holiday_date); }}
                        className="text-xs text-warmgray-400 hover:text-red-500">削除</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
