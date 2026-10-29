import { useState, useCallback, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import NumberInput from '../components/forms/NumberInput';
import { useInfiniteQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { useScrollEnd } from '../hooks/useScrollEnd';
import { useDelayedLoading } from '../hooks/useDelayedLoading';
import { Link, useSearchParams } from 'react-router-dom';
import ConfirmDialog from '../components/common/ConfirmDialog';
import Toast, { useToast } from '../components/common/Toast';
import apiClient from '../services/apiClient';
import Layout from '../components/common/Layout';
import RingoLoader from '../components/common/RingoLoader';
import CalendarPicker from '../components/forms/CalendarPicker';
import { Sk } from '../components/common/Skeleton';
import { ErrorPanel } from '../components/common/QueryState';
import { useLang } from '../context/LanguageContext';
import { useScrollLock } from '../hooks/useScrollLock';
import { badgeClass, statusLabelKey } from '../utils/statusStyles';

// File URLs are same-origin (vite proxy /api in dev, reverse proxy in prod) — no base prefix needed

// ── Types ─────────────────────────────────────────────────────────────────────
interface Settlement {
  settlement_id: string;
  application_id: string;
  application_number: string | null;
  app_status: string;
  settlement_status: string;
  expected_amount: number;
  actual_amount: number;          // final amount = adjusted_amount ?? recompute(settlement_data)
  submitted_amount: number;       // original applicant-submitted amount
  is_adjusted: boolean;
  adjusted_amount: number | null;
  adjustment_reason: string | null;
  adjusted_at: string | null;
  adjusted_by_name: string | null;
  version: number;
  currency: string;
  transfer_date: string | null;
  accounting_note: string | null;
  processed_at: string | null;
  created_at: string;
  settlement_submitted_at: string | null;
  template_name: string;
  applicant_name: string;
  department_name: string;
  can_approve: boolean;   // legacy — no longer used in UI
  can_close: boolean;     // true when app_status = SETTLEMENT_APPROVED
  pending_step_id: string | null;
  pending_step_label: string | null;
  pending_approver_name: string | null;
}

// ── Status badge ──────────────────────────────────────────────────────────────
// ── Inline transfer date editor ────────────────────────────────────────────────
function DateEditor({
  settlementId,
  currentDate,
  currentNote,
  t,
}: {
  settlementId: string;
  currentDate: string | null;
  currentNote: string | null;
  t: (k: any) => string;
}) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [date, setDate] = useState(currentDate ?? '');
  const [note, setNote] = useState(currentNote ?? '');

  const mutation = useMutation({
    mutationFn: async () =>
      (
        await apiClient.patch(`/accounting/settlements/${settlementId}`, {
          transfer_date: date || null,
          accounting_note: note,
        })
      ).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['accountingSettlements'] });
      setEditing(false);
    },
  });

  if (!editing) {
    return (
      <button
        onClick={() => setEditing(true)}
        className={`text-xs font-semibold px-2 py-1 rounded-lg transition-colors ${
          currentDate
            ? 'text-teal-700 bg-teal-50 border border-teal-200/60 hover:bg-teal-100'
            : 'text-warmgray-400 hover:text-ringo-500'
        }`}
      >
        {currentDate
          ? new Date(currentDate).toLocaleDateString('ja-JP')
          : '— ' + t('accounting_transfer_date_ph')}
      </button>
    );
  }

  return (
    <div className="flex flex-col gap-2 min-w-[210px] p-3 bg-white/80 rounded-xl border border-white/90 shadow-sm backdrop-blur-sm animate-scale-in">
      <div className="space-y-1.5">
        <label className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400">{t('accounting_col_transfer')}</label>
        <input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          className="input-date w-full"
        />
      </div>
      <div className="space-y-1.5">
        <label className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400">{t('accounting_note_ph')}</label>
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t('accounting_note_ph')}
          className="input text-xs py-1.5 px-2.5"
        />
      </div>
      <div className="flex gap-2 pt-0.5">
        <button
          onClick={() => mutation.mutate()}
          disabled={mutation.isPending}
          className="flex-1 btn-primary text-xs py-1.5 px-3 flex items-center justify-center gap-1.5"
        >
          {mutation.isPending ? (
            <><svg className="animate-spin w-3 h-3" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"/></svg>{t('accounting_saving')}</>
          ) : (
            <><svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5"/></svg>{t('accounting_save_date')}</>
          )}
        </button>
        <button
          onClick={() => { setEditing(false); setDate(currentDate ?? ''); setNote(currentNote ?? ''); }}
          className="btn-ghost text-xs py-1.5 px-2"
        >
          {t('btn_cancel')}
        </button>
      </div>
      {mutation.isError && (
        <p className="text-[11px] text-ringo-500 flex items-center gap-1"><span>⚠</span> 保存に失敗しました</p>
      )}
    </div>
  );
}

// ── Amount adjuster (soumu correction before close) ──────────────────────────
// Opens a small panel to override the final settlement total without returning
// the application. Reason required; optional applicant notification. Optimistic-
// locked via `version` — a stale edit gets a 409 and prompts a refresh.
function AmountAdjuster({
  settlement,
  fmt,
  lang,
}: {
  settlement: Settlement;
  fmt: (n: number | null | undefined) => string;
  lang: string;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen]     = useState(false);
  const [amount, setAmount] = useState(String(settlement.actual_amount ?? 0));
  const [reason, setReason] = useState('');
  const [notify, setNotify] = useState(true);
  const [conflict, setConflict] = useState(false);

  const reset = () => {
    setAmount(String(settlement.actual_amount ?? 0));
    setReason('');
    setNotify(true);
    setConflict(false);
  };

  const mutation = useMutation({
    mutationFn: async () =>
      (await apiClient.patch(`/accounting/settlements/${settlement.settlement_id}/amount`, {
        adjusted_amount:   Number(amount),
        adjustment_reason: reason.trim(),
        notify_applicant:  notify,
        version:           settlement.version,
      })).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['accountingSettlements'] });
      setOpen(false);
      reset();
    },
    onError: (err: any) => {
      if (err?.response?.status === 409) setConflict(true);
    },
  });

  const numAmount = Number(amount);
  const valid = isFinite(numAmount) && numAmount >= 0 && reason.trim().length > 0;
  const changed = numAmount !== Number(settlement.actual_amount);
  const delta = numAmount - Number(settlement.actual_amount);

  useScrollLock(open);

  return (
    <>
      <button
        onClick={() => { reset(); setOpen(true); }}
        className="text-[11px] font-semibold text-warmgray-400 hover:text-ringo-500 transition-colors inline-flex items-center gap-1"
      >
        <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931z" />
        </svg>
        {lang === 'en' ? 'Adjust' : '金額を調整'}
      </button>

      {open && createPortal(
        <div className="fixed inset-0 z-dialog flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-warmgray-900/50 backdrop-blur-sm" onClick={() => { setOpen(false); reset(); }} />
          <div className="relative glass rounded-3xl shadow-2xl w-full max-w-sm p-6 space-y-5 animate-scale-in text-left">
            {/* Header */}
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-2xl bg-sky-100 flex items-center justify-center text-sky-600 shrink-0">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931z" />
                </svg>
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-warmgray-800">{lang === 'en' ? 'Adjust amount' : '精算金額の調整'}</h3>
                <p className="text-xs text-warmgray-500 mt-0.5 truncate">
                  {settlement.application_number ?? ''} ・ {settlement.applicant_name}
                </p>
              </div>
            </div>

            {/* Original → New summary */}
            <div className="flex items-center justify-between rounded-2xl bg-surface-50/70 border border-white/70 px-4 py-3">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400">{lang === 'en' ? 'Original' : '調整前'}</p>
                <p className="text-sm font-semibold tabular-nums text-warmgray-500">{fmt(settlement.actual_amount)}</p>
              </div>
              <svg className="w-4 h-4 text-warmgray-300 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3" />
              </svg>
              <div className="text-right">
                <p className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400">{lang === 'en' ? 'New' : '調整後'}</p>
                <p className="text-sm font-bold tabular-nums text-sky-700">{valid || changed ? fmt(numAmount) : '—'}</p>
                {changed && (
                  <p className={`text-[10px] font-semibold tabular-nums ${delta > 0 ? 'text-ringo-500' : 'text-emerald-600'}`}>
                    {delta > 0 ? '+' : ''}{fmt(delta)}
                  </p>
                )}
              </div>
            </div>

            {/* New amount */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400">
                {lang === 'en' ? 'New amount (¥)' : '調整後金額（円）'}
              </label>
              {/* text, not type="number" — that flips the Windows IME to 英数 (NumberInput). */}
              <NumberInput
                value={amount}
                onChange={(v) => setAmount(v === '' ? '' : String(v))}
              />
            </div>

            {/* Reason */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400">
                {lang === 'en' ? 'Reason (required)' : '調整理由（必須）'}
              </label>
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={3}
                placeholder={lang === 'en' ? 'e.g. receipt #3 recalculated' : '例）領収書③の再計算により修正'}
                className="input resize-none"
              />
            </div>

            {/* Notify toggle */}
            <label className="flex items-center gap-2.5 text-sm font-medium text-warmgray-600 cursor-pointer">
              <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="rounded w-4 h-4" />
              {lang === 'en' ? 'Notify applicant by email' : '申請者にメールで通知する'}
            </label>

            {/* Errors */}
            {conflict && (
              <p className="text-xs text-amber-600 flex items-center gap-1.5 bg-amber-50 border border-amber-200/60 rounded-lg px-3 py-2">
                <span>⚠</span>
                {lang === 'en' ? 'Updated by someone else — please refresh.' : '他のユーザーが更新しました。再読み込みしてください。'}
              </p>
            )}
            {mutation.isError && !conflict && (
              <p className="text-xs text-ringo-500 flex items-center gap-1.5">
                <span>⚠</span>{(mutation.error as any)?.response?.data?.error ?? '保存に失敗しました'}
              </p>
            )}

            {/* Actions */}
            <div className="flex flex-col gap-2 pt-1">
              <button
                onClick={() => mutation.mutate()}
                disabled={mutation.isPending || !valid || !changed}
                className="btn-primary flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {mutation.isPending ? (
                  <><svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"/></svg>{lang === 'en' ? 'Saving…' : '保存中…'}</>
                ) : (lang === 'en' ? 'Save adjustment' : '調整を保存')}
              </button>
              <button
                onClick={() => { setOpen(false); reset(); }}
                className="btn-ghost text-warmgray-500"
              >
                {lang === 'en' ? 'Cancel' : 'キャンセル'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}


// ── Settlement close button (Phase 2 — gated on transfer_date) ────────────────
// Called only when app_status = SETTLEMENT_APPROVED (workflow fully done).
function CloseButton({
  settlementId,
  transferDate,
}: {
  settlementId: string;
  transferDate: string | null;
}) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async () =>
      (await apiClient.post(`/accounting/settlements/${settlementId}/close`, {})).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['accountingSettlements'] });
      queryClient.invalidateQueries({ queryKey: ['myApplications'] });
    },
  });

  const missingDate = !transferDate;
  const blocked = missingDate;

  if (mutation.isSuccess) {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200/60">
        <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
        </svg>
        完了
      </span>
    );
  }

  if (blocked) {
    const hints: string[] = [];
    if (missingDate) hints.push('振込日');
    return (
      <div className="group relative inline-block">
        <button
          disabled
          className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-surface-100/60 text-warmgray-400 border border-surface-200/60 cursor-not-allowed flex items-center gap-1.5 whitespace-nowrap"
        >
          <svg className="w-3 h-3 text-warmgray-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
          </svg>
          精算を締める
        </button>
        <div className="pointer-events-none absolute bottom-full left-0 mb-2 w-max max-w-[200px] opacity-0 group-hover:opacity-100 transition-opacity duration-150 z-20">
          <div className="bg-warmgray-800 text-white text-[11px] font-medium rounded-lg px-3 py-2 shadow-lg leading-relaxed">
            先に {hints.join('・')} を入力してください
            <div className="absolute top-full left-3 border-4 border-transparent border-t-warmgray-800" />
          </div>
        </div>
      </div>
    );
  }

  if (mutation.isError) {
    const msg = (mutation.error as Error).message;
    return (
      <div className="flex flex-col gap-1">
        <button
          onClick={() => mutation.mutate()}
          className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-teal-500 text-white hover:bg-teal-600 active:scale-[0.98] shadow-sm transition-all duration-150 flex items-center gap-1.5"
        >
          再試行
        </button>
        <p className="text-[10px] text-ringo-500 max-w-[120px]">{msg}</p>
      </div>
    );
  }

  return (
    <button
      onClick={() => mutation.mutate()}
      disabled={mutation.isPending}
      className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-teal-500 text-white hover:bg-teal-600 active:scale-[0.98] shadow-sm transition-all duration-150 disabled:opacity-60 flex items-center gap-1.5 whitespace-nowrap"
    >
      {mutation.isPending ? (
        <>
          <svg className="animate-spin w-3 h-3" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
          </svg>
          処理中…
        </>
      ) : (
        <>
          <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
          </svg>
          精算を締める
        </>
      )}
    </button>
  );
}

// ── Reusable filter row: label + segmented buttons ────────────────────────────
function FilterSegment<T extends string>({
  label, value, options, onChange, accent,
}: {
  label: string;
  value: T;
  options: { v: T; label: string }[];
  onChange: (v: T) => void;
  accent: string; // active-button background class
}) {
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="w-24 shrink-0 text-[11px] font-bold text-warmgray-500">{label}</span>
      <div className="flex gap-1.5 flex-wrap">
        {options.map((o) => (
          <button
            key={o.v}
            onClick={() => onChange(o.v)}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-all duration-150 ${
              value === o.v
                ? `${accent} text-white shadow-sm`
                : 'bg-white/60 text-warmgray-500 hover:bg-white/90 border border-white/80 backdrop-blur-sm'
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

// ── Main ──────────────────────────────────────────────────────────────────────
export default function Accounting() {
  const { t, lang } = useLang();
  const dateLocale = lang === 'en' ? 'en-US' : 'ja-JP';

  // ── Filter state — synced to URL so the view is bookmarkable/shareable and
  //    survives a refresh (industry standard for admin/reporting screens).
  //
  // Two independent date filters (最終承認日 + 振込日) plus a status filter, all
  // applied together. Defaults (per spec): 最終承認日=先月, 振込日=今月, 状態=精算中.
  type ApprovedPreset = 'ALL' | 'LAST_MONTH' | 'CUSTOM';
  type TransferPreset = 'ALL' | 'THIS_MONTH' | 'CUSTOM';
  const [searchParams, setSearchParams] = useSearchParams();

  const [filter, setFilter] = useState<'ALL' | 'PENDING' | 'DONE'>(
    (searchParams.get('status') as 'ALL' | 'PENDING' | 'DONE' | null) ?? 'PENDING', // default: 精算中
  );
  const [approvedPreset, setApprovedPreset] = useState<ApprovedPreset>(
    (searchParams.get('ap') as ApprovedPreset | null) ?? 'LAST_MONTH', // default: 先月
  );
  const [approvedFrom, setApprovedFrom] = useState(searchParams.get('af') ?? '');
  const [approvedTo,   setApprovedTo]   = useState(searchParams.get('at') ?? '');
  const [transferPreset, setTransferPreset] = useState<TransferPreset>(
    (searchParams.get('tp') as TransferPreset | null) ?? 'ALL', // default: 全て
  );
  const [transferFrom, setTransferFrom] = useState(searchParams.get('tf') ?? '');
  const [transferTo,   setTransferTo]   = useState(searchParams.get('tt') ?? '');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const queryClient = useQueryClient();
  /* The page used window.alert for every outcome — an OS dialog in the middle of a
     warm-palette app, blocking the thread, and unstyleable. Toast is what the rest
     of the app uses and it portals to <body> so the glass cards cannot trap it. */
  const { toast, show: showToast, dismiss: dismissToast } = useToast();

  // Keep the URL in sync (replace, not push — filter tweaks shouldn't spam history).
  // Only non-default values are written, so the default view has a clean URL.
  useEffect(() => {
    const next = new URLSearchParams();
    if (filter !== 'PENDING') next.set('status', filter);
    if (approvedPreset !== 'LAST_MONTH') next.set('ap', approvedPreset);
    if (approvedPreset === 'CUSTOM' && approvedFrom) next.set('af', approvedFrom);
    if (approvedPreset === 'CUSTOM' && approvedTo)   next.set('at', approvedTo);
    if (transferPreset !== 'ALL') next.set('tp', transferPreset);
    if (transferPreset === 'CUSTOM' && transferFrom) next.set('tf', transferFrom);
    if (transferPreset === 'CUSTOM' && transferTo)   next.set('tt', transferTo);
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, approvedPreset, approvedFrom, approvedTo, transferPreset, transferFrom, transferTo]);

  // Resolve each preset into concrete inclusive YYYY-MM-DD bounds sent to the API.
  const { apiApprovedFrom, apiApprovedTo, apiTransferFrom, apiTransferTo } = useMemo(() => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const monthBounds = (offset: number) => ({
      from: iso(new Date(now.getFullYear(), now.getMonth() + offset, 1)),
      to:   iso(new Date(now.getFullYear(), now.getMonth() + offset + 1, 0)),
    });
    const lastMonth = monthBounds(-1);
    const thisMonth = monthBounds(0);
    return {
      apiApprovedFrom: approvedPreset === 'LAST_MONTH' ? lastMonth.from : approvedPreset === 'CUSTOM' ? approvedFrom : '',
      apiApprovedTo:   approvedPreset === 'LAST_MONTH' ? lastMonth.to   : approvedPreset === 'CUSTOM' ? approvedTo   : '',
      apiTransferFrom: transferPreset === 'THIS_MONTH' ? thisMonth.from : transferPreset === 'CUSTOM' ? transferFrom : '',
      apiTransferTo:   transferPreset === 'THIS_MONTH' ? thisMonth.to   : transferPreset === 'CUSTOM' ? transferTo   : '',
    };
  }, [approvedPreset, approvedFrom, approvedTo, transferPreset, transferFrom, transferTo]);

  const PAGE = 25;
  const {
    data,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading,
    isFetching,
    isError,
    error,
    refetch,
  } = useInfiniteQuery<{ items: Settlement[]; hasMore: boolean; offset: number; total: number | null; nextCursor?: string | null }>({
    // Status + both date ranges are server-side filters — CSV export must match
    // exactly what's on screen, so all of them drive the query, not just display.
    queryKey: ['accountingSettlements', filter, apiApprovedFrom, apiApprovedTo, apiTransferFrom, apiTransferTo],
    queryFn: async ({ pageParam = null }) => {
      const params = new URLSearchParams({ filter, limit: String(PAGE) });
      if (apiApprovedFrom) params.set('approved_from', apiApprovedFrom);
      if (apiApprovedTo)   params.set('approved_to',   apiApprovedTo);
      if (apiTransferFrom) params.set('transfer_from', apiTransferFrom);
      if (apiTransferTo)   params.set('transfer_to',   apiTransferTo);
      if (pageParam)       params.set('cursor',        encodeURIComponent(String(pageParam)));
      return (await apiClient.get(`/accounting/settlements?${params}`)).data;
    },
    initialPageParam: null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 30_000,
    // Keep old data visible while new date/filter fetch runs — no full spinner flash
    placeholderData: keepPreviousData,
  });

  const showLoader = useDelayedLoading(isLoading);

  const filtered = data?.pages.flatMap(p => p.items) ?? [];
  const totalCount = data?.pages[0]?.total ?? filtered.length;

  // Reset selection whenever active filters change (data set changes → old selection stale)
  useEffect(() => {
    setSelected(new Set());
  }, [filter, apiApprovedFrom, apiApprovedTo, apiTransferFrom, apiTransferTo]);

  const sentinelRef = useScrollEnd(
    useCallback(() => { if (hasNextPage && !isFetchingNextPage) fetchNextPage(); }, [hasNextPage, isFetchingNextPage, fetchNextPage]),
    hasNextPage ?? false,
  );

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (selected.size === filtered.length && filtered.length > 0) {
      setSelected(new Set());
    } else {
      setSelected(new Set(filtered.map((s) => s.settlement_id)));
    }
  };

  // CSV export — async via worker. Flow:
  //   1. POST /export → { jobId }
  //   2. Poll GET /:jobId every 1.5s until status=ready (or failed)
  //   3. Trigger browser download via hidden anchor on /download URL
  // Avoids blocking the UI, avoids OOM on big exports.
  //
  // Nothing manually checked → export the FULL current filtered view (status +
  // date basis/range), not just loaded rows — matches "フィルタをかけた状態の
  //一覧で出力する". Checked rows always take precedence (explicit selection).
  const [csvBusy, setCsvBusy] = useState(false);

  const downloadCSV = async () => {
    if (csvBusy) return;
    setCsvBusy(true);

    try {
      const body: Record<string, unknown> = {};
      if (selected.size > 0) {
        body.ids = [...selected];
      } else {
        body.selectAll = true;
        body.filter    = filter;
        if (apiApprovedFrom) body.approvedFrom = apiApprovedFrom;
        if (apiApprovedTo)   body.approvedTo   = apiApprovedTo;
        if (apiTransferFrom) body.transferFrom = apiTransferFrom;
        if (apiTransferTo)   body.transferTo   = apiTransferTo;
      }
      const enq = await apiClient.post('/accounting/settlements/csv/export', body);
      const jobId = enq.data?.jobId as string;
      if (!jobId) throw new Error('jobId missing in response');

      // Poll status — cap at 60 attempts (90s)
      let status = 'queued';
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        const s = await apiClient.get(`/accounting/settlements/csv/${jobId}`);
        status = s.data.status;
        if (status === 'ready' || status === 'failed') break;
      }

      if (status !== 'ready') {
        showToast(status === 'failed' ? 'CSVエクスポートに失敗しました' : 'CSVの生成がタイムアウトしました', 'error');
        return;
      }

      // Trigger download
      const a = document.createElement('a');
      a.href = `/api/accounting/settlements/csv/${jobId}/download`;
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      console.error('[CSV] download failed', err);
      showToast('CSVエクスポートに失敗しました', 'error');
    } finally {
      setCsvBusy(false);
    }
  };

  const fmt = (n: number | null | undefined) =>
    n != null ? `¥${Number(n).toLocaleString('ja-JP')}` : '—';

  /* ── 一括確定 / 振込予定日の一括変更 ──────────────────────────────
     Reuses the `selected` Set the CSV export already drives — the checkboxes, the
     select-all header and the per-row boxes were all here already and had exactly one
     consumer. */
  const [batchBusy,   setBatchBusy]   = useState(false);
  const [bulkDate,    setBulkDate]    = useState('');
  const [closePreview, setClosePreview] = useState<
    { selected: number; eligible: number; ineligible: number; missing_date: string[] } | null>(null);
  /* Rows that cannot be confirmed yet, named. Shown in the bar itself rather than as a
     toast, because a toast disappears after 3.5s and this is a list the operator works
     through — it has to stay put while they fix each one. */
  const [blockedBy, setBlockedBy] = useState<string[] | null>(null);

  /* 一括確定 closes exactly what is ticked — no shared-date requirement. Rows with
     different 振込予定日, or none at all, can be confirmed together; the only thing
     deciding eligibility is whether the settlement finished its route, and the server
     re-checks that under a row lock before closing anything. */

  /* keepSelection: setting a date and then confirming those same rows is the normal
     monthly flow, and clearing in between forced the operator to re-tick every one.
     Closing DOES clear — those rows are finished. */
  const refreshAfterBatch = (keepSelection = false) => {
    queryClient.invalidateQueries({ queryKey: ['accountingSettlements'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard', 'summary'] });
    if (!keepSelection) setSelected(new Set());
  };

  /* Ask the SERVER how many rows this date covers before confirming. The batch closes
     everything sharing the date — including rows far beyond the page the operator can
     see — so a count taken from `filtered` would understate what the button does. This
     dialog is the whole safety net for the batch rule. */
  const openCloseBatch = async () => {
    if (selected.size === 0 || batchBusy) return;
    setBatchBusy(true);
    setBlockedBy(null);
    try {
      const r = await apiClient.post(
        '/accounting/settlements/close-batch/preview', { ids: [...selected] });
      const p = r.data as { missing_date: string[]; eligible: number };
      /* A 振込予定日 is required to close — the per-row 確定 button has always refused
         without one. Stop here and NAME the rows instead of opening a dialog that
         would only fail: the server refuses the whole batch for one dateless row. */
      if (p.missing_date.length > 0) { setBlockedBy(p.missing_date); return; }
      if (p.eligible === 0) { setBlockedBy([]); return; }
      setClosePreview(r.data);
    } catch {
      showToast('対象件数の取得に失敗しました', 'error');
    } finally {
      setBatchBusy(false);
    }
  };

  const runCloseBatch = async () => {
    if (!closePreview) return;
    setBatchBusy(true);
    try {
      const r = await apiClient.post('/accounting/settlements/close-batch',
        { ids: [...selected] });
      setClosePreview(null);
      refreshAfterBatch();
      showToast(r.data.message);
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { error?: string } } })?.response?.data?.error;
      showToast(msg ?? '一括確定に失敗しました', 'error');
    } finally {
      setBatchBusy(false);
    }
  };

  /* Acts on the EXPLICIT selection, not on everything sharing a date: moving a payment
     run is a selective act, closing one is not. */
  const applyBulkDate = async () => {
    if (!bulkDate || selected.size === 0 || batchBusy) return;
    setBatchBusy(true);
    try {
      const r = await apiClient.patch('/accounting/settlements/transfer-date',
        { ids: [...selected], transfer_date: bulkDate });
      setBulkDate('');
      setBlockedBy(null);        // dates just changed — the old complaint is stale
      refreshAfterBatch(true);   // keep them ticked so 一括確定 can follow
      showToast(r.data.skipped > 0
        ? `${r.data.message}（確定済み${r.data.skipped}件は対象外）`
        : r.data.message);
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { error?: string } } })?.response?.data?.error;
      showToast(msg ?? '振込予定日の一括変更に失敗しました', 'error');
    } finally {
      setBatchBusy(false);
    }
  };

  return (
    <Layout title={t('title_accounting')}>
      {toast && <Toast message={toast.message} type={toast.type} onDismiss={dismissToast} />}
      <div className="max-w-[1800px] mx-auto space-y-6">

        {/* Header */}
        <div className="animate-fade-up flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
          <div>
            <p className="section-title mb-0">{t('title_accounting')}</p>
            <p className="text-sm text-warmgray-400 mt-1">{t('accounting_subtitle')}</p>
          </div>
          <button
            onClick={downloadCSV}
            className="btn-outline text-xs flex items-center gap-1.5 self-start sm:self-auto"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            {t('accounting_export_csv')}
            {selected.size > 0
              ? ` (${t('accounting_export_selected')} ${selected.size})`
              : ` (${totalCount})`}
          </button>
        </div>

        {/* Filter bar — three independent filters, all applied together (AND) */}
        <div className="animate-fade-up card !p-4 space-y-2.5">

          {/* 最終承認日 (last approval date) */}
          <div className="flex items-center gap-2 flex-wrap">
            <FilterSegment<ApprovedPreset>
              label={lang === 'en' ? 'Last approved' : '最終承認日'}
              value={approvedPreset}
              onChange={setApprovedPreset}
              accent="bg-teal-600"
              options={[
                { v: 'ALL',        label: lang === 'en' ? 'All' : '全て' },
                { v: 'LAST_MONTH', label: lang === 'en' ? 'Last month' : '先月' },
                { v: 'CUSTOM',     label: lang === 'en' ? 'Custom' : 'カスタム' },
              ]}
            />
            {approvedPreset === 'CUSTOM' && (
              <div className="flex items-center gap-2 animate-scale-in">
                <div className="w-40"><CalendarPicker value={approvedFrom} onChange={setApprovedFrom} /></div>
                <span className="text-warmgray-400 text-xs">—</span>
                <div className="w-40"><CalendarPicker value={approvedTo} onChange={setApprovedTo} /></div>
              </div>
            )}
          </div>

          {/* 振込日 (transfer date) */}
          <div className="flex items-center gap-2 flex-wrap">
            <FilterSegment<TransferPreset>
              label={lang === 'en' ? 'Transfer date' : '振込日'}
              value={transferPreset}
              onChange={setTransferPreset}
              accent="bg-ringo-500"
              options={[
                { v: 'ALL',        label: lang === 'en' ? 'All' : '全て' },
                { v: 'THIS_MONTH', label: lang === 'en' ? 'This month' : '今月' },
                { v: 'CUSTOM',     label: lang === 'en' ? 'Custom' : 'カスタム' },
              ]}
            />
            {transferPreset === 'CUSTOM' && (
              <div className="flex items-center gap-2 animate-scale-in">
                <div className="w-40"><CalendarPicker value={transferFrom} onChange={setTransferFrom} /></div>
                <span className="text-warmgray-400 text-xs">—</span>
                <div className="w-40"><CalendarPicker value={transferTo} onChange={setTransferTo} /></div>
              </div>
            )}
          </div>

          {/* 状態 (status) */}
          <FilterSegment<'ALL' | 'PENDING' | 'DONE'>
            label={lang === 'en' ? 'Status' : '状態'}
            value={filter}
            onChange={setFilter}
            accent="bg-warmgray-800"
            options={[
              { v: 'ALL',     label: t('accounting_filter_all') },
              { v: 'PENDING', label: t('accounting_filter_pending') },
              { v: 'DONE',    label: t('accounting_filter_done') },
            ]}
          />
        </div>

        {/* All loaded rows checked but more exist on server — CSV with a manual
            selection only exports checked rows, so clarify how to get everything. */}
        {!isLoading && hasNextPage && selected.size === filtered.length && filtered.length > 0 && (
          <div className="animate-fade-up flex items-center gap-3 px-4 py-3 rounded-2xl bg-blue-50/90 border border-blue-200/60 text-blue-700 text-xs font-semibold shadow-sm">
            <svg className="w-4 h-4 shrink-0 text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <span>
              {lang === 'en'
                ? `${filtered.length} of ${totalCount} loaded and selected — export will only include these.`
                : `${totalCount}件中${filtered.length}件を読み込み・選択中 — このままだと選択分のみ出力されます。`}
            </span>
            <button
              onClick={() => setSelected(new Set())}
              className="ml-auto whitespace-nowrap underline underline-offset-2 hover:text-blue-900 transition-colors"
            >
              {lang === 'en' ? `Clear to export all ${totalCount} →` : `解除して全${totalCount}件を出力 →`}
            </button>
          </div>
        )}

        {/* Selection toolbar — FLOATS over the list instead of sitting in the flow.
            As a block it pushed the whole table down the moment a row was ticked, so
            the row you just clicked moved out from under the cursor. Portalled to
            <body> so no ancestor's overflow or stacking context can clip it. */}
        {selected.size > 0 && createPortal(
          <div
            className="fixed bottom-0 left-0 right-0 z-[60] p-3 sm:p-4 pointer-events-none"
            style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom, 0px) + 52px)' }}
          >
            <div className="max-w-3xl mx-auto pointer-events-auto rounded-2xl bg-white/95 backdrop-blur shadow-xl border border-warmgray-200/80 p-3 space-y-2">
              {/* Named, and kept on screen while they fix each one. */}
              {blockedBy !== null && (
                <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
                  {blockedBy.length > 0 ? (
                    <>
                      <span className="font-bold">
                        {lang === 'en'
                          ? 'These need a scheduled transfer date before they can be confirmed:'
                          : '以下の精算は振込予定日を入力してから確定してください：'}
                      </span>
                      <span className="ml-1 font-mono">{blockedBy.join('、')}</span>
                    </>
                  ) : (
                    lang === 'en'
                      ? 'Nothing in this selection can be confirmed (not yet approved, or already confirmed).'
                      : '確定できる精算が選択されていません（承認完了前または確定済み）。'
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-bold text-warmgray-600">
              {lang === 'en' ? `${selected.size} selected` : `${selected.size}件選択中`}
            </span>

            {/* 一括確定 — one payment run, closed in one act. Only offered when the
                selection names exactly ONE 振込予定日, because that date IS the batch. */}
            <button
              onClick={openCloseBatch}
              disabled={batchBusy}
              className="btn-primary text-xs disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {lang === 'en' ? `Confirm ${selected.size}` : `${selected.size}件を一括確定`}
            </button>

            {/* 振込予定日の一括変更 */}
            <div className="flex items-center gap-2 ml-auto">
              <span className="text-[11px] font-semibold text-warmgray-500 whitespace-nowrap">
                {lang === 'en' ? 'Change date' : '振込予定日を変更'}
              </span>
              <div className="w-36"><CalendarPicker value={bulkDate} onChange={setBulkDate} /></div>
              <button
                onClick={applyBulkDate}
                disabled={!bulkDate || batchBusy}
                className="btn btn-ghost text-xs disabled:opacity-40"
              >
                {lang === 'en' ? 'Apply' : '適用'}
              </button>
              </div>
              <button
                onClick={() => { setSelected(new Set()); setBlockedBy(null); }}
                className="text-[11px] text-warmgray-400 hover:text-warmgray-700 underline"
              >
                {lang === 'en' ? 'Clear selection' : '選択を解除'}
              </button>
            </div>
          </div>
          </div>,
          document.body,
        )}

        {/* 一括確定 confirmation. The counts come from the SERVER — see openCloseBatch. */}
        {closePreview && (
          <ConfirmDialog
            isOpen
            title={lang === 'en' ? 'Close this payment run' : '精算を一括確定します'}
            message={
              (lang === 'en'
                ? `Confirm ${closePreview.eligible} of ${closePreview.selected} selected settlement(s). This cannot be undone.`
                : `選択中 ${closePreview.selected} 件のうち ${closePreview.eligible} 件を確定します。この操作は取り消せません。`)
              + (closePreview.ineligible > 0
                  ? (lang === 'en'
                      ? ` ${closePreview.ineligible} not yet approved or already closed will be skipped.`
                      : `（未承認・確定済み ${closePreview.ineligible} 件は対象外）`)
                  : '')
              /* No 「振込予定日が未入力」 note here any more: a dateless row now blocks
                 BEFORE this dialog opens, so by the time it is on screen every row in
                 the batch has a date. */
            }
            confirmLabel={lang === 'en' ? `Confirm ${closePreview.eligible}` : `${closePreview.eligible}件を確定`}
            confirmClass="btn-primary"
            onConfirm={() => void runCloseBatch()}
            onCancel={() => setClosePreview(null)}
          />
        )}

        {/* Table */}
        {/* Error is checked FIRST — a failed fetch also has zero rows, and falling
            through to the empty state made a load failure look like data loss. */}
        {isError ? (
          <ErrorPanel error={error} onRetry={() => void refetch()} />
        ) : showLoader ? (
          <div className="card !p-0 md:overflow-hidden">
            <div className="overflow-x-auto">
              <table className="table-base w-full min-w-[860px]">
                <thead>
                  <tr>
                    <th className="w-8"><Sk.Box w="w-4" h="h-4" className="rounded" /></th>
                    <th>{t('accounting_col_app')}</th>
                    <th>{t('accounting_col_applicant')}</th>
                    <th className="text-right">金額</th>
                    <th>振込情報</th>
                    <th>{t('accounting_col_status')}</th>
                    <th>精算処理</th>
                    <th className="w-10">{t('col_detail')}</th>
                  </tr>
                </thead>
                <tbody className="md:divide-y md:divide-white/20">
                  {[...Array(8)].map((_, i) => (
                    <tr key={i}>
                      <td><Sk.Box w="w-4" h="h-4" className="rounded" /></td>
                      <td>
                        <div className="space-y-1.5">
                          <Sk.Line w={i % 3 === 0 ? 'w-24' : i % 3 === 1 ? 'w-20' : 'w-28'} h="h-3" />
                          <Sk.Line w="w-16" h="h-2.5" />
                          <Sk.Line w="w-12" h="h-2" />
                        </div>
                      </td>
                      <td>
                        <div className="space-y-1.5">
                          <Sk.Line w="w-20" h="h-3" />
                          <Sk.Line w="w-16" h="h-2.5" />
                        </div>
                      </td>
                      <td>
                        <div className="flex flex-col items-end gap-1">
                          <Sk.Line w="w-16" h="h-2.5" />
                          <Sk.Line w="w-20" h="h-3.5" />
                        </div>
                      </td>
                      <td>
                        <div className="space-y-1.5">
                          <Sk.Line w="w-20" h="h-3" />
                          <Sk.Line w="w-24" h="h-3" />
                        </div>
                      </td>
                      <td><Sk.Badge w="w-16" /></td>
                      <td><Sk.Badge w="w-16" /></td>
                      <td><Sk.Line w="w-6" h="h-3" /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : isLoading ? null /* loader-delay window — blank, never flash "no data" while fetching */ : filtered.length === 0 ? (
          <div className="card flex flex-col items-center justify-center py-20 gap-4 text-warmgray-400">
            <span className="text-5xl">📭</span>
            <p className="text-sm font-medium">{t('accounting_no_items')}</p>
            {(approvedPreset !== 'ALL' || transferPreset !== 'ALL') && (
              <>
                <p className="text-xs text-warmgray-400 -mt-2">
                  {lang === 'en'
                    ? 'Date filters are active — try widening the range.'
                    : '日付フィルタが有効です。範囲を広げてみてください。'}
                </p>
                <button
                  onClick={() => { setApprovedPreset('ALL'); setTransferPreset('ALL'); }}
                  className="btn-outline text-xs"
                >
                  {lang === 'en' ? 'Clear date filters' : '日付フィルタを解除'}
                </button>
              </>
            )}
          </div>
        ) : (
          <div className={`card !p-0 md:overflow-hidden animate-fade-up transition-opacity duration-200 ${isFetching && !isFetchingNextPage ? 'opacity-60 pointer-events-none' : 'opacity-100'}`}>
            <div className="overflow-x-auto">
            <table className="table-base w-full min-w-[860px]">
              <thead>
                <tr>
                  <th className="w-8">
                    <input
                      type="checkbox"
                      checked={selected.size === filtered.length && filtered.length > 0}
                      ref={(el) => {
                        if (el) el.indeterminate = selected.size > 0 && selected.size < filtered.length;
                      }}
                      onChange={toggleAll}
                      className="rounded"
                    />
                  </th>
                  <th>{t('accounting_col_app')}</th>
                  <th>{t('accounting_col_applicant')}</th>
                  <th className="text-right">金額</th>
                  <th>振込情報</th>
                  <th>{t('accounting_col_status')}</th>
                  <th>精算処理</th>
                  <th className="w-10">{t('col_detail')}</th>
                </tr>
              </thead>
                <tbody className="md:divide-y md:divide-white/20">
                  {filtered.map((s) => {
                    const statusCls = badgeClass(s.app_status);
                    const delta = s.actual_amount - s.expected_amount;
                    return (
                      <tr
                        key={s.settlement_id}
                        className="hover:bg-white/30 transition-colors duration-100"
                      >
                        <td>
                          <label className="inline-flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={selected.has(s.settlement_id)}
                              onChange={() => toggleSelect(s.settlement_id)}
                              className="rounded"
                            />
                            <span className="md:hidden text-[10px] uppercase tracking-widest font-bold text-warmgray-400">選択</span>
                          </label>
                        </td>

                        <td data-label={t('accounting_col_app')}>
                          <Link
                            to={`/applications/${s.application_id}`}
                            className="text-xs font-mono text-ringo-500 hover:text-ringo-600 font-semibold whitespace-nowrap"
                          >
                            {s.application_number ?? '—'}
                          </Link>
                          <p className="text-[10px] text-warmgray-500 truncate mt-0.5">{s.template_name}</p>
                          <p className="text-[10px] text-warmgray-400">
                            {s.settlement_submitted_at
                              ? new Date(s.settlement_submitted_at).toLocaleDateString(dateLocale)
                              : new Date(s.created_at).toLocaleDateString(dateLocale)}
                          </p>
                        </td>

                        <td data-label={t('accounting_col_applicant')}>
                          <p className="text-xs font-medium text-warmgray-800 truncate">{s.applicant_name}</p>
                          <p className="text-[10px] text-warmgray-400 truncate">{s.department_name}</p>
                        </td>

                        {/* Amounts — stacked: est / actual / delta + adjust */}
                        <td data-label="金額" className="text-right">
                          <div className="flex flex-col items-end gap-0.5">
                            <span className="text-[10px] tabular-nums text-warmgray-400 whitespace-nowrap">概算 {fmt(s.expected_amount)}</span>
                            <span className="text-sm font-bold tabular-nums text-warmgray-800 whitespace-nowrap">{fmt(s.actual_amount)}</span>
                            {(s.expected_amount > 0 || s.actual_amount > 0) && delta !== 0 && (
                              <span className={`text-[10px] font-semibold tabular-nums whitespace-nowrap ${delta > 0 ? 'text-ringo-500' : 'text-emerald-600'}`}>
                                {delta > 0 ? '+' : ''}{fmt(delta)}
                              </span>
                            )}
                            {/* Adjusted badge — shows original struck-through + who/why on hover */}
                            {s.is_adjusted && (
                              <span
                                className="group/adj relative text-[10px] font-bold text-sky-700 bg-sky-50 border border-sky-200/60 px-1.5 py-0.5 rounded-full whitespace-nowrap inline-flex items-center gap-1 cursor-help"
                                title={`${s.adjustment_reason ?? ''}${s.adjusted_by_name ? `（${s.adjusted_by_name}）` : ''}`}
                              >
                                調整済
                                <span className="tabular-nums text-warmgray-400 line-through font-medium">{fmt(s.submitted_amount)}</span>
                              </span>
                            )}
                            {/* Adjust trigger — only before close (SETTLEMENT_APPROVED) */}
                            {s.app_status === 'SETTLEMENT_APPROVED' && (
                              <AmountAdjuster settlement={s} fmt={fmt} lang={lang} />
                            )}
                          </div>
                        </td>

                        {/* Transfer date */}
                        <td data-label="振込情報">
                          <DateEditor
                            settlementId={s.settlement_id}
                            currentDate={s.transfer_date}
                            currentNote={s.accounting_note}
                            t={t}
                          />
                        </td>

                        <td data-label={t('accounting_col_status')}>
                          <span className={statusCls}>
                            {t(statusLabelKey(s.app_status))}
                          </span>
                        </td>

                        <td data-label="精算処理">
                          {s.app_status === 'SETTLEMENT_APPROVED' ? (
                            <CloseButton
                              settlementId={s.settlement_id}
                              transferDate={s.transfer_date}
                            />
                          ) : s.app_status === 'PENDING_SETTLEMENT' ? (
                            <div className="flex flex-col gap-0.5 md:items-start items-end">
                              <span className="text-[10px] font-semibold text-amber-600 bg-amber-50 border border-amber-200/60 px-2 py-0.5 rounded-full whitespace-nowrap">
                                承認フロー進行中
                              </span>
                              {s.pending_approver_name && (
                                <span className="text-[10px] text-warmgray-400 truncate md:max-w-[110px]">
                                  次: {s.pending_approver_name}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-[10px] font-semibold text-emerald-600 bg-emerald-50 border border-emerald-200/60 px-2 py-0.5 rounded-full whitespace-nowrap">
                              ✓ {t('status_completed')}
                            </span>
                          )}
                        </td>

                        <td data-label={t('col_detail')}>
                          <Link
                            to={`/applications/${s.application_id}`}
                            className="text-xs font-semibold text-ringo-500 hover:text-ringo-600 whitespace-nowrap"
                          >
                            {t('col_detail')} →
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
            </table>
            </div>{/* /overflow-x-auto */}

            {/* Sentinel — invisible; observer fires early via rootMargin */}
            <div ref={sentinelRef} className="h-px" />

            {/* Load-more feedback */}
            {isFetchingNextPage ? (
              <div className="px-5 py-3 flex items-center justify-center border-t border-white/20">
                <RingoLoader.Inline />
              </div>
            ) : hasNextPage ? (
              /* More pages exist on server — user may not see all matching rows for current status filter */
              <div className="px-5 py-3 flex items-center gap-2.5 border-t border-amber-200/40 bg-amber-50/60 text-amber-700 text-xs">
                <svg className="w-4 h-4 shrink-0 text-amber-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
                <span className="font-semibold">
                  {lang === 'en'
                    ? 'More records not yet loaded — scroll down to load them'
                    : 'まだ読み込まれていない件があります。スクロールして続きを表示'}
                </span>
                <button
                  onClick={() => fetchNextPage()}
                  disabled={isFetchingNextPage}
                  className="ml-auto text-[11px] font-bold underline underline-offset-2 hover:text-amber-800 transition-colors"
                >
                  {lang === 'en' ? 'Load now' : '今すぐ読み込む'}
                </button>
              </div>
            ) : filtered.length >= PAGE ? (
              <div className="px-5 py-3 flex items-center justify-center text-warmgray-300 text-xs border-t border-white/20">
                {lang === 'en' ? 'All records loaded' : '全件表示済み'}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </Layout>
  );
}
