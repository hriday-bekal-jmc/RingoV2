import { useState, useCallback, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useQuery, useInfiniteQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { useScrollEnd } from '../hooks/useScrollEnd';
import { useDelayedLoading } from '../hooks/useDelayedLoading';
import apiClient from '../services/apiClient';
import Layout from '../components/common/Layout';
import Toast, { useToast } from '../components/common/Toast';
import ConfirmDialog from '../components/common/ConfirmDialog';
import { useLang } from '../context/LanguageContext';
import PatternBadge from '../components/common/PatternBadge';
import { useAuth } from '../context/AuthContext';
import { usePermissions } from '../hooks/usePermissions';
import RingoLoader from '../components/common/RingoLoader';
import AmountPreview, { amountLegend } from '../components/common/AmountPreview';
import { Sk } from '../components/common/Skeleton';
import TransportationDetail from '../components/forms/TransportationDetail';
import DetailFieldGrid from '../components/forms/DetailFieldGrid';
import { flattenFieldGroups } from '../components/forms/fieldLayout';
import UserAvatar from '../components/common/UserAvatar';

// File URLs are same-origin (vite proxy /api in dev, reverse proxy in prod)

// ── Types ─────────────────────────────────────────────────────────────────────
interface FormField {
  name: string;
  label: string;
  label_en?: string | null;
  type: string;
  required?: boolean;
  fields?: FormField[];
}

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

import RouteTimeline from '../components/common/RouteTimeline';
import { motion, AnimatePresence } from 'framer-motion';

// ── Full application detail panel (opened from DetailModal) ──────────────────
interface AppDetailData {
  id: string;
  application_number: string | null;
  status: string;
  has_settlement?: boolean;
  form_data: Record<string, unknown>;
  settlement_data?: Record<string, unknown> | null;
  schema_definition: { fields: FormField[] } | null;
  settlement_schema?: { fields: FormField[] } | null;
  template_name: string;
  applicant_name: string;
  applicant_avatar?: string | null;
  created_at: string;
  pattern_id?: number | null;
  component_type?: string | null;
  applicant_daily_rate?: number | null;
  transfer_date?: string | null;
  transfer_proof_url?: string | null;
  accounting_note?: string | null;
  steps: Array<{
    step_order: number;
    stage: string;
    /** RINGI | SETTLEMENT | SETTLE_MGR | CONFIRM — drives the timeline's phase bands. */
    slot_type?: string | null;
    action_type?: string | null;
    /** Provenance — see components/common/ActedAs.tsx */
    acted_as?: string | null;
    actor_name?: string | null;
    status: string;
    label: string;
    comment: string | null;
    acted_at: string | null;
    approver_name: string | null;
    approver_avatar?: string | null;
  }>;
}

// ── Application Detail Modal ──────────────────────────────────────────────────
interface DetailModalProps {
  app: Application;
  onClose: () => void;
  onAction: (id: string, action: 'approve' | 'return' | 'reject', comment: string) => void;
  isMutating: boolean;
  proxyMode?: boolean; // When true: only proxy-approve action available (no return/reject)
}

function DetailModal({ app, onClose, onAction, isMutating, proxyMode = false }: DetailModalProps) {
  const { t, lang } = useLang();
  const navigate = useNavigate();
  const dateLocale = lang === 'en' ? 'en-US' : 'ja-JP';
  const [activeAction, setActiveAction] = useState<'approve' | 'return' | 'reject' | null>(null);
  const [comment, setComment] = useState('');
  const {
    data: detail,
    isLoading: isDetailLoading,
    isError: isDetailError,
  } = useQuery<AppDetailData>({
    queryKey: ['appDetail', app.id],
    queryFn: async () => (await apiClient.get(`/applications/${app.id}`)).data,
    staleTime: 60_000,
  });

  const viewApp = { ...app, ...detail } as Application & Partial<AppDetailData>;

  const [showRoute, setShowRoute] = useState(false);

  // Current-stage timeline (drives the slim strip + expandable route view).
  const stageStepsAll = (detail?.steps ?? [])
    .filter((s) => app.current_stage === 'SETTLEMENT' ? s.stage === 'SETTLEMENT' : (s.stage === 'RINGI' || !s.stage))
    .filter((s) => s.status !== 'CANCELLED')
    .sort((a, b) => a.step_order - b.step_order)
    .map((s) => ({ ...s, approver_name: s.approver_name ?? undefined }));
  // A return + resubmit creates a NEW round (step_order 101+, 201+…). The route
  // should show only the CURRENT (latest) round — older rounds are superseded
  // history, and showing them duplicates every approver with jumbled numbers.
  const maxRound = stageStepsAll.length
    ? Math.max(...stageStepsAll.map((s) => Math.floor(s.step_order / 100)))
    : 0;
  const stageSteps = stageStepsAll.filter((s) => Math.floor(s.step_order / 100) === maxRound);
  const currentStepOrder = stageSteps.find((s) => s.status === 'PENDING')?.step_order;

  // Headline value shown on the approval page = the admin-chosen amount_field of
  // the CURRENT phase's schema, read from that phase's data (ringi→form_data,
  // settlement→settlement_data). Falls back to the list row-preview amount only
  // until the detail (schema) loads.
  const isSettleStage = app.current_stage === 'SETTLEMENT';
  const phaseSchema = isSettleStage ? viewApp.settlement_schema : viewApp.schema_definition;
  const phaseData: Record<string, unknown> = (isSettleStage ? viewApp.settlement_data : viewApp.form_data) ?? {};
  const headlineField = flattenFieldGroups(phaseSchema?.fields ?? []).find((f: any) => f.amount_field) as
    | { name: string; label?: string; label_en?: string; money?: boolean; unit?: string } | undefined;
  let headlineLabel: string | null = null;
  let headlineText:  string | null = null;
  if (headlineField) {
    const raw = phaseData[headlineField.name];
    const n = raw == null || raw === '' ? NaN : Number(raw);
    if (Number.isFinite(n)) {
      headlineLabel = (lang === 'en' ? (headlineField.label_en || headlineField.label) : headlineField.label) || (lang === 'en' ? 'Amount' : '金額');
      headlineText = headlineField.money ? `${n.toLocaleString('ja-JP')}円`
        : headlineField.unit ? `${n.toLocaleString('ja-JP')} ${headlineField.unit}`
        : n.toLocaleString('ja-JP');
    }
  } else if (app.row_preview?.numbers?.[0]?.value != null) {
    // pre-detail fallback (list preview)
    headlineLabel = lang === 'en' ? 'Amount' : '金額';
    headlineText = `${app.row_preview.numbers[0].value.toLocaleString('ja-JP')}円`;
  }

  const isConfirmStep = app.current_step_action === 'CONFIRM';

  const actionConfig = {
    approve: {
      title:    proxyMode
        ? (lang === 'en' ? 'Proxy Approve' : '代理承認')
        : isConfirmStep
          ? (lang === 'en' ? 'Confirm' : '確認する')
          : t('approvals_approve_btn'),
      btnClass: 'btn-primary',
      require:  false,
      icon:     proxyMode ? '↔' : '✓',
      iconBg:   proxyMode ? 'bg-violet-100 text-violet-600' : 'bg-emerald-100 text-emerald-600',
    },
    return:  { title: t('btn_return'), btnClass: 'btn-outline', require: true, icon: '↩', iconBg: 'bg-amber-100 text-amber-600' },
    reject:  { title: t('btn_reject'), btnClass: 'btn-danger',  require: true, icon: '✕', iconBg: 'bg-red-100 text-red-600'    },
  };

  const isFinal = activeAction === 'approve' && Number(app.current_step) === Number(app.total_steps);
  const cfg = activeAction ? actionConfig[activeAction] : null;
  const canSubmit = !cfg?.require || comment.trim().length > 0;

  const handleSubmit = () => {
    if (!activeAction || !canSubmit) return;
    onAction(app.id, activeAction, comment);
  };

  // Portal — see AppDetailPanel comment above for rationale.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 md:p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-warmgray-900/60 backdrop-blur-sm" onClick={onClose} />

      {/* Panel */}
      <div className="relative glass rounded-none md:rounded-3xl shadow-2xl w-full max-w-5xl max-h-[100dvh] md:max-h-[90vh] flex flex-col animate-scale-in overflow-hidden">

        {/* Header */}
        <div className="px-7 pt-7 pb-5 border-b border-white/30 shrink-0">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <UserAvatar name={app.applicant_name ?? '?'} avatarUrl={app.applicant_avatar} size={10} />
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-lg font-bold text-warmgray-800 leading-tight">{app.template_name}</h3>
                  <PatternBadge patternId={app.pattern_id} size="sm" />
                </div>
                {app.applicant_name && (
                  <p className="text-xs text-warmgray-500 mt-0.5">
                    {t('approvals_applicant_lbl')}: {app.applicant_name}
                    {app.department_name && app.department_name !== '—' && (
                      <span className="ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-surface-100/80 text-warmgray-500 border border-surface-200/60">
                        {app.department_name}
                      </span>
                    )}
                  </p>
                )}
                <p className="text-[11px] text-warmgray-400 mt-0.5">
                  {new Date(app.created_at).toLocaleDateString(dateLocale, { year: 'numeric', month: 'long', day: 'numeric' })}
                </p>
              </div>
            </div>
            {/* X close — top right */}
            <button
              onClick={onClose}
              className="shrink-0 w-8 h-8 rounded-xl bg-surface-100/80 hover:bg-surface-200/80 flex items-center justify-center text-warmgray-400 hover:text-warmgray-800 transition-all"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          {/* Decision summary — amount + current step + a compact approver strip
              (avatars + names), always visible so the approver decides without
              scrolling. Full banded route is one tap away. */}
          <div className="mt-4 space-y-2.5">
            <div className="flex items-center gap-3 flex-wrap">
              {headlineText != null && (
                <span className="inline-flex items-baseline gap-1.5 px-3 py-1.5 rounded-xl bg-warmgray-800 text-white shrink-0">
                  <span className="text-[10px] font-semibold uppercase tracking-widest opacity-70">{headlineLabel}</span>
                  <span className="text-base font-bold tabular-nums">{headlineText}</span>
                </span>
              )}
              {app.current_step_label && (
                <span className="text-[11px] text-warmgray-500 font-medium truncate">
                  {app.current_step_label} ・ {Number(app.current_step)}/{Number(app.total_steps)}
                </span>
              )}
              {stageSteps.length > 0 && (
                <button
                  onClick={() => setShowRoute((v) => !v)}
                  className="ml-auto shrink-0 inline-flex items-center gap-1 text-[11px] font-semibold text-ringo-500 hover:text-ringo-600 transition-colors"
                >
                  {lang === 'en' ? 'Route' : '承認ルート'}
                  <svg className={`w-3 h-3 transition-transform ${showRoute ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
              )}
            </div>

            {/* Route — collapsed shows the FULL route compactly (avatars + names);
                expanded swaps to the detailed centered timeline. The wrapper animates
                its height smoothly (framer `layout`); the two views crossfade. */}
            {stageSteps.length > 0 && (
              <AnimatePresence mode="wait" initial={false}>
                {showRoute ? (
                  <motion.div
                    key="route-full"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ height: { duration: 0.26, ease: [0.4, 0, 0.2, 1] }, opacity: { duration: 0.18 } }}
                    style={{ overflow: 'hidden' }}
                  >
                    <div className="pt-1">
                      <RouteTimeline
                        steps={stageSteps}
                        currentStep={currentStepOrder}
                        accent={app.current_stage === 'SETTLEMENT' ? 'teal' : 'ringo'}
                        autoCenter
                        lang={lang}
                      />
                    </div>
                  </motion.div>
                ) : (
                  <motion.div
                    key="route-compact"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ height: { duration: 0.26, ease: [0.4, 0, 0.2, 1] }, opacity: { duration: 0.18 } }}
                    style={{ overflow: 'hidden' }}
                  >
                    <div className="flex items-center gap-1 overflow-x-auto pb-1 scrollbar-none">
                      {stageSteps.map((s, i) => {
                        const isCurrent = s.step_order === currentStepOrder;
                        const isDone = s.status === 'APPROVED';
                        const name = s.approver_name ?? s.label;
                        return (
                          <div key={s.step_order} className="flex items-center gap-1 shrink-0">
                            {i > 0 && <span className={`w-4 h-px shrink-0 ${isDone || isCurrent ? 'bg-emerald-300' : 'bg-warmgray-200'}`} />}
                            <div className="flex flex-col items-center gap-0.5 w-[54px]" title={name}>
                              <UserAvatar
                                name={name}
                                avatarUrl={s.approver_avatar ?? undefined}
                                size={7}
                                ring={isCurrent ? 'ring-2 ring-ringo-500' : isDone ? 'ring-2 ring-emerald-400/70' : 'ring-1 ring-white/70'}
                                className={isDone ? 'opacity-70' : ''}
                              />
                              <span className={`text-[9px] leading-tight text-center truncate w-full ${isCurrent ? 'text-ringo-600 font-bold' : 'text-warmgray-500 font-medium'}`}>
                                {name}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            )}
          </div>
        </div>

        {/* Body — scrollable */}
        <div className="flex-1 overflow-y-auto overflow-x-hidden">
          <div className="px-4 sm:px-6 py-4 space-y-4">

            {isDetailLoading && <RingoLoader.Block label={t('loading')} />}
            {isDetailError && (
              <div className="text-sm text-ringo-500 text-center py-8">{t('approvals_error_msg')}</div>
            )}

            {/* 精算内容 — white card block (settlement stage) */}
            {!isDetailLoading && !isDetailError && app.current_stage === 'SETTLEMENT' && viewApp.settlement_data && (
              <div className="card !p-4 sm:!p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <span className="text-base">💴</span>
                  <p className="section-title mb-0 text-teal-600">{t('approvals_settle_content')}</p>
                </div>
                <DetailFieldGrid schemaFields={viewApp.settlement_schema?.fields} data={viewApp.settlement_data} settlement dense />
              </div>
            )}

            {/* 元の稟議内容 — separate white card block, clear division from 精算 */}
            {!isDetailLoading && !isDetailError && viewApp.form_data && (
              <div className="card !p-4 sm:!p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <div className="w-1 h-4 rounded-full bg-gradient-to-b from-ringo-400 to-ringo-600" />
                  <p className="section-title mb-0">
                    {app.current_stage === 'SETTLEMENT' ? t('approvals_original') : t('approvals_content')}
                  </p>
                </div>
                {(viewApp as AppDetailData).component_type === 'transportation' ? (
                  <TransportationDetail
                    formData={viewApp.form_data as Record<string, unknown>}
                    dailyAllowanceRate={(viewApp as AppDetailData).applicant_daily_rate}
                    schema={(viewApp as AppDetailData).schema_definition ?? undefined}
                  />
                ) : (
                  <DetailFieldGrid schemaFields={viewApp.schema_definition?.fields} data={viewApp.form_data} dense />
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer — action area */}
        <div className="px-4 sm:px-7 py-4 sm:py-5 border-t border-white/30 bg-surface-50/40 shrink-0">
          {activeAction ? (
            <div className="space-y-3 animate-scale-in">
              {/* Action header */}
              <div className="flex items-center gap-2">
                <div className={`w-8 h-8 rounded-xl flex items-center justify-center font-bold text-sm ${cfg!.iconBg}`}>
                  {cfg!.icon}
                </div>
                <div>
                  <p className="text-sm font-bold text-warmgray-800">{cfg!.title}</p>
                  {isFinal && (
                    <p className="text-xs text-emerald-600 font-medium">{t('approvals_final_hint')}</p>
                  )}
                </div>
              </div>

              {/* Comment field */}
              <div>
                <label className="label-normal text-xs">
                  {t('approvals_comment')}
                  {cfg!.require
                    ? <span className="text-ringo-500 ml-1">{t('required')}</span>
                    : <span className="text-warmgray-400 ml-1 font-normal">{t('optional')}</span>
                  }
                </label>
                <textarea
                  className={`input resize-none text-sm ${cfg!.require && !comment.trim() ? 'border-amber-300/80 focus:ring-amber-400/50' : ''}`}
                  rows={2}
                  placeholder={activeAction === 'approve' ? t('approvals_approve_ph') : t('approvals_reason_ph')}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  autoFocus
                />
                {cfg!.require && !comment.trim() && (
                  <p className="text-xs text-amber-600 mt-1 flex items-center gap-1">
                    <span>⚠</span>{t('action_require_comment')}
                  </p>
                )}
              </div>

              {/* Submit / cancel */}
              <div className="flex gap-2">
                <button className="btn-ghost text-xs" onClick={() => { setActiveAction(null); setComment(''); }}>
                  {t('approvals_back')}
                </button>
                <div className="flex-1" />
                <button
                  className={`${cfg!.btnClass} text-sm`}
                  disabled={isMutating || !canSubmit}
                  onClick={handleSubmit}
                >
                  {isMutating ? t('approvals_processing') : cfg!.title}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2">
              {/* 詳細 — opens the full application detail page (same as History) */}
              <button
                onClick={() => { onClose(); navigate(`/applications/${app.id}`); }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-ringo-50/80 hover:bg-ringo-100/80 text-ringo-500 hover:text-ringo-700 text-xs font-bold transition-all border border-ringo-200/60 shrink-0"
              >
                {lang === 'en' ? 'Details' : '詳細'}
                <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5L21 12m0 0l-7.5 7.5M21 12H3" />
                </svg>
              </button>
              {/* Action buttons — right */}
              <div className="flex items-center gap-1.5 shrink-0">
                {/* Acknowledgment steps (精算管理 / 確認必須, action_type='CONFIRM')
                    get 確認 only — no 差し戻し / 却下. This guard already covers them
                    because buildChain stamps both phases as CONFIRM. */}
                {!proxyMode && app.current_step_action !== 'CONFIRM' && (
                  <>
                    <button className="btn-outline text-xs sm:text-sm" onClick={() => { setActiveAction('return'); setComment(''); }} disabled={isMutating}>
                      ↩ {t('btn_return')}
                    </button>
                    <button className="btn-danger text-xs sm:text-sm" onClick={() => { setActiveAction('reject'); setComment(''); }} disabled={isMutating}>
                      ✕ {t('btn_reject')}
                    </button>
                  </>
                )}
                <button className="btn-primary text-xs sm:text-sm" onClick={() => { setActiveAction('approve'); setComment(''); }} disabled={isMutating}>
                  {proxyMode
                    ? `↔ ${lang === 'en' ? 'Proxy Approve' : '代理承認'}`
                    : app.current_step_action === 'CONFIRM'
                      ? `✓ ${lang === 'en' ? 'Confirm' : '確認する'}`
                      : Number(app.current_step) === Number(app.total_steps)
                        ? `✓ ${t('approvals_final_btn')}`
                        : `✓ ${t('approvals_approve_btn')}`}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ── Main ──────────────────────────────────────────────────────────────────────
export default function Approvals() {
  const queryClient = useQueryClient();
  const { toast, show: showToast, dismiss } = useToast();
  const [searchParams] = useSearchParams();
  const [selectedApp, setSelectedApp] = useState<Application | null>(null);
  const [systemView, setSystemView] = useState(searchParams.get('system') === '1');
  const [proxyView, setProxyView] = useState(searchParams.get('proxy') === '1');
  const [confirmFilter, setConfirmFilter] = useState(searchParams.get('action') === 'confirm');

  // Sync view tabs when URL params change
  useEffect(() => {
    if (searchParams.get('proxy') === '1') setProxyView(true);
    if (searchParams.get('system') === '1') setSystemView(true);
    if (searchParams.get('action') === 'confirm') setConfirmFilter(true);
  }, [searchParams]);
  const [selectedProxyApp, setSelectedProxyApp] = useState<Application | null>(null);
  // ── Selection / bulk-approve state ────────────────────────────────────────
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkComment, setBulkComment] = useState('');
  const [showBulkConfirm, setShowBulkConfirm] = useState(false);
  const { t, lang } = useLang();
  const { user } = useAuth();
  // Company-wide view is granted by 全社閲覧 or 全社承認 (admin includes both), so
  // it is no longer admin-only. The server re-checks the same capability on
  // ?all=true, so flipping this in devtools grants nothing.
  const perms = usePermissions(user?.role, user?.is_admin);
  const canSeeAll = perms.canViewAll || perms.canApproveAll;
  const dateLocale = lang === 'en' ? 'en-US' : 'ja-JP';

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
    queryKey: ['pendingApprovals', systemView, confirmFilter],
    queryFn: async ({ pageParam = null }) => {
      const cursor = pageParam ? `&cursor=${encodeURIComponent(String(pageParam))}` : '';
      return (await apiClient.get(
        `/approvals/pending?limit=${PAGE}${systemView ? '&all=true' : ''}${confirmFilter ? '&action_type=CONFIRM' : ''}${cursor}`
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

  // ── Proxy approval queue ───────────────────────────────────────────────────
  const {
    data: proxyData,
    hasNextPage: hasNextProxyPage,
    isFetchingNextPage: isFetchingNextProxyPage,
    isLoading: isProxyLoading,
  } = useInfiniteQuery<{ items: Application[]; hasMore: boolean; total: number; nextCursor?: string | null }>({
    queryKey: ['proxyApprovals'],
    queryFn: async ({ pageParam = null }) => {
      const cursor = pageParam ? `&cursor=${encodeURIComponent(String(pageParam))}` : '';
      return (await apiClient.get(`/approvals/pending/proxy?limit=${PAGE}${cursor}`)).data;
    },
    initialPageParam: null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });

  const showProxyLoader = useDelayedLoading(isProxyLoading);

  const proxyApplications = proxyData?.pages.flatMap(p => p.items) ?? [];
  const proxyTotalCount = proxyData?.pages[0]?.total ?? proxyApplications.length;

  const proxyApproveMutation = useMutation({
    mutationFn: async ({ id, comment }: { id: string; comment: string }) =>
      (await apiClient.post(`/approvals/${id}/proxy-approve`, { comment })).data,
    onSuccess: (data) => {
      showToast(data.final ? `↔ 代理承認（最終）しました` : `↔ 代理承認しました`);
      queryClient.invalidateQueries({ queryKey: ['proxyApprovals'] });
      queryClient.invalidateQueries({ queryKey: ['pendingApprovals'] });
      queryClient.invalidateQueries({ queryKey: ['myApplications'] });
      setSelectedProxyApp(null);
    },
    onError: (err: any) => showToast(`代理承認に失敗しました: ${err.response?.data?.error ?? err.message}`, 'error'),
  });

  const sentinelRef = useScrollEnd(
    useCallback(() => { if (hasNextPage && !isFetchingNextPage) fetchNextPage(); }, [hasNextPage, isFetchingNextPage, fetchNextPage]),
    hasNextPage ?? false,
  );

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['pendingApprovals'] });
    queryClient.invalidateQueries({ queryKey: ['proxyApprovals'] });
    queryClient.invalidateQueries({ queryKey: ['myApplications'] });
    setSelectedApp(null);
  }, [queryClient]);

  function toggleSystemView() {
    setSystemView(v => !v);
    setSelectedApp(null);
    setProxyView(false);
    setConfirmFilter(false);
    setSelectedProxyApp(null);
    exitSelectionMode();
  }

  const approveMutation = useMutation({
    mutationFn: async ({ id, comment }: { id: string; comment: string }) =>
      (await apiClient.post(`/approvals/${id}/approve`, { comment })).data,
    onSuccess: (data) => {
      showToast(
        data.completed ? `🎉 ${t('status_completed')} — ${t('toast_submitted')}` :
        data.final ? `✅ ${t('approvals_final_btn')} — ${data.application?.application_number}` :
        `✅ ${t('toast_approved')}`
      );
      invalidate();
    },
    onError: (err: any) => showToast(`${t('toast_approve_fail')}: ${err.message}`, 'error'),
  });

  const returnMutation = useMutation({
    mutationFn: async ({ id, comment }: { id: string; comment: string }) =>
      (await apiClient.post(`/approvals/${id}/return`, { comment })).data,
    onSuccess: () => { showToast(`↩ ${t('toast_returned')}`); invalidate(); },
    onError: (err: any) => showToast(`${t('toast_return_fail')}: ${err.message}`, 'error'),
  });

  const rejectMutation = useMutation({
    mutationFn: async ({ id, comment }: { id: string; comment: string }) =>
      (await apiClient.post(`/approvals/${id}/reject`, { comment })).data,
    onSuccess: () => { showToast(`✕ ${t('toast_rejected')}`); invalidate(); },
    onError: (err: any) => showToast(`${t('toast_reject_fail')}: ${err.message}`, 'error'),
  });

  const handleAction = (id: string, action: 'approve' | 'return' | 'reject', comment: string) => {
    const payload = { id, comment };
    if (action === 'approve') approveMutation.mutate(payload);
    else if (action === 'return') returnMutation.mutate(payload);
    else rejectMutation.mutate(payload);
  };

  const isMutating = approveMutation.isPending || returnMutation.isPending || rejectMutation.isPending || proxyApproveMutation.isPending;

  // ── Bulk approve ──────────────────────────────────────────────────────────
  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const exitSelectionMode = () => {
    setSelectionMode(false);
    setSelectedIds(new Set());
    setBulkComment('');
    setShowBulkConfirm(false);
  };

  const selectAll = () => {
    const list = proxyView ? proxyApplications : applications;
    setSelectedIds(new Set(list.map((a) => a.id)));
  };

  const bulkApproveMutation = useMutation({
    mutationFn: async ({ applicationIds, comment }: { applicationIds: string[]; comment?: string }) =>
      (await apiClient.post('/approvals/bulk-approve', { applicationIds, comment })).data,
    onSuccess: (data: { succeeded: number; failed: { applicationId: string; reason: string }[] }) => {
      if (data.failed.length === 0) showToast(`✅ ${data.succeeded}件を承認しました`);
      else showToast(`✅ ${data.succeeded}件承認 / ⚠ ${data.failed.length}件失敗: ${data.failed.map((f) => f.reason).join(', ')}`, 'error');
      exitSelectionMode();
      invalidate();
    },
    onError: (err: any) => showToast(`一括承認に失敗しました: ${err.message}`, 'error'),
  });

  const bulkProxyApproveMutation = useMutation({
    mutationFn: async ({ applicationIds, comment }: { applicationIds: string[]; comment?: string }) =>
      (await apiClient.post('/approvals/bulk-proxy-approve', { applicationIds, comment })).data,
    onSuccess: (data: { succeeded: number; failed: { applicationId: string; reason: string }[] }) => {
      if (data.failed.length === 0) showToast(`↔ ${data.succeeded}件を代理承認しました`);
      else showToast(`↔ ${data.succeeded}件代理承認 / ⚠ ${data.failed.length}件失敗`, 'error');
      exitSelectionMode();
      queryClient.invalidateQueries({ queryKey: ['proxyApprovals'] });
      queryClient.invalidateQueries({ queryKey: ['pendingApprovals'] });
    },
    onError: (err: any) => showToast(`一括代理承認に失敗しました: ${err.message}`, 'error'),
  });

  return (
    <Layout title={t('title_approvals')}>
      {toast && <Toast message={toast.message} type={toast.type} onDismiss={dismiss} />}

      <div className="max-w-[1800px] mx-auto space-y-6">

        {/* Header */}
        <div className="animate-fade-up flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div>
            <p className="section-title mb-0">{t('approvals_inbox')}</p>
            <h2 className="text-2xl font-bold text-warmgray-800 mt-1">{t('title_approvals')}</h2>
            <p className="text-sm text-warmgray-400 mt-1">{t('approvals_subtitle')}</p>
          </div>
          {/* Right: Mine | Select | Approval | Proxy */}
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
            {/* Bulk-select toggle — always occupies space, invisible when no items */}
            <div className={(proxyView ? proxyApplications : applications).length > 0 ? 'block' : 'hidden'}>
              {selectionMode ? (
                <button
                  onClick={exitSelectionMode}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all duration-150 bg-ringo-500 text-white border-ringo-500 shadow-sm"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                  {lang === 'en' ? 'Cancel' : 'キャンセル'}
                </button>
              ) : (
                <button
                  onClick={() => { setSelectionMode(true); setSelectedIds(new Set()); }}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all duration-150 bg-white/60 text-warmgray-500 border-white/80 hover:bg-white/90 hover:text-warmgray-800"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  {lang === 'en' ? 'Select' : '選択'}
                </button>
              )}
            </div>
            {/* Approval / Confirm / Proxy tabs */}
            <div className="flex items-center gap-1">
              <button
                onClick={() => { setProxyView(false); setConfirmFilter(false); setSelectedProxyApp(null); exitSelectionMode(); }}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all duration-150 ${
                  !proxyView && !confirmFilter
                    ? 'bg-ringo-500 text-white border-ringo-500 shadow-sm'
                    : 'bg-white/60 text-warmgray-500 border-white/80 hover:bg-white/90'
                }`}
              >
                {lang === 'en' ? 'Approval' : '承認'}
                {totalCount > 0 && !confirmFilter && <span className={`ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] ${!proxyView && !confirmFilter ? 'bg-white/30' : 'bg-ringo-100 text-ringo-600'}`}>{totalCount}</span>}
              </button>
              {!systemView && (
                <button
                  onClick={() => { setProxyView(false); setConfirmFilter(true); setSelectedApp(null); exitSelectionMode(); }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all duration-150 ${
                    confirmFilter && !proxyView
                      ? 'bg-amber-500 text-white border-amber-500 shadow-sm'
                      : 'bg-white/60 text-warmgray-500 border-white/80 hover:bg-white/90'
                  }`}
                >
                  {lang === 'en' ? 'Confirm' : '回付'}
                  {applications.length > 0 && confirmFilter && <span className="ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] bg-white/30">{applications.length}</span>}
                </button>
              )}
              {!systemView && (
                <button
                  onClick={() => { setProxyView(true); setConfirmFilter(false); setSelectedApp(null); exitSelectionMode(); }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all duration-150 ${
                    proxyView
                      ? 'bg-violet-600 text-white border-violet-600 shadow-sm'
                      : 'bg-white/60 text-warmgray-500 border-white/80 hover:bg-white/90'
                  }`}
                >
                  {lang === 'en' ? 'Proxy' : '代理承認'}
                  {proxyTotalCount > 0 && <span className={`ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] ${proxyView ? 'bg-white/30' : 'bg-violet-100 text-violet-600'}`}>{proxyTotalCount}</span>}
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

        {/* Regular approvals — hidden when proxy tab active */}
        {/* Loading */}
        {!proxyView && showLoader && (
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
        {!proxyView && isError && (
          <div className="card text-ringo-600 text-sm text-center py-8">
            {t('approvals_error_msg')}
          </div>
        )}

        {/* Empty */}
        {!proxyView && !isLoading && applications.length === 0 && (
          <div className="card flex flex-col items-center justify-center py-20 text-warmgray-400">
            <span className="text-4xl mb-3">✅</span>
            <p className="text-sm font-medium">{t('approvals_no_items')}</p>
            <p className="text-xs mt-1 text-warmgray-300">{t('approvals_all_done')}</p>
          </div>
        )}

        {/* Table */}
        {!proxyView && applications.length > 0 && (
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
                    className={`cursor-pointer hover:bg-white/50 transition-colors duration-100 group animate-fade-up
                      ${hasDiff && !selectedIds.has(app.id) ? ' bg-amber-50/80' : ''}
                      ${selectedIds.has(app.id) ? ' !bg-ringo-50/80' : ''}`}
                    style={{ animationDelay: `${Math.min(i, 14) * 30}ms` }}
                    onClick={() => selectionMode ? toggleSelect(app.id) : setSelectedApp(app)}
                  >
                    <td data-label={t('approvals_col_app')} className={hasDiff && !selectedIds.has(app.id) ? 'border-l-[3px] border-amber-500' : selectedIds.has(app.id) ? 'border-l-[3px] border-ringo-400' : ''}>
                      <div className="flex items-center gap-3 md:justify-start justify-end min-w-0">
                        {selectionMode ? (
                          <div className="w-8 h-8 flex items-center justify-center shrink-0">
                            <input
                              type="checkbox"
                              checked={selectedIds.has(app.id)}
                              readOnly
                              className="w-5 h-5 accent-ringo-500 pointer-events-none rounded"
                            />
                          </div>
                        ) : (
                          <UserAvatar name={app.applicant_name ?? '?'} avatarUrl={app.applicant_avatar} size={8} />
                        )}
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
                        <div className="flex items-center gap-1.5 md:justify-start justify-end">
                          {(() => {
                            const cur = Number(app.current_step); const total = Number(app.total_steps);
                            const MAX_DOTS = 7;
                            if (total <= MAX_DOTS) {
                              return Array.from({ length: total }).map((_, idx) => {
                                const n = idx + 1;
                                return <span key={n} className={`w-2 h-2 rounded-full ${n < cur ? 'bg-emerald-400' : n === cur ? 'bg-ringo-500 ring-2 ring-ringo-200' : 'bg-surface-200'}`} />;
                              });
                            }
                            const dots: React.ReactNode[] = [];
                            for (let i = 1; i <= 3; i++) {
                              dots.push(<span key={i} className={`w-2 h-2 rounded-full ${i < cur ? 'bg-emerald-400' : i === cur ? 'bg-ringo-500 ring-2 ring-ringo-200' : 'bg-surface-200'}`} />);
                            }
                            dots.push(<span key="ell" className="text-[9px] text-warmgray-300 leading-none">···</span>);
                            dots.push(<span key={total} className={`w-2 h-2 rounded-full ${total < cur ? 'bg-emerald-400' : total === cur ? 'bg-ringo-500 ring-2 ring-ringo-200' : 'bg-surface-200'}`} />);
                            return dots;
                          })()}
                          <span className="text-[10px] text-warmgray-400 ml-1">{app.current_step}/{app.total_steps}</span>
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

        {/* Proxy approval list */}
        {proxyView && (
        <div className="space-y-4 animate-fade-up">
          {showProxyLoader && <div className="card py-10 flex justify-center"><RingoLoader.Inline /></div>}

          {!isProxyLoading && proxyApplications.length === 0 && (
            <div className="card flex flex-col items-center justify-center py-16 text-warmgray-400">
              <span className="text-3xl mb-3">↔</span>
              <p className="text-sm font-medium">{lang === 'en' ? 'No proxy approvals pending' : '代理承認待ちはありません'}</p>
            </div>
          )}

          {proxyApplications.length > 0 && (
            <div className="card !p-0 md:overflow-hidden">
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
                  {proxyApplications.map((app, i) => (
                    <tr
                      key={app.id}
                      className={`cursor-pointer hover:bg-white/50 transition-colors duration-100 group animate-fade-up ${selectedIds.has(app.id) ? '!bg-ringo-50/80' : ''}`}
                      style={{ animationDelay: `${Math.min(i, 14) * 30}ms` }}
                      onClick={() => selectionMode ? toggleSelect(app.id) : setSelectedProxyApp(app)}
                    >
                      <td data-label={t('approvals_col_app')} className={selectedIds.has(app.id) ? 'border-l-[3px] border-ringo-400' : ''}>
                        <div className="flex items-center gap-3 md:justify-start justify-end min-w-0">
                          {selectionMode ? (
                            <div className="w-8 h-8 flex items-center justify-center shrink-0">
                              <input type="checkbox" checked={selectedIds.has(app.id)} readOnly className="w-5 h-5 accent-ringo-500 pointer-events-none rounded" />
                            </div>
                          ) : (
                            <UserAvatar name={app.applicant_name ?? '?'} avatarUrl={app.applicant_avatar} size={8} />
                          )}
                          <div className="min-w-0 md:text-left text-right">
                            <div className="flex items-center gap-2 md:justify-start justify-end">
                              <p className="text-sm font-semibold text-warmgray-800 truncate">{app.template_name}</p>
                              {app.current_stage === 'SETTLEMENT' && (
                                <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-teal-100 text-teal-700">{t('approvals_settlement_badge')}</span>
                              )}
                            </div>
                            {app.row_preview?.text && (
                              <p className="text-[11px] text-warmgray-600 mt-0.5 truncate font-medium md:max-w-[200px]">
                                {lang === 'en' ? app.row_preview.text.label_en : app.row_preview.text.label}: {app.row_preview.text.value}
                              </p>
                            )}
                            <p className="text-[11px] text-warmgray-400 mt-0.5 truncate">
                              {app.applicant_name}
                              {app.department_name && app.department_name !== '—' && (
                                <span className="ml-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-surface-100/80 text-warmgray-500 border border-surface-200/60">{app.department_name}</span>
                              )}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td data-label={t('approvals_col_step')}>
                        <div className="md:text-left text-right">
                          <div className="flex items-center gap-1.5 md:justify-start justify-end">
                            {(() => {
                              const cur = Number(app.current_step); const total = Number(app.total_steps);
                              const MAX_DOTS = 7;
                              if (total <= MAX_DOTS) {
                                return Array.from({ length: total }).map((_, idx) => {
                                  const n = idx + 1;
                                  return <span key={n} className={`w-2 h-2 rounded-full ${n < cur ? 'bg-emerald-400' : n === cur ? 'bg-amber-400 ring-2 ring-amber-200' : 'bg-violet-200'}`} />;
                                });
                              }
                              const dots: React.ReactNode[] = [];
                              for (let i = 1; i <= 3; i++) {
                                dots.push(<span key={i} className={`w-2 h-2 rounded-full ${i < cur ? 'bg-emerald-400' : i === cur ? 'bg-amber-400 ring-2 ring-amber-200' : 'bg-violet-200'}`} />);
                              }
                              dots.push(<span key="ell" className="text-[9px] text-warmgray-300 leading-none">···</span>);
                              dots.push(<span key={total} className={`w-2 h-2 rounded-full ${total < cur ? 'bg-emerald-400' : total === cur ? 'bg-amber-400 ring-2 ring-amber-200' : 'bg-violet-200'}`} />);
                              return dots;
                            })()}
                            <span className="text-[10px] text-warmgray-400 ml-1">{app.current_step}/{app.total_steps}</span>
                          </div>
                          {app.current_approver_name && (
                            <p className="text-[10px] text-warmgray-400 mt-1 truncate md:max-w-[120px]">{app.current_approver_name}</p>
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
                  ))}
                </tbody>
              </table>
              {(isFetchingNextProxyPage || (!hasNextProxyPage && proxyApplications.length >= PAGE)) && (
                <div className="px-5 py-3 flex items-center justify-center gap-2 text-warmgray-400 text-xs border-t border-white/20">
                  {isFetchingNextProxyPage ? <RingoLoader.Inline /> : <span className="text-warmgray-300">{lang === 'en' ? 'All loaded' : '全件表示済み'}</span>}
                </div>
              )}
            </div>
          )}
        </div>
        )}
      </div>

      {/* Detail modal — regular */}
      {selectedApp && (
        <DetailModal
          app={selectedApp}
          onClose={() => setSelectedApp(null)}
          onAction={handleAction}
          isMutating={isMutating}
        />
      )}

      {/* Detail modal — proxy */}
      {selectedProxyApp && (
        <DetailModal
          app={selectedProxyApp}
          onClose={() => setSelectedProxyApp(null)}
          onAction={(id, _action, comment) =>
            proxyApproveMutation.mutate({ id, comment })
          }
          isMutating={proxyApproveMutation.isPending}
          proxyMode
        />
      )}

      {/* Bulk approve / bulk proxy-approve confirm dialog */}
      <ConfirmDialog
        isOpen={showBulkConfirm}
        title={proxyView ? (lang === 'en' ? 'Bulk Proxy Approve' : '一括代理承認') : (lang === 'en' ? 'Bulk Approve' : '一括承認')}
        message={
          proxyView
            ? (lang === 'en'
                ? `Proxy-approve ${selectedIds.size} application${selectedIds.size > 1 ? 's' : ''} on behalf of the current approver? This cannot be undone.`
                : `${selectedIds.size}件の申請を代理承認します。この操作は取り消せません。`)
            : (lang === 'en'
                ? `Approve ${selectedIds.size} application${selectedIds.size > 1 ? 's' : ''}? This cannot be undone.`
                : `${selectedIds.size}件の申請をまとめて承認します。この操作は取り消せません。`)
        }
        confirmLabel={proxyView
          ? (lang === 'en' ? `↔ Proxy ${selectedIds.size}` : `↔ ${selectedIds.size}件を代理承認`)
          : (lang === 'en' ? `✓ Approve ${selectedIds.size}` : `✓ ${selectedIds.size}件を承認`)}
        confirmClass="btn-primary"
        onConfirm={() => {
          setShowBulkConfirm(false);
          const ids = Array.from(selectedIds);
          const comment = bulkComment.trim() || undefined;
          if (proxyView) bulkProxyApproveMutation.mutate({ applicationIds: ids, comment });
          else bulkApproveMutation.mutate({ applicationIds: ids, comment });
        }}
        onCancel={() => setShowBulkConfirm(false)}
      />

      {/* Bulk-select floating action bar — portal so it overlays everything */}
      {selectionMode && createPortal(
        <div className="fixed bottom-0 left-0 right-0 z-[60] p-3 sm:p-4 pointer-events-none" style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom, 0px) + 52px)' }}>
          <div className="max-w-2xl mx-auto pointer-events-auto">
            <div className="glass rounded-2xl shadow-2xl border border-white/40 overflow-hidden animate-scale-in">
              {/* Top: count + select-all + close */}
              <div className="flex items-center gap-3 px-4 pt-3 pb-2">
                <span className="text-sm font-bold text-warmgray-800 flex-1">
                  {selectedIds.size > 0
                    ? (lang === 'en' ? `${selectedIds.size} selected` : `${selectedIds.size}件選択中`)
                    : (lang === 'en' ? 'Tap rows to select' : '行をタップして選択')}
                </span>
                {(proxyView ? proxyApplications : applications).length > 0 &&
                  selectedIds.size < (proxyView ? proxyApplications : applications).length && (
                  <button
                    onClick={selectAll}
                    className="text-xs font-semibold text-ringo-500 hover:text-ringo-700 transition-colors"
                  >
                    {lang === 'en' ? 'Select all' : 'すべて選択'}
                  </button>
                )}
                {selectedIds.size > 0 && (
                  <button
                    onClick={() => setSelectedIds(new Set())}
                    className="text-xs text-warmgray-400 hover:text-warmgray-600 transition-colors"
                  >
                    {lang === 'en' ? 'Clear' : 'クリア'}
                  </button>
                )}
              </div>
              {/* Comment input */}
              <div className="px-4 pb-2">
                <input
                  type="text"
                  value={bulkComment}
                  onChange={(e) => setBulkComment(e.target.value)}
                  placeholder={lang === 'en' ? 'Comment (optional, applied to all)' : 'コメント（任意・全件に適用）'}
                  className="input text-xs w-full"
                />
              </div>
              {/* Action buttons */}
              <div className="flex items-center gap-2 px-4 pb-4">
                <button
                  onClick={exitSelectionMode}
                  className="btn-outline text-xs sm:text-sm"
                >
                  {lang === 'en' ? 'Cancel' : 'キャンセル'}
                </button>
                <button
                  onClick={() => setShowBulkConfirm(true)}
                  disabled={selectedIds.size === 0 || bulkApproveMutation.isPending || bulkProxyApproveMutation.isPending}
                  className="btn-primary text-xs sm:text-sm flex-1 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {(bulkApproveMutation.isPending || bulkProxyApproveMutation.isPending) ? (
                    <span className="flex items-center justify-center gap-2">
                      <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                      </svg>
                      {lang === 'en' ? 'Processing…' : '処理中…'}
                    </span>
                  ) : proxyView ? (
                    `↔ ${selectedIds.size > 0
                      ? (lang === 'en' ? `Proxy ${selectedIds.size}` : `${selectedIds.size}件を代理承認`)
                      : (lang === 'en' ? 'Proxy approve selected' : '選択して代理承認')}`
                  ) : (
                    `✓ ${selectedIds.size > 0
                      ? (lang === 'en' ? `Approve ${selectedIds.size}` : `${selectedIds.size}件を承認`)
                      : (lang === 'en' ? 'Approve selected' : '選択して承認')}`
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </Layout>
  );
}
