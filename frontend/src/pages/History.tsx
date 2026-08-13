import { useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useInfiniteQuery, useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { Link, useSearchParams, useNavigate } from 'react-router-dom';
import CustomSelect from '../components/forms/CustomSelect';
import { useScrollEnd } from '../hooks/useScrollEnd';
import { useDelayedLoading } from '../hooks/useDelayedLoading';
import apiClient from '../services/apiClient';
import Layout from '../components/common/Layout';
import ConfirmDialog from '../components/common/ConfirmDialog';
import { useLang } from '../context/LanguageContext';
import { templateLabel } from '../config/templateLabels';
import RingoLoader from '../components/common/RingoLoader';
import Icon from '../components/common/Icon';
import AmountPreview, { amountLegend } from '../components/common/AmountPreview';
import { Sk } from '../components/common/Skeleton';

interface RowTextPreview { label: string; label_en: string; value: string }
interface RowNumberPreview {
  label: string; label_en: string; value: number | null;
  compare_label?: string; compare_label_en?: string; compare_value?: number | null;
  is_different: boolean;
}
interface RowPreview { text: RowTextPreview | null; chips?: RowTextPreview[]; numbers: RowNumberPreview[] }

interface Application {
  id: string;
  application_number: string | null;
  status: string;
  template_name: string;
  template_title_en?: string | null;
  template_code?: string;
  has_settlement?: boolean;
  pattern_id?: number;
  created_at: string;
  current_step?: number | null;
  total_steps?: number;
  row_preview?: RowPreview | null;
  archived_at?: string | null;
  /** RETURNED app whose returned step was in the SETTLEMENT phase → belongs in
      the settlement-pending bucket (edit & resend), not the ringi返し戻し bucket. */
  settlement_returned?: boolean;
  // Phase strip (two-phase / pattern-3 apps) — both phases' dates in one row.
  submitted_at?: string | null;
  ringi_approved_at?: string | null;
  settlement_submitted_at?: string | null;
  settlement_approved_at?: string | null;
  transfer_date?: string | null;
  actual_amount?: number | null;
  expected_amount?: number | null;
  receipt_count?: number;
  first_receipt_number?: string | null;
}

// Compact m/d date for the phase strip — '—' when the phase hasn't happened yet.
function fmtShortDate(iso: string | null | undefined, dateLocale: string): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(dateLocale, { month: 'numeric', day: 'numeric' });
}

// Synced horizontal scrollbar that sits ABOVE the table (sticky to the top of
// the scroll area) instead of at the bottom of a very long list. It only shows
// when the table actually overflows horizontally (e.g. sidebar open), and mirrors
// scroll position with the table body both ways. Styled via .ringo-scroll.
function TopScrollbar({ targetRef }: { targetRef: React.RefObject<HTMLDivElement | null> }) {
  const barRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [overflowing, setOverflowing] = useState(false);
  const lock = useRef(false);

  useEffect(() => {
    const target = targetRef.current;
    if (!target) return;
    const measure = () => {
      setWidth(target.scrollWidth);
      setOverflowing(target.scrollWidth > target.clientWidth + 1);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(target);
    const onTarget = () => {
      if (lock.current || !barRef.current) return;
      lock.current = true; barRef.current.scrollLeft = target.scrollLeft; lock.current = false;
    };
    target.addEventListener('scroll', onTarget, { passive: true });
    return () => { ro.disconnect(); target.removeEventListener('scroll', onTarget); };
  }, [targetRef]);

  const onBar = () => {
    const target = targetRef.current, bar = barRef.current;
    if (!target || !bar || lock.current) return;
    lock.current = true; target.scrollLeft = bar.scrollLeft; lock.current = false;
  };

  return (
    <div
      ref={barRef}
      onScroll={onBar}
      aria-hidden
      className="ringo-scroll sticky top-0 z-20 overflow-x-auto overflow-y-hidden overscroll-x-contain transition-[height] duration-150"
      style={{ height: overflowing ? 14 : 0 }}
    >
      <div style={{ width, height: 1 }} />
    </div>
  );
}

// Shared column template — header and every row use the exact same grid so
// values line up vertically like a spreadsheet. Each phase date is its own
// column (稟議申請 / 稟議承認 / 精算申請 / 精算承認 / 振込). Phase-advancing
// actions live IN the date cell they'll eventually fill (submit → 稟議申請,
// 精算入力 → 精算申請, 訂正 → 精算承認); copy/edit/delete live in a kebab menu.
const GRID_COLS = 'grid-cols-[96px_150px_minmax(120px,1fr)_88px_64px_92px_80px_64px_92px_44px]';

// Per-row overflow menu (copy / edit / delete). Portal-rendered at the button's
// screen rect so it's never clipped by the table's overflow-x container, and
// closes on outside click / scroll / resize. Renders nothing when empty.
/** Submitted but not finished — the window in which an applicant may withdraw. */
const CANCELLABLE = new Set(['PENDING_APPROVAL', 'RETURNED', 'APPROVED', 'PENDING_SETTLEMENT', 'SETTLEMENT_APPROVED']);
const canCancel = (status: string): boolean => CANCELLABLE.has(status);

interface RowMenuItem { label: string; onClick: () => void; danger?: boolean }
function RowActionsMenu({ items }: { items: RowMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onDoc = (e: MouseEvent) => { if (btnRef.current && !btnRef.current.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    document.addEventListener('mousedown', onDoc);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      document.removeEventListener('mousedown', onDoc);
    };
  }, [open]);

  if (items.length === 0) return null;

  const toggle = () => {
    const r = btnRef.current?.getBoundingClientRect();
    if (r) setPos({ top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) });
    setOpen((o) => !o);
  };

  return (
    <>
      <button
        ref={btnRef}
        onClick={toggle}
        title="操作"
        className="p-1.5 rounded-lg text-warmgray-400 hover:text-warmgray-700 hover:bg-white/60 transition-colors"
      >
        <Icon name="dots" className="w-4 h-4" />
      </button>
      {open && pos && createPortal(
        <div
          className="fixed z-[60] min-w-[132px] bg-white rounded-xl shadow-[0_8px_28px_rgba(60,40,20,0.18)] border border-warmgray-100 py-1 animate-scale-in origin-top-right"
          style={{ top: pos.top, right: pos.right }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {items.map((it, i) => (
            <button
              key={i}
              onClick={() => { it.onClick(); setOpen(false); }}
              className={`w-full text-left px-3 py-2 text-xs font-medium hover:bg-warmgray-50 transition-colors ${it.danger ? 'text-red-500' : 'text-warmgray-700'}`}
            >
              {it.label}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

function Toast({ message, type }: { message: string; type: 'success' | 'error' }) {
  // Portal to <body> so position:fixed pins to the viewport, not a .glass card
  // ancestor whose backdrop-filter would otherwise trap it (see common/Toast).
  return createPortal(
    <div className={`fixed top-6 right-6 z-[70] animate-scale-in flex items-center gap-3 px-5 py-3.5 rounded-2xl shadow-lg text-sm font-semibold
      ${type === 'success' ? 'bg-emerald-500 text-white' : 'bg-ringo-500 text-white'}`}>
      <span className="text-base">{type === 'success' ? '✓' : '✕'}</span>
      {message}
    </div>,
    document.body,
  );
}

const STATUS_CLS: Record<string, string> = {
  DRAFT:              'badge-draft',
  PENDING_APPROVAL:   'badge-pending',
  APPROVED:           'badge-approved',
  REJECTED:           'badge-rejected',
  RETURNED:           'badge-returned',
  PENDING_SETTLEMENT: 'badge-mustard',
  SETTLEMENT_APPROVED:'badge-approved',
  COMPLETED:          'badge-approved',
  CANCELLED:          'badge-draft',
};

// Status pills (order matches the spec):
//   すべて / 下書き / 未精算 / 差し戻し / 進行中 / 精算承認済 / 完了
// Virtual buckets (not raw statuses):
//   UNSETTLED    = APPROVED (awaiting settlement input) + settlement-phase returns
//   IN_PROGRESS  = 進行中 = PENDING_APPROVAL (ringi awaiting approval) OR
//                  PENDING_SETTLEMENT (settlement awaiting approval)
//   COMPLETED    = 完了 = COMPLETED (ringi-only 承認済 / 精算あり 振込日入力済) + CANCELLED (取り消し)
const ALL_STATUS_KEYS = ['ALL', 'DRAFT', 'UNSETTLED', 'RETURNED', 'IN_PROGRESS', 'SETTLEMENT_APPROVED', 'COMPLETED'];

// Legacy deep-links (dashboard search/tiles) may still pass raw pending statuses —
// map them onto the 進行中 pill so those links keep landing on a highlighted filter.
const normalizeFilter = (f: string): string => {
  if (f === 'PENDING_APPROVAL' || f === 'PENDING_SETTLEMENT') return 'IN_PROGRESS'; // 進行中
  if (f === 'APPROVED') return 'UNSETTLED';                                        // 承認済＝精算待ち→未精算
  return ALL_STATUS_KEYS.includes(f) ? f : 'ALL';
};

export default function History() {
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { t, lang } = useLang();
  const dateLocale = lang === 'en' ? 'en-US' : 'ja-JP';

  const STATUS_LABEL: Record<string, string> = {
    DRAFT:              t('status_draft'),
    PENDING_APPROVAL:   t('status_pending'),
    APPROVED:           t('status_approved'),
    REJECTED:           t('status_rejected'),
    RETURNED:           t('status_returned'),
    PENDING_SETTLEMENT: t('status_pending_settle'),
    SETTLEMENT_APPROVED:t('status_settle_approved'),
    COMPLETED:          t('status_completed'),
    CANCELLED:          t('status_cancelled'),
  };

  const [statusFilter, setStatusFilter] = useState(normalizeFilter(searchParams.get('filter') ?? 'ALL'));
  // Re-sync filter when URL changes (e.g. dashboard tile navigation)
  useEffect(() => {
    setStatusFilter(normalizeFilter(searchParams.get('filter') ?? 'ALL'));
  }, [searchParams]);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Application | null>(null);
  const [confirmCancel, setConfirmCancel] = useState<Application | null>(null);
  const [confirmSubmit, setConfirmSubmit] = useState<Application | null>(null);
  // Archived apps are excluded by default (kept out of hot queries). Opt-in
  // toggle re-fetches with include_archived so users can still view old apps.
  const [showArchived, setShowArchived] = useState(false);
  const [phaseFilter, setPhaseFilter] = useState<'ALL' | 'RINGI' | 'SETTLEMENT'>('ALL');
  const [templateCode, setTemplateCode] = useState('ALL');
  const [keyword, setKeyword] = useState('');
  const [keywordInput, setKeywordInput] = useState('');
  const [completion, setCompletion] = useState('ALL');

  const { data: templates } = useQuery<Array<{ id: string; code: string; title_ja: string; title: string | null }>>({
    queryKey: ['templates'],
    queryFn: async () => (await apiClient.get('/templates')).data,
    staleTime: 5 * 60_000,
  });
  const templateOptions = [
    { value: 'ALL', label: lang === 'en' ? 'All types' : 'すべての申請区分' },
    ...(templates ?? []).map((t) => ({ value: t.code, label: t.title_ja })),
  ];
  const completionOptions = [
    { value: 'ALL',        label: lang === 'en' ? 'All'              : 'すべて' },
    { value: 'INCOMPLETE', label: lang === 'en' ? 'In Progress'      : '未完了（進行中）' },
    { value: 'COMPLETE',   label: lang === 'en' ? 'Completed/Closed' : '完了・終了' },
  ];
  const hasExtraFilters = templateCode !== 'ALL' || keyword || completion !== 'ALL';
  const clearExtraFilters = () => {
    setTemplateCode('ALL'); setKeyword(''); setKeywordInput(''); setCompletion('ALL');
  };

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3000);
  };

  useEffect(() => {
    if (searchParams.get('submitted') === '1') showToast(t('toast_submitted'));
    if (searchParams.get('drafted') === '1') showToast(t('toast_drafted'));
    if (searchParams.get('settled') === '1') showToast(t('toast_settled'));
  }, [searchParams]);

  const PAGE = 25;
  const {
    data,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading,
    isFetching,
  } = useInfiniteQuery<{ items: Application[]; hasMore: boolean; offset: number; nextCursor?: string | null }>({
    queryKey: ['myApplications', showArchived],            // status filter is client-side; archived needs a refetch
    queryFn: async ({ pageParam = null }) => {
      const cursor = pageParam ? `&cursor=${encodeURIComponent(String(pageParam))}` : '';
      // "Archived" toggle = dedicated archived view (only archived rows), so
      // old archived apps surface immediately instead of being buried on a
      // later page behind newer active ones.
      const archived = showArchived ? '&archived=only' : '';
      return (await apiClient.get(
        `/applications?limit=${PAGE}&status=ALL${archived}${cursor}`
      )).data;
    },
    initialPageParam: null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 30_000,
    gcTime:    60_000,
    placeholderData: keepPreviousData,
  });

  const showLoader = useDelayedLoading(isLoading);

  const applications = data?.pages.flatMap(p => p.items) ?? [];
  // Client-side filter — no re-fetch on tab switch.
  // Settlement-phase returns (status RETURNED + settlement_returned) belong
  // ONLY in the UNSETTLED bucket (edit & resend) — not ringi返し戻し, and not
  // 精算承認待ち (that means "submitted, awaiting approval", which a returned
  // settlement is not — it needs the user to fix and resend first).
  const matchesFilter = (a: Application, f: string): boolean => {
    if (f === 'ALL') return true;
    if (f === 'UNSETTLED')   return a.status === 'APPROVED' || !!a.settlement_returned; // mirrors server UNSETTLED
    // 進行中 = awaiting approval in either phase; a returned settlement is NOT
    // "awaiting approval" (needs the user to fix & resend) → excluded here, lives in 未精算.
    if (f === 'IN_PROGRESS') return (a.status === 'PENDING_APPROVAL' || a.status === 'PENDING_SETTLEMENT') && !a.settlement_returned;
    if (f === 'RETURNED')    return a.status === 'RETURNED' && !a.settlement_returned;
    if (f === 'COMPLETED')   return a.status === 'COMPLETED' || a.status === 'CANCELLED'; // 完了 incl. 取り消し
    return a.status === f;
  };
  const matchesPhase = (a: Application, p: string): boolean => {
    if (p === 'ALL') return true;
    const isSettlement = a.status === 'PENDING_SETTLEMENT' || a.status === 'SETTLEMENT_APPROVED' || !!a.settlement_returned;
    return p === 'SETTLEMENT' ? isSettlement : !isSettlement;
  };
  const COMPLETE_STATUSES = new Set(['APPROVED', 'COMPLETED', 'REJECTED', 'CANCELLED', 'SETTLEMENT_APPROVED']);
  const matchesCompletion = (a: Application, c: string): boolean => {
    if (c === 'ALL') return true;
    const done = COMPLETE_STATUSES.has(a.status);
    return c === 'COMPLETE' ? done : !done;
  };
  const kw = keyword.toLowerCase();
  const matchesKeyword = (a: Application): boolean => {
    if (!kw) return true;
    return (
      (a.template_name ?? '').toLowerCase().includes(kw) ||
      (a.application_number ?? '').toLowerCase().includes(kw) ||
      (a.row_preview?.text?.value ?? '').toLowerCase().includes(kw)
    );
  };
  const sorted = applications
    .filter(a => matchesFilter(a, statusFilter))
    .filter(a => matchesPhase(a, phaseFilter))
    .filter(a => templateCode === 'ALL' || a.template_code === templateCode)
    .filter(a => matchesCompletion(a, completion))
    .filter(a => matchesKeyword(a));

  // Auto-fetch next pages when active filter yields too few visible results.
  // Keeps fetching (same ALL query, next page) until ≥8 filtered items are
  // visible or all pages are exhausted. Prevents "filter shows 2 items but
  // 10 more exist 3 pages away" problem without adding new query types.
  const MIN_VISIBLE = 8;
  const autoFetchingRef = useRef(false);
  useEffect(() => {
    if (statusFilter === 'ALL') return;           // ALL never needs this
    if (sorted.length >= MIN_VISIBLE) return;     // enough already visible
    if (!hasNextPage || isFetchingNextPage) return;
    autoFetchingRef.current = true;
    fetchNextPage();
  }, [sorted.length, hasNextPage, isFetchingNextPage, statusFilter, fetchNextPage]);

  // Desktop table scrolls horizontally within scrollRef (top synced scrollbar);
  // the page (viewport) is the vertical scroller for both desktop + mobile, so
  // the shared sentinel is observed against the viewport (default root).
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useScrollEnd(
    useCallback(() => { if (hasNextPage && !isFetchingNextPage) fetchNextPage(); }, [hasNextPage, isFetchingNextPage, fetchNextPage]),
    hasNextPage ?? false,
  );

  const deleteDraft = useMutation({
    mutationFn: async (id: string) => (await apiClient.delete(`/applications/${id}`)).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['myApplications'] });
      showToast(t('toast_draft_deleted'));
    },
    onError: () => showToast(t('toast_delete_error'), 'error'),
  });

  // 申請取り消し — a state transition, not a delete: the row and its 申請番号 survive, it just
  // leaves every list (see POST /applications/:id/cancel). No reason field; the applicant is
  // withdrawing their own request, so the confirmation is the friction.
  const cancelApp = useMutation({
    mutationFn: async (id: string) => (await apiClient.post(`/applications/${id}/cancel`, {})).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['myApplications'] });
      showToast(lang === 'en' ? 'Application cancelled' : '申請を取り消しました');
    },
    onError: (e: any) => showToast(
      e?.response?.data?.error ?? (lang === 'en' ? 'Cancel failed' : '取り消しに失敗しました'),
      'error',
    ),
  });

  const submitDraft = useMutation({
    mutationFn: async (id: string) => (await apiClient.post(`/applications/${id}/submit`, {})).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['myApplications'] });
      showToast(t('toast_submitted'));
    },
    onError: (err: any) => showToast(`${t('toast_submit_error')}: ${err.message}`, 'error'),
  });

  const draftCount = applications.filter((a) => a.status === 'DRAFT').length;

  return (
    <Layout title={t('title_history')}>
      {toast && <Toast message={toast.message} type={toast.type} />}

      {/* Confirm dialogs — language-aware quotes (「」 in JP, "..." in EN) */}
      {(() => {
        const open  = lang === 'en' ? '"' : '「';
        const close = lang === 'en' ? '"' : '」';
        const dName = templateLabel(confirmDelete?.template_code, lang, confirmDelete?.template_name ?? '', confirmDelete?.template_title_en);
        const sName = templateLabel(confirmSubmit?.template_code, lang, confirmSubmit?.template_name ?? '', confirmSubmit?.template_title_en);
        return (
          <>
            <ConfirmDialog
              isOpen={!!confirmCancel}
              title={lang === 'en' ? 'Cancel application' : '申請の取り消し'}
              message={lang === 'en'
                /* Says exactly what happens, including the part a user cannot see coming:
                   kept a month for admin, then permanently deleted. */
                ? 'Cancel this application? It leaves the approvers\u2019 queues and your active list, and moves to Archived where you can still open it for 30 days. After that it is permanently deleted \u2014 only an audit record remains. This cannot be undone; use "Copy as new" to start again.'
                : 'この申請を取り消しますか。承認者の承認待ちから外れ、一覧からも外れて「アーカイブ」に移動します（30日間はアーカイブから確認できます）。30日後に完全に削除され、監査ログの記録のみが残ります。取り消した申請は元に戻せません（再申請は「コピーして作成」から）。'}
              confirmLabel={lang === 'en' ? 'Cancel application' : '取り消す'}
              confirmClass="btn-danger"
              cancelLabel={lang === 'en' ? 'Keep it' : 'やめる'}
              onConfirm={() => { if (confirmCancel) { cancelApp.mutate(confirmCancel.id); setConfirmCancel(null); } }}
              onCancel={() => setConfirmCancel(null)}
            />
            <ConfirmDialog
              isOpen={!!confirmDelete}
              title={t('confirm_delete_title')}
              message={`${open}${dName}${close} ${t('confirm_delete_body')}`}
              confirmLabel={t('confirm_delete_btn')}
              confirmClass="btn-danger"
              onConfirm={() => { if (confirmDelete) { deleteDraft.mutate(confirmDelete.id); setConfirmDelete(null); } }}
              onCancel={() => setConfirmDelete(null)}
            />
            <ConfirmDialog
              isOpen={!!confirmSubmit}
              title={t('confirm_submit_title')}
              message={`${open}${sName}${close} ${t('confirm_submit_body')}`}
              confirmLabel={t('btn_submit')}
              confirmClass="btn-primary"
              onConfirm={() => { if (confirmSubmit) { submitDraft.mutate(confirmSubmit.id); setConfirmSubmit(null); } }}
              onCancel={() => setConfirmSubmit(null)}
            />
          </>
        );
      })()}

      <div className="max-w-[1800px] mx-auto space-y-6">

        {/* Header row */}
        <div className="animate-fade-up flex items-end justify-between">
          <div>
            <p className="section-title mb-0">{t('title_history')}</p>
            <p className="text-2xl font-bold text-warmgray-800 mt-1">
              {sorted.length}{statusFilter !== 'ALL' && applications.length > sorted.length ? `/${applications.length}` : ''} {t('history_items_suffix')}
              {draftCount > 0 && (
                <span className="ml-2 text-sm font-normal text-warmgray-400">
                  {lang === 'en'
                    ? `(${draftCount} ${t('history_draft_suffix')})`
                    : `（${t('history_draft_suffix')} ${draftCount} ${t('history_items_suffix')}）`}
                </span>
              )}
            </p>
          </div>
          <Link to="/applications/new" className="btn-outline text-xs">
            {t('history_new_app')}
          </Link>
        </div>

        {/* Filter panel */}
        <div className="animate-fade-up card space-y-4 relative z-10">
          <div className="flex items-center justify-between">
            <p className="section-title mb-0">{lang === 'en' ? 'Filters' : '絞り込み'}</p>
            <div className="flex items-center gap-2">
              {hasExtraFilters && (
                <button onClick={clearExtraFilters} className="btn-ghost btn-sm text-ringo-500 hover:text-ringo-600">
                  ✕ {lang === 'en' ? 'Clear' : 'リセット'}
                </button>
              )}
              {/* Archived toggle */}
              <button
                onClick={() => { if (!showArchived) setStatusFilter('ALL'); setShowArchived((v) => !v); }}
                title={lang === 'en' ? 'Show archived applications' : 'アーカイブ済みを表示'}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-all duration-150
                  ${showArchived ? 'bg-ringo-500 text-white shadow-sm' : 'bg-white/60 text-warmgray-500 hover:bg-white/90 border border-white/80'}`}
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M20.25 7.5l-.625 10.632a2.25 2.25 0 01-2.247 2.118H6.622a2.25 2.25 0 01-2.247-2.118L3.75 7.5M10 11.25h4M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5C21.75 4.254 21.246 3.75 20.625 3.75H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125z" />
                </svg>
                {lang === 'en' ? 'Archived' : 'アーカイブ'}
              </button>
            </div>
          </div>

          {/* Row 1: phase + status pills */}
          <div className="space-y-2">
            {/* 申請区分（稟議・精算） */}
            <div className="flex gap-1.5 flex-wrap items-center">
              <span className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400 w-12 sm:w-16 shrink-0">
                {lang === 'en' ? 'Phase' : 'フェーズ'}
              </span>
              {(['ALL', 'RINGI', 'SETTLEMENT'] as const).map((p) => {
                const label = p === 'ALL' ? (lang === 'en' ? 'All' : 'すべて') : p === 'RINGI' ? '稟議' : '精算';
                const isActive = phaseFilter === p;
                const cls = isActive
                  ? p === 'RINGI' ? 'bg-ringo-500 text-white shadow-sm'
                  : p === 'SETTLEMENT' ? 'bg-teal-500 text-white shadow-sm'
                  : 'bg-warmgray-800 text-white shadow-sm'
                  : 'bg-white/60 text-warmgray-500 hover:bg-white/90 border border-white/80 backdrop-blur-sm';
                return (
                  <button key={p} onClick={() => setPhaseFilter(p)}
                    className={`px-2 sm:px-3 py-0.5 sm:py-1 rounded-full text-[11px] sm:text-xs font-semibold transition-all duration-150 ${cls}`}>
                    {label}
                  </button>
                );
              })}
            </div>
            {/* ステータス */}
            <div className="flex gap-1 sm:gap-1.5 flex-wrap items-center">
              <span className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400 w-12 sm:w-16 shrink-0">
                {lang === 'en' ? 'Status' : 'ステータス'}
              </span>
              {ALL_STATUS_KEYS.map((s) => {
                const isActive = statusFilter === s;
                const label = s === 'ALL' ? (lang === 'en' ? 'All' : 'すべて')
                  : s === 'UNSETTLED' ? (lang === 'en' ? 'Awaiting Settlement' : '未精算')
                  : s === 'IN_PROGRESS' ? (lang === 'en' ? 'In Progress' : '進行中')
                  : (STATUS_LABEL[s] ?? s);
                return (
                  <button key={s} onClick={() => setStatusFilter(s)}
                    className={`px-2 sm:px-3 py-0.5 sm:py-1 rounded-full text-[11px] sm:text-xs font-semibold transition-all duration-150
                      ${isActive ? 'bg-warmgray-800 text-white shadow-sm' : 'bg-white/60 text-warmgray-500 hover:bg-white/90 border border-white/80 backdrop-blur-sm'}`}>
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Row 2: 申請区分 + キーワード + 未完了・完了 */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* 申請区分 */}
            <div>
              <label className="label">{lang === 'en' ? 'Application Type' : '申請区分'}</label>
              <CustomSelect options={templateOptions} value={templateCode} onChange={setTemplateCode} />
            </div>
            {/* キーワード */}
            <div>
              <label className="label">{lang === 'en' ? 'Keyword' : 'キーワード'}</label>
              <div className="relative">
                <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-warmgray-400 pointer-events-none"
                  fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M16.65 16.65A7.5 7.5 0 104.5 4.5a7.5 7.5 0 0012.15 12.15z" />
                </svg>
                <input className="input pl-8 pr-8"
                  placeholder={lang === 'en' ? 'Form name, number…' : '申請名・申請番号で検索'}
                  value={keywordInput}
                  onChange={(e) => setKeywordInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') setKeyword(keywordInput.trim()); }}
                />
                {keywordInput && (
                  <button className="absolute right-2 top-1/2 -translate-y-1/2 text-warmgray-400 hover:text-warmgray-600"
                    onClick={() => { setKeywordInput(''); setKeyword(''); }}>
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                )}
              </div>
              {keywordInput.trim() !== keyword && keywordInput.trim() && (
                <button className="text-[11px] text-ringo-500 hover:text-ringo-600 mt-1 px-0.5"
                  onClick={() => setKeyword(keywordInput.trim())}>
                  {lang === 'en' ? 'Press Enter to search →' : 'Enter で検索 →'}
                </button>
              )}
            </div>
            {/* 未完了・完了 */}
            <div>
              <label className="label">{lang === 'en' ? 'Progress' : '未完了（進行中）・完了'}</label>
              <CustomSelect options={completionOptions} value={completion} onChange={setCompletion} />
            </div>
          </div>
        </div>

        {/* List */}
        {showLoader ? (
          <div className="card !p-0 overflow-hidden">
            <ul className="divide-y divide-white/30">
              {[...Array(9)].map((_, i) => {
                const wTitle = i % 3 === 0 ? 'w-40' : i % 3 === 1 ? 'w-32' : 'w-48';
                return (
                  <li key={i} className="flex items-center gap-4 px-5 py-4">
                    <Sk.Dot />
                    <div className="flex-1 min-w-0 space-y-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Sk.Line w={wTitle} h="h-3.5" />
                        <Sk.Badge w="w-14" />
                      </div>
                      <Sk.Line w="w-28" h="h-2.5" />
                    </div>
                    <div className="hidden md:flex items-center gap-3 shrink-0">
                      <Sk.Line w="w-24" h="h-2.5" />
                    </div>
                    <Sk.Box w="w-4" h="h-4" className="rounded" />
                  </li>
                );
              })}
            </ul>
          </div>
        ) : isLoading ? null /* loader-delay window — blank, never flash "no data" while fetching */ : sorted.length === 0 ? (
          <div className="card flex flex-col items-center justify-center py-20 gap-4 text-warmgray-400 animate-fade-up">
            <span className="text-5xl">📭</span>
            <p className="text-sm font-medium">{t('history_no_items')}</p>
            {statusFilter !== 'ALL' && (
              <button onClick={() => setStatusFilter('ALL')} className="text-xs text-ringo-500 hover:text-ringo-600 font-semibold">
                {t('history_clear')}
              </button>
            )}
          </div>
        ) : (
          <div className={`transition-opacity duration-200 ${isFetching && !isFetchingNextPage ? 'opacity-60 pointer-events-none' : 'opacity-100'}`}>
            {/* ══ DESKTOP / tablet — spreadsheet table (md+) ══ */}
            <div className="hidden md:block">
            {/* Synced horizontal scrollbar above the table — sticky to the top so
                it's reachable without scrolling to the last row, and only shown
                when the table overflows (e.g. sidebar open). */}
            <TopScrollbar targetRef={scrollRef} />
            <div className="card !p-0 overflow-hidden">
            <div ref={scrollRef} className="overflow-x-auto scrollbar-none">
              <div className="min-w-[980px]">
                {/* Header — same column template as every row, one column per phase date. */}
                <div className={`grid ${GRID_COLS} gap-2 px-4 py-2.5 border-b border-white/40 bg-warmgray-50/50 sticky top-0 z-10`}>
                  <span className="section-title mb-0">{lang === 'en' ? 'Status' : 'ステータス'}</span>
                  <span className="section-title mb-0">{lang === 'en' ? 'Type' : '申請区分'}</span>
                  <span className="section-title mb-0">{lang === 'en' ? 'Subject' : '件名'}</span>
                  <span className="section-title mb-0 text-right leading-tight">{lang === 'en' ? 'Ringi' : '稟議'}<br /><span className="text-warmgray-300 normal-case tracking-normal">{lang === 'en' ? 'submit' : '申請'}</span></span>
                  <span className="section-title mb-0 text-right leading-tight">{lang === 'en' ? 'Ringi' : '稟議'}<br /><span className="text-warmgray-300 normal-case tracking-normal">{lang === 'en' ? 'appr' : '承認'}</span></span>
                  <span className="section-title mb-0 text-right leading-tight">{lang === 'en' ? 'Settle' : '精算'}<br /><span className="text-warmgray-300 normal-case tracking-normal">{lang === 'en' ? 'submit' : '申請'}</span></span>
                  <span className="section-title mb-0 text-right leading-tight">{lang === 'en' ? 'Settle' : '精算'}<br /><span className="text-warmgray-300 normal-case tracking-normal">{lang === 'en' ? 'appr' : '承認'}</span></span>
                  <span className="section-title mb-0 text-right leading-tight">{lang === 'en' ? 'Transfer' : '振込'}<br /><span className="text-warmgray-300 normal-case tracking-normal">{lang === 'en' ? 'date' : '予定'}</span></span>
                  <span className="section-title mb-0 text-right leading-tight">{lang === 'en' ? 'Amount' : '合計金額'}<br /><span className="text-warmgray-300 normal-case tracking-normal">{amountLegend(lang)}</span></span>
                  <span className="section-title mb-0 text-right">{lang === 'en' ? '' : '操作'}</span>
                </div>

                {/*
                  key={statusFilter} forces React to remount the list when the
                  filter pill changes. That triggers the fade-up animation on
                  every row below, giving a smooth filter transition instead
                  of a choppy in-place swap.
                */}
                <ul key={statusFilter} className="divide-y divide-white/30">
                  {sorted.map((app, idx) => {
                    const isSettlementReturned = !!app.settlement_returned;
                    const cls = STATUS_CLS[app.status] ?? 'badge-draft';
                    const label = STATUS_LABEL[app.status] ?? app.status;
                    const isDraft = app.status === 'DRAFT';
                    const isReturned = app.status === 'RETURNED';
                    const isSettleable = app.status === 'APPROVED' && app.has_settlement;
                    const hasDiff = app.row_preview?.numbers.some((n) => n.is_different) ?? false;

                    // Two-phase (立替精算申請) apps show both phases' columns; single-phase show '—'.
                    const isTakekai = app.has_settlement;
                    const amount = isTakekai ? (app.actual_amount ?? app.expected_amount) : (app.row_preview?.numbers?.[0]?.value ?? null);

                    return (
                      <li
                        key={app.id}
                        className={`group list-virt relative grid ${GRID_COLS} gap-2 items-center px-4 py-3 hover:bg-white/40 transition-colors duration-100 animate-fade-up cursor-pointer${hasDiff ? ' border-l-[3px] border-amber-500' : ''}`}
                        style={{ animationDelay: `${Math.min(idx, 12) * 30}ms` }}
                        onClick={() => navigate(`/applications/${app.id}`)}
                      >
                        {/* Status */}
                        <div className="flex items-center gap-1.5 min-w-0">
                          <div className={`w-2 h-2 rounded-full shrink-0 ${
                            isDraft ? 'bg-warmgray-400' :
                            app.status === 'PENDING_APPROVAL' ? 'bg-amber-400' :
                            app.status === 'PENDING_SETTLEMENT' ? 'bg-teal-400' :
                            app.status === 'APPROVED' || app.status === 'COMPLETED' ? 'bg-emerald-400' :
                            app.status === 'REJECTED' ? 'bg-red-400' :
                            app.status === 'RETURNED' ? 'bg-amber-500' :
                            'bg-warmgray-300'
                          }`} />
                          {isSettlementReturned
                            ? <span className="badge-returned text-[10px] truncate">↩ {t('unsettled_returned_badge')}</span>
                            : <span className={`${cls} text-[10px] truncate`}>{label}</span>}
                        </div>

                        {/* Type — template name + application ID (one ID per application) */}
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-warmgray-800 truncate">
                            {templateLabel(app.template_code, lang, app.template_name, app.template_title_en)}
                          </p>
                          <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                            <span className="text-[10px] text-warmgray-400 font-mono truncate" title={app.application_number ?? undefined}>
                              {app.application_number ?? '—'}
                            </span>
                            {(isDraft || isReturned) && (
                              <span className="text-[9px] text-warmgray-400 font-medium shrink-0">{t('history_editable')}</span>
                            )}
                            {app.archived_at && (
                              <span className="text-[9px] font-semibold px-1 py-0.5 rounded-full bg-warmgray-100 text-warmgray-500 ring-1 ring-warmgray-200/70 shrink-0">
                                {lang === 'en' ? 'Archived' : 'アーカイブ'}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Subject — primary value on top, remaining show_in_row fields as one
                            truncated chip line below (never wraps → no vertical clipping) */}
                        <div className="min-w-0">
                          <p className="text-xs text-warmgray-700 truncate font-medium">
                            {app.row_preview?.text?.value ?? '—'}
                          </p>
                          {app.row_preview?.chips && app.row_preview.chips.length > 1 && (
                            <p className="text-[10px] text-warmgray-400 truncate mt-0.5">
                              {app.row_preview.chips.slice(1).map((c, ci) => (
                                <span key={ci}>
                                  {ci > 0 && <span className="text-warmgray-300"> · </span>}
                                  <span className="text-warmgray-400">{lang === 'en' ? c.label_en : c.label}:</span>{' '}{c.value}
                                </span>
                              ))}
                            </p>
                          )}
                          {(app.status === 'PENDING_APPROVAL' || app.status === 'PENDING_SETTLEMENT') && app.current_step != null && app.total_steps ? (
                            <div className="flex items-center gap-1 mt-0.5">
                              {Array.from({ length: app.total_steps }).map((_, sidx) => {
                                const n = sidx + 1;
                                const cur = app.current_step!;
                                return <span key={sidx} className={`w-1.5 h-1.5 rounded-full ${n < cur ? 'bg-emerald-400' : n === cur ? 'bg-ringo-500 ring-2 ring-ringo-200' : 'bg-surface-200'}`} />;
                              })}
                              <span className="text-[9px] text-warmgray-400 ml-1">{app.current_step}/{app.total_steps}</span>
                            </div>
                          ) : null}
                        </div>

                        {/* 稟議申請日 — or the draft's 申請する button (date blank until submitted) */}
                        <div className="text-right min-w-0">
                          {isDraft ? (
                            <button
                              className="btn-primary text-[11px] px-2 py-1 rounded-lg whitespace-nowrap"
                              disabled={submitDraft.isPending}
                              onClick={(e) => { e.stopPropagation(); setConfirmSubmit(app); }}
                              title={t('btn_submit')}
                            >
                              {t('btn_submit')}
                            </button>
                          ) : (
                            <span className="text-xs text-warmgray-600 tabular-nums">{fmtShortDate(app.submitted_at, dateLocale)}</span>
                          )}
                        </div>

                        {/* 稟議承認日 */}
                        <span className="text-xs text-warmgray-600 text-right tabular-nums">{fmtShortDate(app.ringi_approved_at, dateLocale)}</span>

                        {/* 精算申請日 — or the 精算入力 button (date blank until settlement submitted) */}
                        <div className="text-right min-w-0">
                          {isSettleable ? (
                            <button
                              className="btn-primary text-[11px] px-2 py-1 rounded-lg bg-teal-500 hover:bg-teal-600 border-teal-500 hover:border-teal-600 whitespace-nowrap"
                              onClick={(e) => { e.stopPropagation(); navigate(`/applications/${app.id}/settlement`); }}
                              title={t('btn_settle')}
                            >
                              {t('btn_settle')}
                            </button>
                          ) : (
                            <span className="text-xs text-warmgray-600 tabular-nums">{isTakekai ? fmtShortDate(app.settlement_submitted_at, dateLocale) : '—'}</span>
                          )}
                        </div>

                        {/* 精算承認日 — or the ↩訂正 fix button (date blank for a returned settlement) */}
                        <div className="text-right min-w-0">
                          {isSettlementReturned ? (
                            <button
                              className="btn-primary text-[11px] px-2 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 border-amber-500 hover:border-amber-600 whitespace-nowrap"
                              onClick={(e) => { e.stopPropagation(); navigate(`/applications/${app.id}`); }}
                              title={t('btn_correct_resend')}
                            >
                              ↩ {lang === 'en' ? 'Fix' : '訂正'}
                            </button>
                          ) : (
                            <span className="text-xs text-warmgray-600 tabular-nums">{isTakekai ? fmtShortDate(app.settlement_approved_at, dateLocale) : '—'}</span>
                          )}
                        </div>

                        {/* 振込予定日 */}
                        <span className="text-xs text-warmgray-600 text-right tabular-nums">{isTakekai ? fmtShortDate(app.transfer_date, dateLocale) : '—'}</span>

                        {/* 合計金額 — standard 申請/精算 stacked cell */}
                        <div className="flex flex-col items-end gap-0.5 min-w-0">
                          {app.row_preview?.numbers && app.row_preview.numbers.length > 0 ? (
                            <AmountPreview numbers={app.row_preview.numbers} />
                          ) : (
                            <span className="text-xs font-bold tabular-nums text-warmgray-700">
                              {amount != null ? amount.toLocaleString() : '—'}
                            </span>
                          )}
                        </div>

                        {/* 操作 — copy / edit / delete tucked into a compact kebab menu */}
                        <div className="flex justify-end" onClick={(e) => e.stopPropagation()}>
                          <RowActionsMenu
                            items={[
                              ...(isDraft ? [
                                { label: t('history_edit'),   onClick: () => navigate(`/applications/${app.id}`) },
                                { label: t('history_delete'), onClick: () => setConfirmDelete(app), danger: true },
                              ] : []),
                              ...(app.status === 'COMPLETED' && app.template_code ? [
                                { label: lang === 'en' ? 'Copy as new' : 'コピーして作成', onClick: () => navigate(`/applications/new/${app.template_code}?copyFrom=${app.id}`) },
                              ] : []),
                              // Anything submitted and not finished can be withdrawn. COMPLETED is
                              // excluded because it is finished work — and on a settlement form,
                              // already paid.
                              ...(canCancel(app.status) ? [
                                { label: lang === 'en' ? 'Cancel application' : '申請を取り消す', onClick: () => setConfirmCancel(app), danger: true },
                              ] : []),
                            ]}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
            </div>
            </div>

            {/* ══ MOBILE — stacked cards (<md) ══ */}
            <ul className="md:hidden space-y-2.5">
              {sorted.map((app, idx) => {
                const isSettlementReturned = !!app.settlement_returned;
                const cls = STATUS_CLS[app.status] ?? 'badge-draft';
                const label = STATUS_LABEL[app.status] ?? app.status;
                const isDraft = app.status === 'DRAFT';
                const isSettleable = app.status === 'APPROVED' && app.has_settlement;
                const hasDiff = app.row_preview?.numbers.some((n) => n.is_different) ?? false;
                const isTakekai = app.has_settlement;
                const amount = isTakekai ? (app.actual_amount ?? app.expected_amount) : (app.row_preview?.numbers?.[0]?.value ?? null);
                const menuItems: RowMenuItem[] = [
                  ...(isDraft ? [
                    { label: t('history_edit'),   onClick: () => navigate(`/applications/${app.id}`) },
                    { label: t('history_delete'), onClick: () => setConfirmDelete(app), danger: true },
                  ] : []),
                  ...(app.status === 'COMPLETED' && app.template_code ? [
                    { label: lang === 'en' ? 'Copy as new' : 'コピーして作成', onClick: () => navigate(`/applications/new/${app.template_code}?copyFrom=${app.id}`) },
                  ] : []),
                  ...(canCancel(app.status) ? [
                    { label: lang === 'en' ? 'Cancel application' : '申請を取り消す', onClick: () => setConfirmCancel(app), danger: true },
                  ] : []),
                ];

                return (
                  <li
                    key={app.id}
                    className={`card !p-4 space-y-2 animate-fade-up cursor-pointer active:scale-[0.99] transition-transform${hasDiff ? ' border-l-[3px] border-amber-500' : ''}`}
                    style={{ animationDelay: `${Math.min(idx, 12) * 30}ms` }}
                    onClick={() => navigate(`/applications/${app.id}`)}
                  >
                    {/* Row 1: status + app no. + kebab */}
                    <div className="flex items-center gap-2">
                      <div className={`w-2 h-2 rounded-full shrink-0 ${
                        isDraft ? 'bg-warmgray-400' :
                        app.status === 'PENDING_APPROVAL' ? 'bg-amber-400' :
                        app.status === 'PENDING_SETTLEMENT' ? 'bg-teal-400' :
                        app.status === 'APPROVED' || app.status === 'COMPLETED' ? 'bg-emerald-400' :
                        app.status === 'REJECTED' ? 'bg-red-400' :
                        app.status === 'RETURNED' ? 'bg-amber-500' : 'bg-warmgray-300'
                      }`} />
                      {isSettlementReturned
                        ? <span className="badge-returned text-[10px]">↩ {t('unsettled_returned_badge')}</span>
                        : <span className={`${cls} text-[10px]`}>{label}</span>}
                      <span className="text-[10px] text-warmgray-400 font-mono ml-auto truncate">{app.application_number ?? '—'}</span>
                      <div onClick={(e) => e.stopPropagation()}><RowActionsMenu items={menuItems} /></div>
                    </div>

                    {/* Row 2: template + subject */}
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-warmgray-800 truncate">
                        {templateLabel(app.template_code, lang, app.template_name, app.template_title_en)}
                      </p>
                      {app.row_preview?.text?.value && (
                        <p className="text-xs text-warmgray-600 truncate mt-0.5">{app.row_preview.text.value}</p>
                      )}
                    </div>

                    {/* Row 3: phase dates as labeled key-value pairs (no arrows) */}
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
                      <div className="flex justify-between gap-2">
                        <span className="text-warmgray-400">{lang === 'en' ? 'Ringi submit' : '稟議申請'}</span>
                        <span className="tabular-nums text-warmgray-600">{fmtShortDate(app.submitted_at, dateLocale)}</span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-warmgray-400">{lang === 'en' ? 'Ringi appr' : '稟議承認'}</span>
                        <span className="tabular-nums text-warmgray-600">{fmtShortDate(app.ringi_approved_at, dateLocale)}</span>
                      </div>
                      {isTakekai && (
                        <>
                          <div className="flex justify-between gap-2">
                            <span className="text-warmgray-400">{lang === 'en' ? 'Settle submit' : '精算申請'}</span>
                            <span className="tabular-nums text-warmgray-600">{fmtShortDate(app.settlement_submitted_at, dateLocale)}</span>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span className="text-warmgray-400">{lang === 'en' ? 'Settle appr' : '精算承認'}</span>
                            <span className="tabular-nums text-warmgray-600">{fmtShortDate(app.settlement_approved_at, dateLocale)}</span>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span className="text-warmgray-400">{lang === 'en' ? 'Transfer' : '振込予定'}</span>
                            <span className="tabular-nums text-warmgray-600">{fmtShortDate(app.transfer_date, dateLocale)}</span>
                          </div>
                        </>
                      )}
                    </div>

                    {/* Row 4: amount + primary action */}
                    <div className="flex items-center justify-between gap-2 pt-1">
                      {app.row_preview?.numbers && app.row_preview.numbers.length > 0 ? (
                        <AmountPreview numbers={app.row_preview.numbers} />
                      ) : (
                        <span className="text-sm font-bold tabular-nums text-warmgray-800">
                          {amount != null ? `¥${amount.toLocaleString()}` : '—'}
                        </span>
                      )}
                      <div onClick={(e) => e.stopPropagation()}>
                        {isDraft && (
                          <button className="btn-primary text-xs px-3 py-1.5 rounded-lg" disabled={submitDraft.isPending} onClick={() => setConfirmSubmit(app)}>{t('btn_submit')}</button>
                        )}
                        {isSettleable && (
                          <button className="btn-primary text-xs px-3 py-1.5 rounded-lg bg-teal-500 hover:bg-teal-600 border-teal-500" onClick={() => navigate(`/applications/${app.id}/settlement`)}>{t('btn_settle')}</button>
                        )}
                        {isSettlementReturned && (
                          <button className="btn-primary text-xs px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 border-amber-500" onClick={() => navigate(`/applications/${app.id}`)}>↩ {lang === 'en' ? 'Fix' : '訂正'}</button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>

            {/* Sentinel — h-px keeps it invisible; IntersectionObserver fires 200px early */}
            <div ref={sentinelRef} className="h-px" />

            {isFetchingNextPage ? (
              <div className="px-5 py-3 flex items-center justify-center">
                <RingoLoader.Inline />
              </div>
            ) : hasNextPage ? (
              <div className="mt-2 px-5 py-3 flex items-center gap-2.5 rounded-2xl border border-amber-200/40 bg-amber-50/60 text-amber-700 text-xs">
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
            ) : sorted.length >= PAGE ? (
              <div className="px-5 py-3 flex items-center justify-center text-warmgray-300 text-xs">
                {lang === 'en' ? 'All records loaded' : '全件表示済み'}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </Layout>
  );
}
