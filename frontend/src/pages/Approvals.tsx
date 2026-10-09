import { useState, useCallback, useEffect, useRef } from 'react';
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
import ViewModeToggle, { useDetailViewMode } from '../components/forms/ViewModeToggle';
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
import StepBar from '../components/common/StepBar';
import { ActedAsPill, isOverride } from '../components/common/ActedAs';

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
  const [pendingConfirm, setPendingConfirm] = useState(false);
  const [blankWarn, setBlankWarn] = useState(false);
  const [showRoute, setShowRoute] = useState(false);
  const commentRef = useRef<HTMLTextAreaElement | null>(null);

  // Grow the textarea to fit its content, capped so it can never push the buttons off screen.
  const autoGrow = (el: HTMLTextAreaElement) => {
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 132) + 'px';
  };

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

  // 件名 for the hero box. Same precedence as the detail page: the field an admin tagged
  // row_role:"subject", else the first text field marked show_in_row, else a literal
  // subject/title key. Duplicating the rule beats guessing a different one on each screen.
  const subject = (() => {
    const fd = (viewApp.form_data ?? {}) as Record<string, unknown>;
    const flat = flattenFieldGroups(viewApp.schema_definition?.fields ?? []) as any[];
    const f = flat.find((x) => x.row_role === 'subject')
      ?? flat.find((x) => x.show_in_row && ['text', 'textarea'].includes(x.type));
    const raw = f?.name ? fd[f.name] : (fd.subject ?? fd.title);
    return raw != null && String(raw).trim() !== '' ? String(raw) : null;
  })();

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
  /* 表示形式 — shares the per-form preference with the detail page, so the choice follows the
     reader between the two screens instead of being set twice. */
  /* Keyed on template_name: this endpoint does not return template_code, and the name is stable
     enough for a display preference — the worst case of a form being renamed is that the reader
     picks their view once more. */
  const { mode: viewMode, setMode: setViewMode, available: tableViewAvailable } =
    useDetailViewMode(viewApp?.schema_definition, app.template_name);

/* actionConfig removed — it existed only to drive the intermediate "pick an action, then
   write a comment" panel. The comment box is now always on screen, so each button carries its
   own label and colour inline and there is no second step to configure. */

  const isFinalStep = Number(app.current_step) === Number(app.total_steps);

  /**
   * One entry point for all three buttons.
   *
   * 差し戻し / 却下 both send the application backwards and notify the applicant, so they must
   * clear two gates: a comment (checked here rather than by disabling the button, so pressing
   * it TELLS you why instead of doing nothing) and an explicit confirmation.
   *
   * 承認 submits straight away. It is the expected outcome, and a prompt on the everyday path
   * only teaches people to dismiss prompts — which would weaken the two that matter.
   */
  const run = (action: 'approve' | 'return' | 'reject') => {
    setActiveAction(action);
    if (action === 'approve') {
      setBlankWarn(false);
      onAction(app.id, action, comment);
      return;
    }
    if (!comment.trim()) { setBlankWarn(true); return; }
    setBlankWarn(false);
    setPendingConfirm(true);
  };

  const confirmAndSubmit = () => {
    setPendingConfirm(false);
    // Re-check: the comment could have been cleared while the dialog was open.
    if (!activeAction || activeAction === 'approve' || !comment.trim()) return;
    onAction(app.id, activeAction, comment);
  };

  // Portal — see AppDetailPanel comment above for rationale.
  return createPortal(
    <div className="fixed inset-0 z-modal flex items-center justify-center p-2 md:p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-warmgray-900/60 backdrop-blur-sm" onClick={onClose} />

      {/* Last stop before the applicant is notified. Self-portals to body, so the .glass
          panel below cannot become its containing block. */}
      <ConfirmDialog
        isOpen={pendingConfirm}
        title={activeAction === 'reject' ? t('btn_reject') : t('btn_return')}
        message={activeAction === 'reject'
          ? (lang === 'en'
              ? 'Reject this application? The applicant will be notified and it cannot continue.'
              : '却下してよろしいですか。申請者に通知され、この申請は進行できなくなります。')
          : (lang === 'en'
              ? 'Return this application to the applicant for correction?'
              : '差し戻してよろしいですか。申請者に通知され、修正のため差し戻されます。')}
        confirmLabel={activeAction === 'reject' ? t('btn_reject') : t('btn_return')}
        confirmClass={activeAction === 'reject' ? 'btn-danger' : 'btn-mustard'}
        cancelLabel={lang === 'en' ? 'Cancel' : 'キャンセル'}
        onConfirm={confirmAndSubmit}
        onCancel={() => setPendingConfirm(false)}
      />

      {/* Panel */}
      <div className="relative glass rounded-none md:rounded-3xl shadow-2xl w-full max-w-5xl max-h-[100dvh] md:max-h-[90vh] flex flex-col animate-scale-in overflow-hidden">

        {/* Header — fixed, two lines, and nothing that belongs in the body. The approver came
            to read the APPLICATION, so the chrome above it only carries identity (who / which
            form) and the decision context (amount, which step). Content, 件名 and the route all
            live in the scrollable body, styled the way the detail page styles them. */}
        <div className="px-5 sm:px-7 pt-4 pb-3 border-b border-white/30 shrink-0">
          <div className="flex items-start gap-4 sm:gap-6">

            {/* ── Left: identity + decision context. Deliberately narrow so the route gets the
                   width — this column only holds things that fit on short lines. ── */}
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex items-start gap-2.5 min-w-0">
                <UserAvatar name={app.applicant_name ?? '?'} avatarUrl={app.applicant_avatar} size={9} />
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base font-bold text-warmgray-800 leading-tight">{app.template_name}</h3>
                    <PatternBadge patternId={app.pattern_id} size="sm" />
                  </div>
                  <p className="text-[11px] text-warmgray-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                    {app.applicant_name && <span>{app.applicant_name}</span>}
                    {app.department_name && app.department_name !== '\u2014' && (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-surface-100/80 text-warmgray-500 border border-surface-200/60">
                        {app.department_name}
                      </span>
                    )}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {headlineText != null && (
                  <span className="inline-flex items-baseline gap-1.5 px-2.5 py-1 rounded-lg bg-warmgray-800 text-white">
                    <span className="text-[9px] font-semibold uppercase tracking-widest opacity-70">{headlineLabel}</span>
                    <span className="text-sm font-bold tabular-nums">{headlineText}</span>
                  </span>
                )}
                {app.current_step_label && (
                  <span className="text-[11px] px-2 py-0.5 rounded-md bg-ringo-50/80 border border-ringo-200/60 text-ringo-600 font-bold">
                    {app.current_step_label} ・ {Number(app.current_step)}/{Number(app.total_steps)}
                  </span>
                )}
                {/* 再提出 — an approver seeing this tile a second time had no way to tell it
                    apart from the first time, so the correction they asked for went unread
                    and they re-approved the same mistake. Same icon and wording as the
                    timeline divider on the detail page, so the two read as one thing, and
                    it says 「詳細で確認」 because the earlier comment lives there. */}
                {maxRound > 0 && (
                  <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md bg-amber-100 border border-amber-300 text-amber-800 font-bold">
                    <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99" />
                    </svg>
                    {`${t('round_resubmit')}${maxRound}`}
                    <span className="font-semibold opacity-75">
                      ・{lang === 'en' ? 'see detail' : '詳細で確認'}
                    </span>
                  </span>
                )}
              </div>

              {/* Labelled, because a bare number and a bare date next to each other are a
                  guessing game — 「BT-2026-000021 • 7/27」 tells you neither what the code is
                  nor which date it is. */}
              <div className="flex items-center gap-x-3 gap-y-0.5 flex-wrap text-[10px] text-warmgray-400">
                {app.application_number && (
                  <span>
                    {lang === 'en' ? 'App No.' : '申請番号'}
                    <span className="ml-1 font-mono font-semibold text-warmgray-600">{app.application_number}</span>
                  </span>
                )}
                <span>
                  {lang === 'en' ? 'Submitted' : '申請日'}
                  <span className="ml-1 font-semibold text-warmgray-600">
                    {new Date(app.created_at).toLocaleDateString(dateLocale)}
                  </span>
                </span>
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

        </div>

        {/* Body — scrollable. Same building blocks as the detail page: a 件名 hero, then white
            content cards, then the route as its own card. The route lived in the header as a
            collapsible before, which cost permanent height and still showed less. */}
        {/* Two INDEPENDENT scroll areas from lg up: the wheel acts on whatever column the
            pointer is over, so reading a long application never scrolls the route away and
            vice versa. Below lg the columns are stacked, where separate scrollers would be a
            trap (two nested scroll regions on a phone), so the outer one takes over.
            min-h-0 on every level is what actually lets a flex child scroll instead of
            growing — without it the columns expand and the modal itself overflows. */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row lg:items-stretch gap-4
                        px-4 sm:px-6 py-4
                        overflow-y-auto lg:overflow-hidden bg-surface-50/30 dropdown-scroll">
          {/* Application column — capped so lines stay a readable length, the same way the
              detail page reads. A full 5xl-wide field grid turns every label into a hunt. */}
          <div className="min-w-0 flex-1 lg:max-w-[760px] space-y-4 lg:min-h-0 lg:overflow-y-auto dropdown-scroll lg:pr-2">

            {/* 件名 — the hero, exactly as the detail page presents it */}
            {subject && (
              <div className="rounded-xl border border-amber-200/60 bg-amber-50/60 px-4 py-2.5">
                <p className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400 mb-0.5">
                  {lang === 'en' ? 'Subject' : '件名'}
                </p>
                <p className="text-base font-bold text-warmgray-800 break-words leading-snug">{subject}</p>
              </div>
            )}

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
                <DetailFieldGrid schemaFields={viewApp.settlement_schema?.fields} data={viewApp.settlement_data} settlement view={viewMode} />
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
                  {tableViewAvailable && (viewApp as AppDetailData).component_type !== 'transportation' && (
                    <div className="ml-auto">
                      <ViewModeToggle mode={viewMode} onChange={setViewMode} dense />
                    </div>
                  )}
                </div>
                {(viewApp as AppDetailData).component_type === 'transportation' ? (
                  <TransportationDetail
                    formData={viewApp.form_data as Record<string, unknown>}
                    dailyAllowanceRate={(viewApp as AppDetailData).applicant_daily_rate}
                    schema={(viewApp as AppDetailData).schema_definition ?? undefined}
                  />
                ) : (
                  <DetailFieldGrid schemaFields={viewApp.schema_definition?.fields} data={viewApp.form_data} view={viewMode} />
                )}
              </div>
            )}
          </div>

          {/* Route rail — VERTICAL, on the right. A route reads as a sequence of people, which
              is a list, not a row: vertical costs no horizontal scrolling, fits any number of
              steps, and leaves room for each person's name in full. The horizontal banded view
              is still one tap away for the whole picture. */}
          {stageSteps.length > 0 && (
            <div className="w-full lg:w-[248px] shrink-0 lg:min-h-0 lg:overflow-y-auto dropdown-scroll">
              <div className="card !p-3">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <p className="section-title mb-0">{lang === 'en' ? 'Route' : '承認ルート'}</p>
                  <button
                    onClick={() => setShowRoute(true)}
                    className="shrink-0 inline-flex items-center gap-1 text-[11px] font-semibold text-ringo-500 hover:text-ringo-600 transition-colors"
                  >
                    {lang === 'en' ? 'View all' : 'すべて表示'}
                    <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5L21 12m0 0l-7.5 7.5M21 12H3" />
                    </svg>
                  </button>
                </div>
                <RouteRail steps={stageSteps} currentStep={currentStepOrder} lang={lang} />
              </div>
            </div>
          )}
        </div>

        {/* Whole-route view — the banded horizontal timeline, given the full width it needs. */}
        {showRoute && (
          <div className="fixed inset-0 z-dialog flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-warmgray-900/50 backdrop-blur-sm" onClick={() => setShowRoute(false)} />
            <div className="relative glass rounded-3xl shadow-2xl w-full max-w-4xl p-6 space-y-4 animate-scale-in">
              <div className="flex items-center justify-between gap-3">
                <p className="section-title mb-0">{lang === 'en' ? 'Approval Route' : '承認ルート'}</p>
                <button
                  onClick={() => setShowRoute(false)}
                  className="w-8 h-8 rounded-xl bg-surface-100/80 hover:bg-surface-200/80 flex items-center justify-center text-warmgray-400 hover:text-warmgray-800 transition-all"
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
              <div className="min-w-0">
                <RouteTimeline
                  steps={stageSteps}
                  currentStep={currentStepOrder}
                  accent={app.current_stage === 'SETTLEMENT' ? 'teal' : 'ringo'}
                  autoCenter
                  lang={lang}
                />
              </div>
            </div>
          </div>
        )}

        {/* Footer — action area */}
        <div className="px-4 sm:px-7 py-4 sm:py-5 border-t border-white/30 bg-surface-50/40 shrink-0 space-y-3">
          {/* Comment is ALWAYS visible, not revealed after choosing an action. An approver
              usually knows what they want to write before they know which button they will
              press, and hiding the field behind a choice made every 差し戻し two clicks before
              you could even start typing. */}
          <div>
            <label className="label-normal text-xs">
              {t('approvals_comment')}
              {/* Only claim the comment is mandatory when the buttons that require it are
                  actually on screen — a 確認 step has neither. */}
              {!proxyMode && !isConfirmStep && (
                <span className="text-warmgray-400 ml-1 font-normal">
                  {lang === 'en'
                    ? '(required for Return / Reject)'
                    : '（差し戻し・却下の場合は必須）'}
                </span>
              )}
            </label>
            {/* One row to start, growing with the content up to a cap. A fixed 2-3 row box
                spends height on emptiness in the common case (approve, no comment) and still
                runs out for anyone writing a real 差し戻し reason. */}
            <textarea
              ref={commentRef}
              className={'input resize-none text-sm !py-2 overflow-hidden ' + (blankWarn ? 'border-amber-400 focus:ring-amber-400/50' : '')}
              rows={1}
              placeholder={t('approvals_comment_ph')}
              value={comment}
              onChange={(e) => {
                setComment(e.target.value);
                if (e.target.value.trim()) setBlankWarn(false);
                autoGrow(e.currentTarget);
              }}
            />
            {blankWarn && (
              <p className="text-xs text-amber-600 mt-1 flex items-center gap-1">
                <span>⚠</span>{t('action_require_comment')}
              </p>
            )}
            {isFinalStep && !isConfirmStep && (
              <p className="text-xs text-emerald-600 font-medium mt-1">{t('approvals_final_hint')}</p>
            )}
          </div>

          <div className="flex items-center justify-between gap-2">
            {/* 詳細 — opens the full application detail page (same as History) */}
            <button
              onClick={() => { onClose(); navigate('/applications/' + app.id); }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-ringo-50/80 hover:bg-ringo-100/80 text-ringo-500 hover:text-ringo-700 text-xs font-bold transition-all border border-ringo-200/60 shrink-0"
            >
              {lang === 'en' ? 'Details' : '詳細'}
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5L21 12m0 0l-7.5 7.5M21 12H3" />
              </svg>
            </button>

            {/* Order is 承認 → 差し戻し → 却下: the everyday action first, the irreversible one
                last, so the destructive button is never where a thumb lands by habit.
                Acknowledgment steps (精算管理 / 確認必須, action_type='CONFIRM') get 確認 only —
                buildChain stamps both phases as CONFIRM, so this guard covers them.

                Colour by outcome: green 承認, amber 確認, amber 差し戻し, red 却下. 確認 is amber
                rather than green because green has to keep meaning "approved" — an acknowledgement
                decides nothing. It used to be btn-primary here while the detail page used amber,
                so the same action wore two colours depending on where you acted on it; both now
                use .btn-confirm. */}
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                className={(isConfirmStep ? 'btn-confirm' : 'btn-success') + ' text-xs sm:text-sm'}
                onClick={() => run('approve')}
                disabled={isMutating}
              >
                {isMutating && activeAction === 'approve'
                  ? t('approvals_processing')
                  : proxyMode
                    ? '↔ ' + (lang === 'en' ? 'Proxy Approve' : '代理承認')
                    : isConfirmStep
                      ? '✓ ' + (lang === 'en' ? 'Confirm' : '確認する')
                      : isFinalStep
                        ? '✓ ' + t('approvals_final_btn')
                        : '✓ ' + t('approvals_approve_btn')}
              </button>
              {!proxyMode && !isConfirmStep && (
                <>
                  <button className="btn-mustard text-xs sm:text-sm" onClick={() => run('return')} disabled={isMutating}>
                    ↩ {t('btn_return')}
                  </button>
                  <button className="btn-danger text-xs sm:text-sm" onClick={() => run('reject')} disabled={isMutating}>
                    ✕ {t('btn_reject')}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}


/**
 * Vertical route rail — the compact "who is in this route" list beside the application.
 *
 * Why a second renderer instead of reusing RouteTimeline: that component is horizontal by
 * construction (bands laid out in a row, arrows between nodes, names truncated to fit a fixed
 * node width). A sidebar has the opposite budget — narrow but tall — so a route reads better as
 * a LIST: no horizontal scrolling, any number of steps fits, and each name has room in full.
 * RouteTimeline still owns the whole-route view, where width is available.
 *
 * Phase bands are labelled only where the phase CHANGES, so a single-phase route carries no
 * redundant heading.
 */
function RouteRail({ steps, currentStep, lang }: {
  steps: Array<{
    step_order: number; label?: string; approver_name?: string; status?: string;
    approver_avatar?: string | null; action_type?: string | null;
    slot_type?: string | null; stage?: string; acted_as?: string | null; actor_name?: string | null;
  }>;
  currentStep?: number;
  lang: string;
}) {
  const PHASE_LABEL: Record<string, string> = {
    RINGI:      lang === 'en' ? 'Ringi'      : '稟議',
    SETTLEMENT: lang === 'en' ? 'Settlement' : '精算',
    SETTLE_MGR: lang === 'en' ? 'Acct. mgmt' : '精算管理',
    CONFIRM:    lang === 'en' ? 'Ack'        : '確認',
  };
  const phaseOf = (st: { slot_type?: string | null; stage?: string; action_type?: string | null }): string => {
    const p = st.slot_type ?? st.stage;
    if (p === 'SETTLE_MGR') return 'SETTLE_MGR';
    if (p === 'CONFIRM' || st.action_type === 'CONFIRM') return 'CONFIRM';
    return p === 'SETTLEMENT' ? 'SETTLEMENT' : 'RINGI';
  };

  return (
    <ol className="space-y-0.5">
      {steps.map((st, i) => {
        const isCurrent  = st.step_order === currentStep;
        const isDone     = st.status === 'APPROVED';
        const isRejected = st.status === 'REJECTED' || st.status === 'RETURNED';
        const name  = st.approver_name ?? st.label ?? '—';
        const phase = phaseOf(st);
        const newPhase = i === 0 || phaseOf(steps[i - 1]) !== phase;
        return (
          <li key={st.step_order}>
            {newPhase && (
              <p className="text-[9px] font-bold uppercase tracking-widest text-warmgray-400 mt-2 mb-1 first:mt-0">
                {PHASE_LABEL[phase]}
              </p>
            )}
            {/* Current = a NEUTRAL box. The ringo tint used to sit one row above a red
                却下 ring, so "waiting on this person" and "this person rejected it" read
                as the same warm red at a glance. Static here, not pulsing: the horizontal
                RouteTimeline in the same panel already blinks the current node, and two
                blinking things fight each other. */}
            <div className={'flex items-center gap-2 rounded-lg px-1.5 py-1 ' + (isCurrent ? 'ring-2 ring-warmgray-700' : '')}>
              {/* Connector + node. The line is drawn on the node itself so it never
                  desynchronises from the row height. */}
              <div className="relative flex flex-col items-center shrink-0">
                {i > 0 && <span className="absolute -top-2 w-px h-2 bg-warmgray-200" />}
                <UserAvatar
                  name={name}
                  avatarUrl={st.approver_avatar ?? undefined}
                  size={7}
                  ring={
                    isCurrent ? 'ring-2 ring-warmgray-600'
                      : isRejected ? 'ring-2 ring-red-400'
                        : isDone ? 'ring-2 ring-emerald-400/70'
                          : 'ring-1 ring-white/70'
                  }
                  className={isDone ? 'opacity-75' : ''}
                />
              </div>
              <div className="min-w-0 flex-1">
                <p className={'text-[11px] leading-tight truncate ' + (isCurrent ? 'font-bold text-warmgray-900' : 'font-semibold text-warmgray-700')} title={name}>
                  {name}
                </p>
                <p className="text-[9px] text-warmgray-400 truncate">
                  {st.label}
                  {st.action_type === 'CONFIRM' && ' ・' + (lang === 'en' ? 'ack only' : '確認のみ')}
                </p>
                {/* Who actually acted, when it was not the assigned approver. */}
                {isOverride(st.acted_as) && (
                  <span className="inline-block mt-0.5"><ActedAsPill actedAs={st.acted_as} lang={lang} /></span>
                )}
              </div>
              <span className="shrink-0 text-[10px] w-3 text-center">
                {isDone ? <span className="text-emerald-500">✓</span>
                  : isRejected ? <span className="text-red-500">!</span>
                    : isCurrent ? <span className="text-warmgray-600">◌</span>
                      : <span className="text-warmgray-300">○</span>}
              </span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// ── Main ──────────────────────────────────────────────────────────────────────
export default function Approvals() {
  const queryClient = useQueryClient();
  const { toast, show: showToast, dismiss } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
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
    if (systemView)    next.set('system', '1');
    if (proxyView)     next.set('proxy', '1');
    if (confirmFilter) next.set('action', 'confirm');
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [systemView, proxyView, confirmFilter]);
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
                          {/* Same widget as the 稟議 table above. This copy had drifted
                              to amber-and-violet, so the identical "current step" idea
                              looked like a different kind of state between two tables on
                              one screen. */}
                          <div className="flex items-center md:justify-start justify-end">
                            <StepBar current={Number(app.current_step)} total={Number(app.total_steps)} size="md" />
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
