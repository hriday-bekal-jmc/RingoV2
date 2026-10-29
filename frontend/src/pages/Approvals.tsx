import { useState, useCallback, useEffect, useMemo } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useInfiniteQuery, useQuery, keepPreviousData } from '@tanstack/react-query';
import { useScrollEnd } from '../hooks/useScrollEnd';
import { useDelayedLoading } from '../hooks/useDelayedLoading';
import apiClient from '../services/apiClient';
import Layout from '../components/common/Layout';
import { useLang } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { usePermissions } from '../hooks/usePermissions';
import RingoLoader from '../components/common/RingoLoader';
import AmountPreview, { amountLegend } from '../components/common/AmountPreview';
import { Sk } from '../components/common/Skeleton';
import UserAvatar from '../components/common/UserAvatar';
import CustomSelect from '../components/forms/CustomSelect';
import CalendarPicker from '../components/forms/CalendarPicker';

// File URLs are same-origin (vite proxy /api in dev, reverse proxy in prod)

// ── Types ─────────────────────────────────────────────────────────────────────

interface RowTextPreview { label: string; label_en: string; value: string }
interface RowNumberPreview {
  label: string; label_en: string; value: number | null;
  compare_label?: string; compare_label_en?: string; compare_value?: number | null;
  is_different: boolean;
}
interface RowPreview { text: RowTextPreview | null; numbers: RowNumberPreview[] }

interface Application {
  id: string;
  application_number: string | null;
  status: string;
  row_preview?: RowPreview | null;
  created_at: string;
  template_name: string;
  pattern_id?: number;
  applicant_name?: string;
  applicant_avatar?: string | null;
  department_name?: string;
  current_step_id: string;
  current_step: number;
  current_stage?: string;
  total_steps: number;
  current_step_label?: string;
  current_step_action?: string;
  current_approver_name?: string;
  current_approver_avatar?: string | null;
}

import StepBar from '../components/common/StepBar';

export default function Approvals() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [systemView, setSystemView] = useState(searchParams.get('system') === '1');
  const [confirmFilter, setConfirmFilter] = useState(searchParams.get('action') === 'confirm');
  /* 並べ替え — 申請日. 古い順 by default (承認待ちの並べ替え spec: the longest wait on top);
     each user's choice is remembered in this browser. */
  const [sort, setSort] = useState<'asc' | 'desc'>(() => {
    try { return localStorage.getItem('ringo_approvals_sort') === 'desc' ? 'desc' : 'asc'; } catch { return 'asc'; }
  });
  const toggleSort = () => {
    const next = sort === 'asc' ? 'desc' : 'asc';
    setSort(next);
    try { localStorage.setItem('ringo_approvals_sort', next); } catch { /* private mode — fine */ }
  };

  /* 絞り込み. Every one of these goes to the SERVER, never applied to the fetched
     page — the endpoint's own comment says why: filtering a page hides matches on later
     pages and reports a total that disagrees with what is shown.

     Free text is COMMIT-ON-ENTER, not debounced: `fooInput` is the keystroke draft and
     `foo` the committed value, and only the committed one reaches the query key or the
     URL. Same shape as 承認履歴. */
  const [templateId, setTemplateId] = useState(searchParams.get('tpl') ?? 'ALL');
  const [dateFrom, setDateFrom]     = useState(searchParams.get('from') ?? '');
  const [dateTo, setDateTo]         = useState(searchParams.get('to') ?? '');
  const [applicant, setApplicant]           = useState(searchParams.get('who') ?? '');
  const [applicantInput, setApplicantInput] = useState(searchParams.get('who') ?? '');
  const [keyword, setKeyword]               = useState(searchParams.get('q') ?? '');
  const [keywordInput, setKeywordInput]     = useState(searchParams.get('q') ?? '');
  const [stage, setStage]           = useState(searchParams.get('stage') ?? 'ALL');


  // Sync view tabs when URL params change
  useEffect(() => {
    if (searchParams.get('system') === '1') setSystemView(true);
    if (searchParams.get('action') === 'confirm') setConfirmFilter(true);
  }, [searchParams]);

  /* Filters live in the URL, not only in state.
     申請詳細 returns with navigate(-1), which REMOUNTS this page — so anything held
     purely in useState came back reset, and the filters had to be set again every
     time a row was opened. Mirroring them into the query string fixes that, and
     makes the filtered view shareable and refresh-proof as a side effect.

     { replace: true } rather than push: tweaking three filters must not cost three
     presses of 戻る. Defaults are omitted so an unfiltered list keeps a clean URL.
     Same shape as Accounting.tsx, which already worked this way. */
  useEffect(() => {
    const next = new URLSearchParams();
    if (systemView)           next.set('system', '1');
    if (confirmFilter)        next.set('action', 'confirm');
    if (templateId !== 'ALL') next.set('tpl', templateId);
    if (dateFrom)             next.set('from', dateFrom);
    if (dateTo)               next.set('to', dateTo);
    if (applicant.trim())     next.set('who', applicant.trim());
    if (keyword.trim())       next.set('q', keyword.trim());
    if (stage !== 'ALL')      next.set('stage', stage);
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [systemView, confirmFilter, templateId, dateFrom, dateTo, applicant, keyword, stage]);
  const { t, lang } = useLang();
  const { user } = useAuth();
  // Company-wide view is granted by 全社閲覧 or 全社承認 (admin includes both), so
  // it is no longer admin-only. The server re-checks the same capability on
  // ?all=true, so flipping this in devtools grants nothing.
  const perms = usePermissions(user?.role, user?.is_admin);
  const canSeeAll = perms.canViewAll || perms.canApproveAll;
  const dateLocale = lang === 'en' ? 'en-US' : 'ja-JP';

  /* Shared ['templates'] key — Dashboard, 申請履歴 and 承認履歴 already populate it, so
     this costs no extra request. Mapped by ID: the endpoint matches a.template_id.
     (申請履歴 keys its own dropdown by `code` — a different contract, do not mix.) */
  const { data: allTemplates } = useQuery<Array<{ id: string; title_ja: string }>>({
    queryKey: ['templates'],
    queryFn:  async () => (await apiClient.get('/templates')).data,
    staleTime: 5 * 60_000,
  });
  const templateOptions = useMemo(() => {
    const all = { value: 'ALL', label: lang === 'en' ? 'All templates' : '全テンプレート' };
    if (!allTemplates?.length) return [all];
    return [all, ...allTemplates.map((x) => ({ value: x.id, label: x.title_ja }))];
  }, [allTemplates, lang]);

  /* 承認種別 = the PHASE the waiting step belongs to. Deliberately not the step type:
     the two tabs above already split 承認待ち from 確認待ち, so a second control for the
     same thing could only contradict them. */
  const stageOptions = [
    { value: 'ALL',        label: lang === 'en' ? 'All'        : '全て' },
    { value: 'RINGI',      label: lang === 'en' ? 'Ringi'      : '稟議' },
    { value: 'SETTLEMENT', label: lang === 'en' ? 'Settlement' : '精算' },
  ];

  const filterQuery = useMemo(() => {
    const q = new URLSearchParams();
    if (templateId !== 'ALL') q.set('template_id', templateId);
    if (dateFrom)             q.set('date_from', dateFrom);
    if (dateTo)               q.set('date_to', dateTo);
    if (applicant)            q.set('applicant', applicant);
    if (keyword)              q.set('keyword', keyword);
    if (stage !== 'ALL')      q.set('stage', stage);
    const str = q.toString();
    return str ? `&${str}` : '';
  }, [templateId, dateFrom, dateTo, applicant, keyword, stage]);

  /* Lists EVERY filter. 承認履歴's equivalent omits one, so a stale value there leaves
     the リセット button hidden while the list is still filtered. */
  const hasFilters = templateId !== 'ALL' || !!dateFrom || !!dateTo
    || !!applicant || !!keyword || stage !== 'ALL';
  const clearFilters = () => {
    setTemplateId('ALL'); setDateFrom(''); setDateTo('');
    setApplicant(''); setApplicantInput('');
    setKeyword(''); setKeywordInput('');
    setStage('ALL');
  };

  const PAGE = 25;
  const {
    data,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading,
    isFetching,
    isError,
  } = useInfiniteQuery<{ items: Application[]; hasMore: boolean; total: number; offset: number; nextCursor?: string | null }>({
    /* queryKey[0] stays 'pendingApprovals'. SSEProvider invalidates by that prefix, and
       main.tsx excludes it from the persisted cache by an EXACT queryKey[0] match —
       renaming the root would silently break live refresh AND start writing an approval
       inbox to localStorage. */
    queryKey: ['pendingApprovals', systemView, confirmFilter, filterQuery, sort],
    queryFn: async ({ pageParam = null }) => {
      const cursor = pageParam ? `&cursor=${encodeURIComponent(String(pageParam))}` : '';
      return (await apiClient.get(
        `/approvals/pending?limit=${PAGE}&sort=${sort}${systemView ? '&all=true' : ''}${confirmFilter ? '&action_type=CONFIRM' : ''}${filterQuery}${cursor}`
      )).data;
    },
    initialPageParam: null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });

  const showLoader = useDelayedLoading(isLoading);

  // 確認 filtering is server-side (&action_type) — a client filter would only see
  // the pages already fetched and report a total for the unfiltered set.
  const applications = data?.pages.flatMap(p => p.items) ?? [];
  const totalCount = data?.pages[0]?.total ?? applications.length;

  const sentinelRef = useScrollEnd(
    useCallback(() => { if (hasNextPage && !isFetchingNextPage) fetchNextPage(); }, [hasNextPage, isFetchingNextPage, fetchNextPage]),
    hasNextPage ?? false,
  );

  function toggleSystemView() {
    setSystemView(v => !v);
    setConfirmFilter(false);
  }

  return (
    <Layout title={t('title_approvals')}>

      <div className="max-w-[1800px] mx-auto space-y-6">

        {/* Header */}
        <div className="animate-fade-up flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div>
            <p className="section-title mb-0">{t('approvals_inbox')}</p>
            <h2 className="text-2xl font-bold text-warmgray-800 mt-1">{t('title_approvals')}</h2>
            <p className="text-sm text-warmgray-400 mt-1">{t('approvals_subtitle')}</p>
          </div>
          {/* Right: Mine | Select | Approval | Confirm */}
          <div className="flex items-center gap-1.5 flex-wrap shrink-0 mt-1 justify-end">
            {/* Company-wide toggle — granted by 全社閲覧 / 全社承認 (admin includes both) */}
            {canSeeAll && (
              <button
                onClick={toggleSystemView}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all duration-150 ${
                  systemView
                    ? 'bg-white/60 text-warmgray-500 border-white/80 hover:bg-white/90 hover:text-warmgray-800'
                    : 'bg-warmgray-800 text-white border-warmgray-700 shadow-sm hover:bg-warmgray-700'
                }`}
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6A2.25 2.25 0 016 3.75h2.25A2.25 2.25 0 0110.5 6v2.25a2.25 2.25 0 01-2.25 2.25H6a2.25 2.25 0 01-2.25-2.25V6zM3.75 15.75A2.25 2.25 0 016 13.5h2.25a2.25 2.25 0 012.25 2.25V18a2.25 2.25 0 01-2.25 2.25H6A2.25 2.25 0 013.75 18v-2.25zM13.5 6a2.25 2.25 0 012.25-2.25H18A2.25 2.25 0 0120.25 6v2.25A2.25 2.25 0 0118 10.5h-2.25a2.25 2.25 0 01-2.25-2.25V6zM13.5 15.75a2.25 2.25 0 012.25-2.25H18a2.25 2.25 0 012.25 2.25V18A2.25 2.25 0 0118 20.25h-2.25A2.25 2.25 0 0113.5 18v-2.25z" />
                </svg>
                {systemView ? (lang === 'en' ? 'My View' : 'マイビュー') : (lang === 'en' ? 'Company View' : '全社ビュー')}
              </button>
            )}
            {/* 並べ替え — 申請日 古い順 / 新しい順 */}
            <button
              type="button"
              onClick={toggleSort}
              title={lang === 'en'
                ? (sort === 'asc' ? 'Sorted oldest first — click for newest first' : 'Sorted newest first — click for oldest first')
                : (sort === 'asc' ? '申請日の古い順に表示中（クリックで新しい順）' : '申請日の新しい順に表示中（クリックで古い順）')}
              aria-label={lang === 'en' ? 'Change sort order' : '並べ替えを切り替える'}
              className="flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all duration-150 bg-white/60 text-warmgray-600 border-white/80 hover:bg-white/90 hover:text-warmgray-800"
            >
              <span aria-hidden="true">{sort === 'asc' ? '↑' : '↓'}</span>
              {lang === 'en'
                ? (sort === 'asc' ? 'Oldest first' : 'Newest first')
                : (sort === 'asc' ? '申請日：古い順' : '申請日：新しい順')}
            </button>
            {/* Approval / Confirm tabs */}
            <div className="flex items-center gap-1">
              <button
                onClick={() => setConfirmFilter(false)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all duration-150 ${
                  !confirmFilter
                    ? 'bg-ringo-500 text-white border-ringo-500 shadow-sm'
                    : 'bg-white/60 text-warmgray-500 border-white/80 hover:bg-white/90'
                }`}
              >
                {lang === 'en' ? 'Pending Approval' : '承認待ち'}
                {totalCount > 0 && !confirmFilter && <span className={`ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] ${!confirmFilter ? 'bg-white/30' : 'bg-ringo-100 text-ringo-600'}`}>{totalCount}</span>}
              </button>
              {!systemView && (
                <button
                  onClick={() => setConfirmFilter(true)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all duration-150 ${
                    confirmFilter
                      ? 'bg-amber-500 text-white border-amber-500 shadow-sm'
                      : 'bg-white/60 text-warmgray-500 border-white/80 hover:bg-white/90'
                  }`}
                >
                  {lang === 'en' ? 'Pending Confirmation' : '確認待ち'}
                  {applications.length > 0 && confirmFilter && <span className="ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] bg-white/30">{applications.length}</span>}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* System-view banner */}
        {canSeeAll && systemView && (
          <div className="animate-fade-up flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-warmgray-800/90 text-white text-xs font-semibold">
            <svg className="w-4 h-4 shrink-0 text-mustard-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.964-7.178z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            {lang === 'en'
              ? 'Company-wide view — showing all pending approvals'
              : '全社ビュー — 全ての承認待ちを表示中'}
            <button onClick={toggleSystemView} className="ml-auto text-white/60 hover:text-white transition-colors">
              {lang === 'en' ? '✕ Back to mine' : '✕ 自分に戻す'}
            </button>
          </div>
        )}

        {/* 絞り込み — relative z-10 so the CalendarPicker / CustomSelect popovers escape
            the results card's stacking context instead of being clipped by it. */}
        <div className="animate-fade-up card space-y-4 relative z-10" style={{ animationDelay: '60ms' }}>
          <div className="flex items-center justify-between">
            <p className="section-title mb-0">{lang === 'en' ? 'Filters' : '絞り込み'}</p>
            {hasFilters && (
              <button onClick={clearFilters} className="btn-ghost btn-sm text-ringo-500 hover:text-ringo-600">
                ✕ {lang === 'en' ? 'Clear' : 'リセット'}
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            <div>
              <label className="label">{lang === 'en' ? 'Application Type' : '申請区分'}</label>
              <CustomSelect options={templateOptions} value={templateId} onChange={setTemplateId} />
            </div>

            <div>
              <label className="label">{lang === 'en' ? 'From (application date)' : '期間（申請日）開始'}</label>
              <CalendarPicker value={dateFrom} onChange={setDateFrom} />
            </div>

            <div>
              <label className="label">{lang === 'en' ? 'To (application date)' : '期間（申請日）終了'}</label>
              <CalendarPicker value={dateTo} onChange={setDateTo} />
            </div>

            {/* Free text commits on Enter, never per keystroke — each commit is a fetch
                AND a URL write, so typing a name would otherwise fire both ten times. */}
            <div>
              <label className="label">{lang === 'en' ? 'Applicant' : '申請者'}</label>
              <div className="relative">
                <input
                  className="input pr-8"
                  placeholder={lang === 'en' ? 'Search name…' : '氏名で検索'}
                  value={applicantInput}
                  onChange={(e) => setApplicantInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') setApplicant(applicantInput.trim()); }}
                />
                {applicantInput && (
                  <button
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-warmgray-400 hover:text-warmgray-600"
                    onClick={() => { setApplicantInput(''); setApplicant(''); }}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                )}
              </div>
              {applicantInput.trim() !== applicant && applicantInput.trim() && (
                <button
                  className="text-[11px] text-ringo-500 hover:text-ringo-600 mt-1 px-0.5"
                  onClick={() => setApplicant(applicantInput.trim())}
                >
                  {lang === 'en' ? 'Press Enter to search →' : 'Enter で検索 →'}
                </button>
              )}
            </div>

            <div>
              <label className="label">{lang === 'en' ? 'Keyword' : 'キーワード'}</label>
              <div className="relative">
                <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-warmgray-400 pointer-events-none"
                  fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M16.65 16.65A7.5 7.5 0 104.5 4.5a7.5 7.5 0 0012.15 12.15z" />
                </svg>
                <input
                  className="input pl-8 pr-8"
                  placeholder={lang === 'en' ? 'Search form name, number…' : '申請名・申請番号で検索'}
                  value={keywordInput}
                  onChange={(e) => setKeywordInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') setKeyword(keywordInput.trim()); }}
                />
                {keywordInput && (
                  <button
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-warmgray-400 hover:text-warmgray-600"
                    onClick={() => { setKeywordInput(''); setKeyword(''); }}
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                )}
              </div>
              {keywordInput.trim() !== keyword && keywordInput.trim() && (
                <button
                  className="text-[11px] text-ringo-500 hover:text-ringo-600 mt-1 px-0.5"
                  onClick={() => setKeyword(keywordInput.trim())}
                >
                  {lang === 'en' ? 'Press Enter to search →' : 'Enter で検索 →'}
                </button>
              )}
            </div>

            <div>
              <label className="label">{lang === 'en' ? 'Approval type' : '承認種別'}</label>
              <CustomSelect options={stageOptions} value={stage} onChange={setStage} />
            </div>
          </div>
        </div>

        {/* Loading */}
        {showLoader && (
          <div className="card !p-0 md:overflow-hidden">
            <table className="table-base table-responsive table-fixed w-full">
              <thead>
                <tr>
                  <th>{t('approvals_col_app')}</th>
                  <th>{t('approvals_col_step')}</th>
                  <th>{t('approvals_col_date')}</th>
                  <th className="hidden md:table-cell text-right w-32 leading-tight">{lang === 'en' ? 'Amount' : '金額'}<br /><span className="font-normal normal-case tracking-normal text-warmgray-300 text-[10px]">{amountLegend(lang)}</span></th>
                </tr>
              </thead>
              <tbody className="md:divide-y md:divide-white/30">
                {[...Array(8)].map((_, i) => (
                  <tr key={i}>
                    <td>
                      <div className="flex items-center gap-3">
                        <Sk.Circle size="md" />
                        <div className="space-y-1.5">
                          <Sk.Line w={i % 2 === 0 ? 'w-36' : 'w-28'} h="h-3.5" />
                          <Sk.Line w="w-20" h="h-2.5" />
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="space-y-1.5">
                        <Sk.Line w="w-24" h="h-3" />
                        <Sk.Line w="w-16" h="h-2.5" />
                      </div>
                    </td>
                    <td><Sk.Line w="w-20" h="h-3" /></td>
                    <td className="hidden md:table-cell" />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Error */}
        {isError && (
          <div className="card text-ringo-600 text-sm text-center py-8">
            {t('approvals_error_msg')}
          </div>
        )}

        {/* Empty */}
        {!isLoading && applications.length === 0 && (
          <div className="card flex flex-col items-center justify-center py-20 text-warmgray-400">
            <span className="text-4xl mb-3">✅</span>
            <p className="text-sm font-medium">{t('approvals_no_items')}</p>
            <p className="text-xs mt-1 text-warmgray-300">{t('approvals_all_done')}</p>
          </div>
        )}

        {/* Table */}
        {applications.length > 0 && (
          <div className={`card !p-0 md:overflow-hidden animate-fade-up transition-opacity duration-200 ${isFetching && !isFetchingNextPage ? 'opacity-60 pointer-events-none' : 'opacity-100'}`}>
            <table className="table-base table-responsive table-fixed w-full">
              <thead>
                <tr>
                  <th>{t('approvals_col_app')}</th>
                  <th className="w-48">{t('approvals_col_step')}</th>
                  <th className="w-24">{t('approvals_col_date')}</th>
                  <th className="hidden md:table-cell text-right w-32 leading-tight">{lang === 'en' ? 'Amount' : '金額'}<br /><span className="font-normal normal-case tracking-normal text-warmgray-300 text-[10px]">{amountLegend(lang)}</span></th>
                </tr>
              </thead>
              <tbody className="md:divide-y md:divide-white/30">
                {applications.map((app, i) => {
                  const hasDiff = app.row_preview?.numbers.some((n) => n.is_different) ?? false;
                  return (
                  <tr
                    key={app.id}
                    className={`cursor-pointer hover:bg-white/50 transition-colors duration-100 group animate-fade-up${
                      hasDiff ? ' bg-amber-50/80' : ''}`}
                    style={{ animationDelay: `${Math.min(i, 14) * 30}ms` }}
                    /* Straight to the detail page — it shows per-step comments,
                       settlement data, 経理調整 and provenance that the modal never did,
                       and it is the one place approving happens now. */
                    onClick={() => navigate(`/applications/${app.id}`)}
                  >
                    <td data-label={t('approvals_col_app')} className={hasDiff ? 'border-l-[3px] border-amber-500' : ''}>
                      <div className="flex items-center gap-3 md:justify-start justify-end min-w-0">
                        <UserAvatar name={app.applicant_name ?? '?'} avatarUrl={app.applicant_avatar} size={8} />
                        <div className="min-w-0 md:text-left text-right">
                          <div className="flex items-center gap-2 md:justify-start justify-end">
                            <p className="text-sm font-semibold text-warmgray-800 truncate">{app.template_name}</p>
                            {app.current_stage === 'SETTLEMENT' && (
                              <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-teal-100 text-teal-700">{t('approvals_settlement_badge')}</span>
                            )}
                            {app.current_step_action === 'CONFIRM' && (
                              <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 border border-amber-200">{lang === 'en' ? 'Confirm' : '確認'}</span>
                            )}
                          </div>
                          {app.row_preview?.text && (
                            <p className="text-[11px] text-warmgray-600 mt-0.5 truncate font-medium md:max-w-[200px]">
                              {lang === 'en' ? app.row_preview.text.label_en : app.row_preview.text.label}
                              {': '}
                              {app.row_preview.text.value}
                            </p>
                          )}
                          <p className="text-[11px] text-warmgray-400 mt-0.5 truncate">
                            {app.applicant_name}
                            {app.department_name && app.department_name !== '—' && (
                              <span className="ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-surface-100/80 text-warmgray-500 border border-surface-200/60">
                                {app.department_name}
                              </span>
                            )}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td data-label={t('approvals_col_step')}>
                      <div className="md:text-left text-right">
                        <div className="flex items-center md:justify-start justify-end">
                          <StepBar current={Number(app.current_step)} total={Number(app.total_steps)} size="md" />
                        </div>
                        {app.current_step_label && (
                          <p className="text-[10px] text-warmgray-400 mt-1 truncate md:max-w-[120px]">{app.current_step_label}</p>
                        )}
                      </div>
                    </td>
                    <td data-label={t('approvals_col_date')} className="text-[11px] text-warmgray-400 whitespace-nowrap">
                      {new Date(app.created_at).toLocaleDateString(dateLocale, { month: 'short', day: 'numeric' })}
                    </td>
                    <td className="hidden md:table-cell text-right w-32 align-middle">
                      {app.row_preview?.numbers && app.row_preview.numbers.length > 0 && (
                        <AmountPreview numbers={app.row_preview.numbers} />
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>

            {/* Sentinel — invisible h-px; observer fires 200px before bottom */}
            <div ref={sentinelRef} className="h-px" />
            {(isFetchingNextPage || (!hasNextPage && applications.length >= PAGE)) && (
              <div className="px-5 py-3 flex items-center justify-center gap-2 text-warmgray-400 text-xs border-t border-white/20">
                {isFetchingNextPage ? (
                  <RingoLoader.Inline />
                ) : (
                  <span className="text-warmgray-300">{lang === 'en' ? 'All loaded' : '全件表示済み'}</span>
                )}
              </div>
            )}
          </div>
        )}

      </div>

    </Layout>
  );
}
