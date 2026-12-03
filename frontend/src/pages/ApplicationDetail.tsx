import React, { useState, useEffect, useRef, useMemo } from 'react';
import { flushSync } from 'react-dom';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { useBackDestination } from '../hooks/useBackDestination';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import apiClient from '../services/apiClient';
import Layout from '../components/common/Layout';
import RingoLoader from '../components/common/RingoLoader';
import ConfirmDialog from '../components/common/ConfirmDialog';
import CalendarPicker from '../components/forms/CalendarPicker';
import { useDelayedLoading } from '../hooks/useDelayedLoading';
import DynamicForm from '../components/forms/DynamicForm';
import { customFormFor } from '../components/forms/custom/registry';
import Toast, { useToast } from '../components/common/Toast';
import CancelApplicationDialog, { canCancel } from '../components/applications/CancelApplicationDialog';
import SettlementEndDialog, { type SettlementEndMode } from '../components/applications/SettlementEndDialogs';
import ActionMenu, { type ActionMenuItem } from '../components/common/ActionMenu';
import Icon from '../components/common/Icon';
import { useLang } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { downloadAllAsZip } from '../components/common/FileDownload';
import PatternBadge from '../components/common/PatternBadge';
import CustomSelect from '../components/forms/CustomSelect';
import RouteTimeline from '../components/common/RouteTimeline';
import { ActedForBox } from '../components/common/ActedAs';
import DetailFieldGrid from '../components/forms/DetailFieldGrid';
import { showOnDetail } from '../components/forms/fieldVisibility';
import { flattenFieldGroups } from '../components/forms/fieldLayout';
import ViewModeToggle, { useDetailViewMode } from '../components/forms/ViewModeToggle';
import type { DetailViewMode } from '../components/forms/detailView';
import CollapsibleComment from '../components/common/CollapsibleComment';
import DuplicateList, { type DuplicateHit } from '../components/common/DuplicateList';
import { useSubmitPreview } from '../components/applications/SubmitPreview';
import KotAttendance from '../components/common/KotAttendance';
import PhaseTabs from '../components/applications/PhaseTabs';
import { visibleRoundHeaders, roundOf, ordinalOf, rewindTargetOrder } from '../utils/timelineRounds';
import { settlementDiff, diffCounts } from '../utils/settlementDiff';
import UserAvatar from '../components/common/UserAvatar';
import { badgeClass, statusLabelKey } from '../utils/statusStyles';
import { ReceiptNumberContext } from '../components/forms/receiptNumberContext';
import ApplicationPrint from '../components/print/ApplicationPrint';
import { numericInputMode } from '../utils/numericInputMode';
import { withAutoSubject } from '../utils/subjectAuto';

// ── Types ─────────────────────────────────────────────────────────────────────

interface Step {
  step_order: number;
  stage: string;
  /** Which slot the step came from: RINGI | SETTLEMENT | SETTLE_MGR | CONFIRM */
  slot_type?: string | null;
  label: string;
  status: string;
  action_type?: string | null;
  /** This step collects 振込予定日 / 金額調整 (migration 123). Stamped at chain build,
   *  so it reflects what the route demanded when it was created. */
  payment_entry?: boolean;
  approver_id: string | null;
  approver_name: string | null;
  approver_avatar?: string | null;
  /** Who actually acted, and under what authority — see components/common/ActedAs.tsx */
  acted_by?: string | null;
  acted_as?: string | null;
  actor_name?: string | null;
  actor_avatar?: string | null;
  /** Actor's current department — PDF 承認欄 only. */
  actor_department?: string | null;
  comment: string | null;
  acted_at: string | null;
  /** Only on a RETURNED step: the step_order it was sent back to (migration 124).
   *  NULL/absent = sent back to the applicant, which is what every row before that
   *  migration means. */
  returned_to_order?: number | null;
}

interface ApplicationDetail {
  id: string;
  application_number: string | null;
  template_id: string;
  template_code?: string;
  template_name: string;
  applicant_id?: string;   // present since the cancel feature — drives the owner-only view
  /** 未精算のまま完了 (migration 144) */
  settlement_waived_at?: string | null;
  settlement_waive_reason?: string | null;
  settlement_waived_by_name?: string | null;
  /** Server-decided lifecycle actions (backend services/settlementLifecycle.ts). */
  actions?: { cancel: boolean; withdraw_settlement: boolean; close_unsettled: boolean };
  applicant_name: string;
  applicant_avatar?: string | null;
  applicant_department?: string | null;
  status: string;
  has_settlement: boolean;
  can_approve: boolean;
  pattern_id?: number;
  form_data: Record<string, any>;
  settlement_data: Record<string, any> | null;
  /** 差し戻し中の一時保存 — returned to the applicant only (migration 150). */
  pending_edit?: { phase: 'ringi' | 'settlement'; data: Record<string, any> } | null;
  pending_edit_at?: string | null;
  schema_definition: { fields: any[] };
  settlement_schema: { fields: any[] } | null;
  steps: Step[];
  created_at: string;
  component_type?: string | null;
  applicant_daily_rate?: number | null;
  /** 重複チェック — computed at READ time by the detail endpoint, never stored, so it
   *  disappears on its own once the other application is cancelled or rejected. */
  duplicates?: DuplicateHit[];
  /** The reason the applicant gave for submitting over the warning (任意). */
  duplicate_note?: string | null;
  /** Names of the files this record references — PDF 添付ファイル一覧 only. */
  files?: { id: string; original_name: string; file_size: number | null; receipt_no?: string | null }[];
  // Accounting fields (from settlements JOIN)
  transfer_date: string | null;
  transfer_proof_url: string | null;
  accounting_note: string | null;
  settlement_processed_at: string | null;
  settlement_status: string | null;
  // Amount adjustment by accounting (null = not adjusted)
  adjusted_amount: number | null;
  adjustment_reason: string | null;
  adjusted_at: string | null;
  adjusted_by_name: string | null;
}

// ── UI Components ─────────────────────────────────────────────────────────────


// The application's 件名 (subject) value — the schema's subject-role field, else
// the first list-shown text field, else a subject/title key. Shown as the detail
// header's hero (the template name is demoted to a small pill).
function extractSubject(app: ApplicationDetail): string | null {
  const fd = withAutoSubject(app.form_data ?? {});
  const flat = flattenFieldGroups(app.schema_definition?.fields ?? []);
  const subj = flat.find((f: any) => f.row_role === 'subject')
    ?? flat.find((f: any) => f.show_in_row && ['text', 'textarea'].includes(f.type));
  const raw = subj?.name ? fd[subj.name] : (fd.subject ?? fd.title);
  return raw != null && String(raw).trim() !== '' ? String(raw) : null;
}

// ── View Mode: 申請データを綺麗に表示するコンポーネント ──
function FormDataViewer({ app, view }: { app: ApplicationDetail; view: DetailViewMode }) {
  return <DetailFieldGrid schemaFields={app.schema_definition?.fields} data={app.form_data} view={view} />;
}

// ── Settlement Data Viewer ─────────────────────────────────────────────────────
function SettlementDataViewer({ app, t, view, diffOnly, onDiffOnly }: {
  app: ApplicationDetail; t: (k: any) => string; view: DetailViewMode;
  /* Lifted to the page so `beforeprint` can clear it — this filter PRUNES fields out
     of the DOM, and a printed record missing half its fields is not a record. */
  diffOnly: boolean; onDiffOnly: (v: boolean) => void;
}) {
  const { lang } = useLang();

  /* 申請／精算の差分. Recomputed from form_data + both schemas rather than stored: the
     copier is pure and form_data is immutable once submitted, so re-running it
     reproduces exactly what the settlement form mounted with. See utils/settlementDiff.ts.
     Both schemas here are the VERSION-LOCKED ones the detail endpoint served, so an admin
     editing the template later cannot retroactively change what this application's diff
     says. */
  const diff = useMemo(
    () => settlementDiff(
      app.form_data, app.schema_definition?.fields,
      app.settlement_schema?.fields, app.settlement_data,
    ),
    [app.form_data, app.schema_definition, app.settlement_schema, app.settlement_data],
  );

  /* Counted over the fields the grid ACTUALLY DRAWS, not over the whole schema.
     Two reasons, both real: showOnDetail hides empty fields, and a copied value can
     legitimately vanish — 出張伺い seeds has_accommodation from 稟議 "no" but renders no
     input for it, so settlement_data never gets it. That is a genuine difference and
     settlementDiff reports it, but it is never on screen. A chip counting it would send
     the approver hunting for a 変更 that is not there. */
  const counts = useMemo(() => {
    const record = app.settlement_data ?? {};
    const visible = new Set(
      flattenFieldGroups(app.settlement_schema?.fields ?? [])
        .filter((f: any) => showOnDetail(f, record))
        .map((f: any) => f.name),
    );
    return diffCounts(diff, (n) => visible.has(n));
  }, [diff, app.settlement_schema, app.settlement_data]);

  /* A hosted custom body (外出届) has its own structured 差分 — days / 外出 / legs — which
     the field diff above cannot see. It joins the same chip and the same 差分のみ表示. */
  const custom = customFormFor(app.component_type);
  const bodyDiff = useMemo(
    () => (custom?.Body && custom.diff && app.settlement_data ? custom.diff(app.form_data ?? {}, app.settlement_data) : null),
    [custom, app.form_data, app.settlement_data],
  );
  const changedTotal = counts.changed + (bodyDiff?.changed ?? 0);
  const addedTotal   = counts.added + (bodyDiff?.added ?? 0);
  const hasDiff = changedTotal > 0 || addedTotal > 0;

  return (
    <div className="space-y-4">
      {/* Hidden when there is nothing to say — a chip that always reads 0件 is furniture.
          On 出張伺い the settlement form runs to 38 fields, which is the difference between
          seeing the change and hunting for it. */}
      {hasDiff && (
        <div className="no-print flex items-center justify-between gap-3 flex-wrap rounded-xl border border-white/80 bg-white/60 px-3 py-2">
          <div className="flex items-center gap-3 text-[11px] font-bold">
            {changedTotal > 0 && (
              <span className="inline-flex items-center gap-1 text-amber-700">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                {lang === 'en' ? `${changedTotal} changed` : `変更 ${changedTotal}件`}
              </span>
            )}
            {addedTotal > 0 && (
              <span className="inline-flex items-center gap-1 text-warmgray-500">
                <span className="w-1.5 h-1.5 rounded-full bg-warmgray-300" />
                {lang === 'en' ? `${addedTotal} new` : `新規 ${addedTotal}件`}
              </span>
            )}
          </div>
          <button
            type="button"
            aria-pressed={diffOnly}
            onClick={() => onDiffOnly(!diffOnly)}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
              diffOnly
                ? 'bg-amber-500 text-white shadow-sm'
                : 'text-warmgray-500 hover:text-warmgray-800 hover:bg-white/80 border border-white/80'
            }`}
          >
            {lang === 'en' ? 'Differences only' : '差分のみ表示'}
          </button>
        </div>
      )}

      <DetailFieldGrid schemaFields={app.settlement_schema?.fields} data={app.settlement_data} settlement view={view} diff={diff} diffOnly={diffOnly} />
      {custom?.Body && app.settlement_data && (
        <custom.Detail formData={app.settlement_data} phase="settlement" applicationId={app.id}
          diff={bodyDiff?.data} diffOnly={diffOnly} />
      )}

      {/* Amount adjustment notice — accounting corrected the final total */}
      {app.adjusted_amount != null && (
        <div className="mt-5 pt-4 border-t border-sky-100">
          <div className="rounded-xl border border-sky-200/60 bg-sky-50/50 px-4 py-3 space-y-2">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-widest text-sky-700">
                {lang === 'en' ? 'Amount adjusted by accounting' : '経理による金額調整'}
              </span>
              <span className="text-sm font-bold tabular-nums text-sky-700">
                ¥{Number(app.adjusted_amount).toLocaleString('ja-JP')}
              </span>
            </div>
            {app.adjustment_reason && (
              <p className="text-xs text-warmgray-700 leading-relaxed">{app.adjustment_reason}</p>
            )}
            <p className="text-[10px] text-warmgray-400">
              {app.adjusted_by_name ?? ''}
              {app.adjusted_at ? ` ・ ${new Date(app.adjusted_at).toLocaleDateString('ja-JP')}` : ''}
            </p>
          </div>
        </div>
      )}

      {/* Accounting result — transfer date / proof / note */}
      {(app.transfer_date || app.transfer_proof_url || app.accounting_note) && (
        <div className="mt-5 pt-4 border-t border-teal-100 space-y-3">
          <p className="text-[11px] font-bold uppercase tracking-widest text-teal-600">{t('accounting_result_title')}</p>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
            {app.transfer_date && (
              <div>
                <dt className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400 mb-1">{t('accounting_col_transfer')}</dt>
                <dd className="text-sm font-semibold text-warmgray-800 tabular-nums">
                  {/* Printed as-is. The server sends YYYY-MM-DD, and
                      new Date('2026-05-14') parses as UTC midnight — which in any
                      timezone west of UTC renders as the PREVIOUS day. */}
                  {app.transfer_date}
                </dd>
              </div>
            )}
            {app.accounting_note && (
              <div>
                <dt className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400 mb-1">{t('accounting_col_proof')}</dt>
                <dd className="text-sm text-warmgray-700">{app.accounting_note}</dd>
              </div>
            )}
            {app.transfer_proof_url && (
              <div className="col-span-full">
                <dt className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400 mb-1">{t('accounting_proof_view')}</dt>
                <dd>
                  <a
                    href={app.transfer_proof_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-600 hover:text-teal-700 bg-teal-50 border border-teal-200/60 px-3 py-1.5 rounded-lg"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                    </svg>
                    {t('accounting_proof_view')}
                  </a>
                </dd>
              </div>
            )}
          </dl>
        </div>
      )}
    </div>
  );
}

// ── Shared route preview card ─────────────────────────────────────────────────
// RouteNode / RouteArrow replaced by RouteTimeline shared component

/* ── Editor shell — THE layout of every 申請 editor ───────────────────────────────
   新規申請 and 精算入力 were moved to "form left, 承認ルート right, each column scrolling on
   its own" — but the 下書き and 差し戻し editors here kept the old stack (route card above
   the form, horizontal timeline you had to scroll sideways). Same job, same screen: they all
   use this grid now (identical classes to NewApplication / Settlement). Phone: one column,
   form first, route under it.
     top   — back button + notices (返却理由 …), above the form
     aside — route card, plus anything the page adds (差し戻し: approval history) */
function EditorShell({ top, aside, children }: { top?: React.ReactNode; aside: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="max-w-6xl mx-auto space-y-5 lg:space-y-0 lg:h-full lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[minmax(0,1fr)] lg:gap-6 animate-fade-up">
      <div className="space-y-5 lg:min-h-0 lg:overflow-y-auto ringo-scroll lg:pr-3">
        {top}
        {children}
      </div>
      <aside className="space-y-4 lg:min-h-0 lg:overflow-y-auto ringo-scroll lg:pr-1">
        {/* Custom forms' summary rail (外出届) portals in here — forms/outing/outingAdapters. */}
        <div id="form-aside-slot" className="empty:hidden" />
        {aside}
      </aside>
    </div>
  );
}

function RoutePreviewCard({
  selectedRouteId,
  setSelectedRouteId,
  routePreview,
  routeLoading,
  t,
}: {
  selectedRouteId: string;
  setSelectedRouteId: (id: string) => void;
  routePreview: any;
  routeLoading: boolean;
  t: (k: any) => string;
}) {
  const { lang } = useLang();
  const selectedRoute = routePreview?.routes?.find((r: any) => r.id === selectedRouteId) ?? routePreview?.routes?.[0];

  // Build options for CustomSelect
  const routeOptions = (routePreview?.routes ?? []).map((r: any) => ({
    value: r.id,
    label: `${r.name}${r.is_default ? t('route_default_suffix') : ''}`,
  }));

  return (
    <div className="card space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-1 h-4 rounded-full bg-gradient-to-b from-ringo-400 to-ringo-600" />
          <p className="text-xs font-bold text-warmgray-700 tracking-tight">{t('detail_route_select')}</p>
        </div>
        {routeLoading && (
          <div className="flex items-center gap-1.5 text-[11px] text-warmgray-400">
            <svg className="animate-spin w-3 h-3" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z"/>
            </svg>
            {t('loading')}
          </div>
        )}
      </div>

      {/* No route warning */}
      {routePreview && !routePreview.department_has_route && (
        <div className="flex items-start gap-2.5 text-sm text-amber-700 bg-amber-50/80 border border-amber-200/60 rounded-xl px-4 py-3 backdrop-blur-sm">
          <svg className="w-4 h-4 shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z" />
          </svg>
          <p className="text-sm">{t('detail_no_route_warn')}</p>
        </div>
      )}

      {/* Route selector — only shown when multiple routes */}
      {routePreview?.routes?.length > 1 && (
        <div className="space-y-1.5">
          <label className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400">承認ルート</label>
          <CustomSelect
            options={routeOptions}
            value={selectedRouteId || (routePreview?.routes?.[0]?.id ?? '')}
            onChange={setSelectedRouteId}
          />
        </div>
      )}

      {/* Route visualization */}
      {selectedRoute && (
        <RouteTimeline
          steps={selectedRoute.steps}
          originLabel={t('route_applicant_node')}
          doneLabel={t('route_done_node')}
          emptyMessage={t('route_no_steps') ?? 'ステップなし'}
          /* 精算 is the phase being worked on, so open the route there — a preview carries
             no status, so there is no current node for autoCenter to find. */
          focusPhase="SETTLEMENT"
          accent="ringo"
          lang={lang}
          orientation="vertical"
        />
      )}
    </div>
  );
}

// ── Settlement Return Editor — resubmit settlement phase after it was returned ──
function SettlementReturnEditor({ app, onSuccess, top, asideExtra }: { app: ApplicationDetail; onSuccess: () => void; top?: React.ReactNode; asideExtra?: React.ReactNode }) {
  const queryClient = useQueryClient();
  const { toast, show, dismiss } = useToast();
  const { t } = useLang();
  // Same as TransportationForm: read rate from auth context (current logged-in user),
  // not from app.applicant_daily_rate (which may be stale/null from cached DB column).
  const { user: authUser } = useAuth();
  const [selectedRouteId, setSelectedRouteId] = useState<string>('');

  /* Headline amount as typed (debounced inside DynamicForm) so an AMOUNT condition
     resolves live in the route card above the form. */
  const [routeAmount, setRouteAmount] = useState<number | null>(null);

  const { data: routePreview, isLoading: routeLoading } = useQuery({
    queryKey: ['route-preview-settle', app.template_id, routeAmount],
    queryFn: async () =>
      (await apiClient.get(
        `/applications/route-preview?template_id=${app.template_id}&stage=SETTLEMENT`
        + (routeAmount != null ? `&amount=${routeAmount}` : ''),
      )).data,
    /* Hold the current route while the next loads, so the card does not blink. */
    placeholderData: (prev: unknown) => prev,
  });

  useEffect(() => {
    if (routePreview?.routes) {
      const def = routePreview.routes.find((r: any) => r.is_default) ?? routePreview.routes[0];
      if (def) setSelectedRouteId(def.id);
    }
  }, [routePreview]);

  const resubmitSettlement = useMutation({
    mutationFn: async ({ settlement_data, route_id }: { settlement_data: Record<string, unknown>; route_id?: string }) =>
      apiClient.post(`/applications/${app.id}/resubmit-settlement`, { settlement_data, route_id }),
  });

  /* プレビュー画面 → 再提出 (components/applications/SubmitPreview). */
  const settlePreview = useSubmitPreview((msg) => show(msg, 'error'));
  const handleSubmit = async (payload: any) => {
    const settlementData = (payload?.form_data ?? payload) as Record<string, unknown>;
    await settlePreview.open(
      { phase: 'settlement', application_id: app.id, form_data: settlementData },
      {
        title: app.template_name,
        submitLabel: t('btn_correct_resend'),
        routeSteps: (routePreview?.routes?.find((r: any) => r.id === selectedRouteId) ?? routePreview?.routes?.[0])?.steps,
        fallback: { schema: app.pattern_id === 2 ? app.schema_definition : app.settlement_schema, component_type: app.component_type },
      },
      async () => {
        try {
          // Pass route_id in mutation args (not closure) — prevents stale-closure bug when user changes route
          await resubmitSettlement.mutateAsync({ settlement_data: settlementData, route_id: selectedRouteId || undefined });
          queryClient.invalidateQueries({ queryKey: ['application', app.id] });
          queryClient.invalidateQueries({ queryKey: ['myApplications'] });
          onSuccess();
        } catch (err: any) {
          show(err?.data?.error ?? err?.message ?? t('error_load'), 'error');
        }
      },
    );
  };

  const custom            = customFormFor(app.component_type);
  // pattern_id=2 (direct settlement, transport OR admin-built) stores data in form_data,
  // not settlement_data. Editor must default to form_data so user can edit what they sent.
  const isDirectSettlement = app.pattern_id === 2;

  const template = {
    id: app.template_id,
    title_ja: app.template_name,
    // For direct-settlement, settlement schema = the form schema (same fields user filled)
    schema_definition: app.schema_definition,
    settlement_schema: isDirectSettlement
      ? app.schema_definition
      : (app.settlement_schema ?? { fields: [] }),
    component_type: app.component_type,
  };

  const settlementDefaults = isDirectSettlement
    ? (app.form_data as Record<string, unknown>)
    : (app.settlement_data ?? {}) as Record<string, unknown>;

  // Injected externally so DynamicForm always has the fresh role-based rate
  // even when settlement_data is empty (first-time start) or stale.
  // Use auth context rate (same as TransportationForm) — available immediately at render,
  // no API timing issues. Falls back to app.applicant_daily_rate then 3000.
  const settlementExternalValues = isDirectSettlement ? undefined
    : { _daily_rate: authUser?.daily_allowance_rate ?? app.applicant_daily_rate ?? 3000 };

  const pending = usePendingEdit(app, 'settlement', settlementDefaults);
  const handlePendingSave = async (payload: any) => {
    try { await pending.save(payload); show(t('pending_saved'), 'success'); }
    catch (err: any) { show(err?.data?.error ?? err?.message ?? t('error_load'), 'error'); }
  };
  const handlePendingDiscard = async () => {
    try { await pending.discard(); show(t('pending_discarded'), 'success'); }
    catch (err: any) { show(err?.data?.error ?? err?.message ?? t('error_load'), 'error'); }
  };

  return (
    <EditorShell
      top={top}
      aside={<>
        {routePreview?.routes?.length > 0 && (
        <RoutePreviewCard
          selectedRouteId={selectedRouteId}
          setSelectedRouteId={setSelectedRouteId}
          routePreview={routePreview}
          routeLoading={routeLoading}
          t={t}
        />
        )}
        {asideExtra}
      </>}
    >
      {toast && <Toast {...toast} onDismiss={dismiss} />}
      {settlePreview.dialog}
      <PendingEditNote savedAt={pending.savedAt} onDiscard={handlePendingDiscard} />

      {custom?.Form ? (
        <custom.Form
          key={pending.formKey}
          template={template}
          defaultValues={pending.defaults}
          onSubmit={handleSubmit}
          onDraft={handlePendingSave}
          draftLabel={t('btn_pending_save')}
          disabled={resubmitSettlement.isPending}
        />
      ) : (
        <DynamicForm
          key={pending.formKey}
          template={template}
          defaultValues={pending.defaults}
          onDraft={handlePendingSave}
          draftLabel={t('btn_pending_save')}
          draftHint={t('pending_hint')}
          externalValues={settlementExternalValues}
          isSettlementPhase={true}
          onSubmit={handleSubmit}
          disabled={resubmitSettlement.isPending}
          submitLabel={t('btn_correct_resend')}
          onAmountChange={setRouteAmount}
        />
      )}
    </EditorShell>
  );
}

// ── 差し戻し中の一時保存 (option B: a private work copy) ───────────────────────────
/* The returned record stays exactly what the approver returned; 一時保存 writes the
   applicant's edits to pending_edit instead (PUT /applications/:id/pending-edit), the
   editor opens on them next time, and 再提出 moves them in. One hook for both return
   editors (稟議 / 精算), so they cannot drift.
   After a save the application query is deliberately NOT refetched: the open form is
   the source of truth, and a re-seed would clobber edits typed since. */
function usePendingEdit(app: ApplicationDetail, phase: 'ringi' | 'settlement', fallback: Record<string, unknown>) {
  const queryClient = useQueryClient();
  const saved = app.pending_edit?.phase === phase ? app.pending_edit : null;
  const [savedAt, setSavedAt] = useState<string | null>(saved ? (app.pending_edit_at ?? null) : null);
  /* Bumped after 破棄 so the form remounts on the returned content. */
  const [formKey, setFormKey] = useState(0);
  const [useSaved, setUseSaved] = useState(!!saved);
  const defaults = useSaved && saved ? saved.data : fallback;

  const save = async (payload: any) => {
    const data = (payload?.form_data ?? payload) as Record<string, unknown>;
    const r = await apiClient.put(`/applications/${app.id}/pending-edit`, { phase, data });
    setSavedAt(r.data?.pending_edit_at ?? new Date().toISOString());
  };
  const discard = async () => {
    await apiClient.delete(`/applications/${app.id}/pending-edit`);
    setSavedAt(null);
    setUseSaved(false);
    await queryClient.invalidateQueries({ queryKey: ['application', app.id] });
    setFormKey((k) => k + 1);
  };
  return { defaults, savedAt, save, discard, formKey };
}

/** 「一時保存済み（日時）」 + 破棄, above the return editor's form. */
function PendingEditNote({ savedAt, onDiscard }: { savedAt: string | null; onDiscard: () => Promise<void> }) {
  const { lang } = useLang();
  const en = lang === 'en';
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!savedAt) return null;
  const at = new Date(savedAt).toLocaleString(en ? 'en-US' : 'ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-200 bg-sky-50/70 px-3 py-2 text-xs text-sky-800">
      <span className="font-semibold">{en ? `Showing your saved edits (${at})` : `一時保存した内容を表示しています（${at}）`}</span>
      <span className="text-sky-600">{en ? 'Approvers still see the returned version until you resubmit.' : '再提出するまで、承認者には差し戻し時の内容が表示されます。'}</span>
      <span className="ml-auto flex items-center gap-2">
        {confirming ? (
          <>
            <span className="text-sky-700">{en ? 'Discard and go back to the returned version?' : '破棄して差し戻し時の内容に戻しますか？'}</span>
            <button type="button" disabled={busy} className="font-bold text-red-600 hover:text-red-700 disabled:opacity-50"
              onClick={async () => { setBusy(true); try { await onDiscard(); } finally { setBusy(false); setConfirming(false); } }}>
              {en ? 'Discard' : '破棄する'}
            </button>
            <button type="button" className="text-sky-600 hover:text-sky-800" onClick={() => setConfirming(false)}>{en ? 'Cancel' : 'やめる'}</button>
          </>
        ) : (
          <button type="button" className="font-semibold text-sky-700 underline-offset-2 hover:underline" onClick={() => setConfirming(true)}>
            {en ? 'Discard saved edits' : '一時保存を破棄'}
          </button>
        )}
      </span>
    </div>
  );
}

// ── Draft / Returned Editor ────────────────────────────────────────────────────
// mode='draft'     → PATCH form_data + POST /submit
// mode='resubmit'  → POST /resubmit (single atomic call)
function DraftEditor({
  app,
  mode = 'draft',
  onSuccess,
  top,
  asideExtra,
}: {
  app: ApplicationDetail;
  mode?: 'draft' | 'resubmit';
  onSuccess: () => void;
  top?: React.ReactNode;
  asideExtra?: React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const [selectedRouteId, setSelectedRouteId] = useState<string>('');
  const { toast, show, dismiss } = useToast();
  const { t } = useLang();

  // pattern_id=2 (direct settlement) needs SETTLEMENT routes, not RINGI.
  // Same logic as NewApplication.tsx so draft/returned editors mirror new-form UX.
  const draftRouteStage = app.pattern_id === 2 ? 'SETTLEMENT' : 'RINGI';
  const { data: routePreview, isLoading: routeLoading } = useQuery({
    queryKey: ['route-preview', app.template_id, draftRouteStage],
    queryFn: async () =>
      (await apiClient.get(`/applications/route-preview?template_id=${app.template_id}&stage=${draftRouteStage}`)).data,
  });

  useEffect(() => {
    if (routePreview?.routes) {
      const def = routePreview.routes.find((r: any) => r.is_default) ?? routePreview.routes[0];
      if (def) setSelectedRouteId(def.id);
    }
  }, [routePreview]);

  const updateDraft = useMutation({
    mutationFn: async (payload: any) => apiClient.patch(`/applications/${app.id}`, { form_data: payload.form_data }),
  });

  const submitApp = useMutation({
    mutationFn: async (note?: string) => apiClient.post(`/applications/${app.id}/submit`, {
      route_id: selectedRouteId, ...(note ? { duplicate_note: note } : {}),
    }),
  });

  const resubmitApp = useMutation({
    mutationFn: async ({ form_data, route_id, duplicate_note }: { form_data: Record<string, unknown>; route_id?: string; duplicate_note?: string }) =>
      apiClient.post(`/applications/${app.id}/resubmit`, { form_data, route_id, ...(duplicate_note ? { duplicate_note } : {}) }),
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['application', app.id] });
    queryClient.invalidateQueries({ queryKey: ['myApplications'] });
  };

  /* プレビュー画面 → 提出 / 再提出. A 下書き is saved first so the server previews (and
     later submits) exactly what is on screen; the 重複 warning is inside the preview. */
  const preview = useSubmitPreview((msg) => show(msg, 'error'));
  const handleFormSubmit = async (payload: any) => {
    const formData = (payload?.form_data ?? payload) as Record<string, unknown>;
    if (mode !== 'resubmit') {
      try { await updateDraft.mutateAsync(payload); invalidate(); }
      catch (err: any) { show(err?.data?.error ?? err?.message ?? t('error_load'), 'error'); return; }
    }
    await preview.open(
      { phase: 'ringi', application_id: app.id, form_data: formData },
      {
        title: app.template_name,
        submitLabel: mode === 'resubmit' ? t('btn_resubmit') : undefined,
        routeSteps: (routePreview?.routes?.find((r: any) => r.id === selectedRouteId) ?? routePreview?.routes?.[0])?.steps,
        fallback: { schema: app.schema_definition, component_type: app.component_type },
      },
      async (note) => {
        try {
          if (mode === 'resubmit') {
            // Pass route_id in args — avoids stale closure when user changes route selector
            await resubmitApp.mutateAsync({ form_data: formData, route_id: selectedRouteId || undefined, duplicate_note: note });
          } else {
            await submitApp.mutateAsync(note);
          }
          invalidate();
          onSuccess();
        } catch (err: any) {
          show(err?.data?.error ?? err?.message ?? t('error_load'), 'error');
        }
      },
    );
  };

  const handleDraftSave = async (payload: any) => {
    try {
      await updateDraft.mutateAsync(payload);
      invalidate();
      show(t('toast_draft_updated'), 'success');
    } catch (err: any) {
      show(`${t('error_load')}: ${err.message}`, 'error');
    }
  };

  const custom = customFormFor(app.component_type);

  const template = {
    id: app.template_id,
    title_ja: app.template_name,
    schema_definition: app.schema_definition,
    settlement_schema: app.settlement_schema ?? { fields: [] },
    component_type: app.component_type,
  };

  /* 差し戻し (resubmit): 一時保存 goes to the private work copy. A plain draft keeps
     saving in place, as before. */
  const pending = usePendingEdit(app, 'ringi', app.form_data);
  const resubmitting = mode === 'resubmit';
  const handlePendingSave = async (payload: any) => {
    try { await pending.save(payload); show(t('pending_saved'), 'success'); }
    catch (err: any) { show(err?.data?.error ?? err?.message ?? t('error_load'), 'error'); }
  };
  const handlePendingDiscard = async () => {
    try { await pending.discard(); show(t('pending_discarded'), 'success'); }
    catch (err: any) { show(err?.data?.error ?? err?.message ?? t('error_load'), 'error'); }
  };

  return (
    <EditorShell
      top={top}
      aside={<>
        <RoutePreviewCard
          selectedRouteId={selectedRouteId}
          setSelectedRouteId={setSelectedRouteId}
          routePreview={routePreview}
          routeLoading={routeLoading}
          t={t}
        />
        {asideExtra}
      </>}
    >
      {toast && <Toast {...toast} onDismiss={dismiss} />}
      {preview.dialog}
      {resubmitting && <PendingEditNote savedAt={pending.savedAt} onDiscard={handlePendingDiscard} />}

      {custom?.Form ? (
        <custom.Form
          key={resubmitting ? pending.formKey : 0}
          template={template}
          defaultValues={resubmitting ? pending.defaults : app.form_data}
          onSubmit={handleFormSubmit}
          onDraft={resubmitting ? handlePendingSave : handleDraftSave}
          draftLabel={resubmitting ? t('btn_pending_save') : undefined}
          disabled={routePreview?.department_has_route === false}
        />
      ) : (
        <DynamicForm
          key={resubmitting ? pending.formKey : 0}
          template={template}
          defaultValues={resubmitting ? pending.defaults : app.form_data}
          onSubmit={handleFormSubmit}
          onDraft={resubmitting ? handlePendingSave : handleDraftSave}
          draftLabel={resubmitting ? t('btn_pending_save') : undefined}
          draftHint={resubmitting ? t('pending_hint') : undefined}
          disabled={routePreview?.department_has_route === false}
          submitLabel={mode === 'resubmit' ? t('btn_resubmit') : undefined}
        />
      )}
    </EditorShell>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

export default function ApplicationDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  /* 戻る. navigate(-1) alone is a dead button whenever there IS no previous entry —
     a link from a notification mail, a pasted URL, or a hard refresh on this page.
     React Router marks that first entry with key 'default', so fall back to the
     dashboard instead of silently doing nothing. */
  const location = useLocation();
  /* Captured ONCE, at mount. `location.key` is 'default' only on a document's first
     entry, which is how we know there is nothing to go back to — but a later
     `navigate(..., { replace: true })` on this same page (the ?print=1 cleanup below)
     swaps in a fresh key and erases that fact. Reading it live then flipped 戻る to
     navigate(-1) with no history behind it: a button that visibly does nothing. */
  const hadHistoryRef = useRef(location.key !== 'default');
  const goBack = () => {
    if (hadHistoryRef.current) navigate(-1);
    else navigate('/dashboard');
  };
  const queryClient = useQueryClient();
  const { t, lang } = useLang();
  /* The button says WHERE it goes. Opened from 新しいタブで開く there is no history, so
     it names the dashboard fallback rather than promising a return that cannot happen. */
  const back = useBackDestination(hadHistoryRef.current ? location.key : 'default', lang === 'en');
  const dateLocale = lang === 'en' ? 'en-US' : 'ja-JP';

  const { data: app, isLoading } = useQuery<ApplicationDetail>({
    queryKey: ['application', id],
    queryFn: async () => (await apiClient.get(`/applications/${id}`)).data,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });

  const showLoader = useDelayedLoading(isLoading);

  // Timeline collapse state — expanded = show all, collapsed = show ±2 around current PENDING
  const [expandedRingi, setExpandedRingi] = useState(false);
  const [expandedSettle, setExpandedSettle] = useState(false);

  // Approval actions (visible when current user is a pending approver)
  const [approvalComment, setApprovalComment] = useState('');
  /* 振込予定日・金額調整 — only the designated settlement step collects these. */
  const [transferDate,  setTransferDate]  = useState('');
  const [showAdjust,    setShowAdjust]    = useState(false);
  const [adjustAmount,  setAdjustAmount]  = useState('');
  const [adjustReason,  setAdjustReason]  = useState('');
  /* Only ever 'return' | 'reject': the action waiting on the confirm dialog.
     承認 has no dialog — it is the non-destructive one and submits immediately. */
  const [pendingAction, setPendingAction] = useState<'return' | 'reject' | null>(null);
  /* 差し戻し先, asked for in the dialog rather than in the panel: the destination
     only matters once 差し戻し is actually clicked, and a permanent dropdown above the
     comment box is noise on the 承認 path everyone takes.
     Two steps — pick, then confirm — because the confirmation has to name where it is
     going, which it cannot do until the choice exists. */
  const [returnTo, setReturnTo] = useState<string>('');
  const [returnStage, setReturnStage] = useState<'pick' | 'confirm'>('pick');
  // 精算管理 / 確認必須 steps ask for 確認 only — the API refuses 差し戻し/却下 on them, so
  // the panel must not offer buttons that can only error. Read it off the step the panel
  // is already gated on (can_approve = this user owns the PENDING step).
  const { user: currentUser } = useAuth();
  const myPendingStep = app?.steps?.find(
    (s) => s.status === 'PENDING' && s.approver_id === currentUser?.id,
  );
  const isConfirmStep = myPendingStep?.action_type === 'CONFIRM';
  /* The step an admin designated to collect 振込予定日 / 金額調整.
     Read off the STEP, not the slot catalog, so it says what this route demanded when
     it was built — an admin moving the flag mid-flight cannot change the ask under an
     approver who already has the page open. */
  const needsPayment = myPendingStep?.payment_entry === true;
  /* 差し戻し先. The same whitelist the server enforces in services/returnTarget.ts,
     repeated here only to build the dropdown — the POST is re-validated server-side,
     so this copy can never widen what is actually allowed. */
  const returnTargets = useMemo(() => {
    if (!myPendingStep) return [] as Step[];
    const round = roundOf(myPendingStep.step_order);
    return (app?.steps ?? [])
      .filter((s) =>
        s.stage === myPendingStep.stage &&
        roundOf(s.step_order) === round &&
        s.step_order < myPendingStep.step_order &&
        s.status === 'APPROVED' &&
        s.action_type !== 'CONFIRM' &&
        s.approver_id !== null)
      .sort((a, b) => a.step_order - b.step_order);
  }, [app?.steps, myPendingStep]);

  /* A rewind leaves applications.status PENDING_* on purpose (RETURNED means "back
     with the applicant" in six other queries), so the big RETURNED banner further
     down never fires for one. Without this line the applicant's page silently jumps
     backwards with no explanation. Only the rewind that opened the CURRENT round is
     shown — an older one is history the timeline already tells. */
  const rewindNotice = useMemo(() => {
    const steps = app?.steps ?? [];
    if (steps.length === 0) return null;
    const maxRound = Math.max(...steps.map((s) => roundOf(s.step_order)));
    const target = rewindTargetOrder(steps, maxRound);
    if (target === null) return null;
    /* The non-null returned_to_order is what identifies the rewind SOURCE. Matching
       on status alone would pick the wrong row when both 稟議 and 精算 hold a RETURNED
       step in that round, and the banner would then name the other phase's step. */
    const from = steps.find((s) =>
      roundOf(s.step_order) === maxRound - 1 && s.status === 'RETURNED' &&
      s.returned_to_order !== null && s.returned_to_order !== undefined);
    const to   = steps.find((s) => s.stage === from?.stage && s.step_order === target);
    return {
      by:      from?.actor_name || from?.approver_name || '',
      label:   to?.label ?? '',
      ordinal: ordinalOf(target),
      comment: from?.comment ?? null,
    };
  }, [app?.steps]);
  const { toast: approvalToast, show: showToast, dismiss: dismissApprovalToast } = useToast();
  /* Seed 振込予定日 from the settlement ONCE, and never again — re-seeding on every
     query result is the documented way in-progress edits get wiped here. A 0-length
     dependency guard is not enough because `app` arrives after mount, so the ref
     tracks whether the seed has happened rather than when. */
  const dateSeeded = useRef(false);
  useEffect(() => {
    if (dateSeeded.current || !app) return;
    dateSeeded.current = true;
    if (app.transfer_date) setTransferDate(app.transfer_date);
  }, [app]);
  // Declared with the other hooks: the CANCELLED-redaction guard below returns early, and a
  // hook after it would run in a different order between renders.
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [settleEnd, setSettleEnd] = useState<SettlementEndMode | null>(null);
  /* 表示形式 — admin enables it per form, the reader flips it here, the choice sticks per form.
     Resolved once and passed to both viewers so 申請内容 and 精算内容 never disagree.
     Keyed on template_name, not template_code, because the approvals endpoint returns only the
     name — and the preference is only worth having if it is the SAME key on both screens. */
  const { mode: viewMode, setMode: setViewMode, available: tableViewAvailable } =
    useDetailViewMode(app?.schema_definition, app?.template_name);
  /* Custom-renderer form (custom/registry): its own read view replaces the field grid. */
  const customDetail = customFormFor(app?.component_type);

  /* 申請内容 / 精算内容 — one pane at a time. They used to be two stacked cards with the
     approval panel BETWEEN them, so comparing them meant scrolling past the decision you
     were being asked to make.

     null = "the reader has not chosen", which resolves to 精算 whenever settlement data
     exists (精算時は精算画面優先). It is a sentinel rather than a seeded value because
     `app` arrives after mount — seeding would need an effect, and an effect that re-seeds
     on every query result is the documented way state gets clobbered on this page.
     Deliberately NOT persisted to localStorage, unlike 表示形式: the right default is a
     property of the application being looked at, not of last week's click. */
  const [phase, setPhase] = useState<'ringi' | 'settlement' | null>(null);

  /* 差分のみ表示 lives here rather than in SettlementDataViewer so printing can clear
     it. `beforeprint` fires for Ctrl+P as well as for the button, so BOTH paths get a
     complete document — otherwise the one thing that silently truncates a printed
     record would be the feature added just before this one.

     flushSync, not a plain setState: beforeprint is a native event, so React would
     batch the update into a microtask that lands AFTER the browser has already
     snapshotted the page. */
  const [diffOnly, setDiffOnly] = useState(false);
  /* Stamped when printing starts, not at render: a tab left open since this morning
     would otherwise print this morning's time on a document dated now. */
  const [printedAt, setPrintedAt] = useState<Date | null>(null);

  /* The browser offers document.title as the default "Save as PDF" filename, so this
     is the whole difference between BT-2026-000001_出張伺い.pdf and RINGO.pdf. It is
     the one trick that makes a print dialog behave like an export.
     Characters illegal in a filename are stripped rather than left for the OS to
     mangle silently. */
  /* 領収書番号 by file id (migration 143) — read by every file chip below. Above the
     early returns: a hook after them is exactly the #310 crash Settlement had. */
  const receiptNos = useMemo(
    () => new Map((app?.files ?? []).filter((f) => f.receipt_no).map((f) => [f.id.toLowerCase(), f.receipt_no as string])),
    [app?.files],
  );
  const printDocName = app
    ? `${app.application_number ?? '申請'}_${app.template_name ?? ''}`.replace(/[\\/:*?"<>|]/g, '').trim()
    : '';

  /* ?print=1 — arriving from the 申請履歴 row menu, which has no rendered document of
     its own to print. The detail page owns the printed output, so the list hands off
     here and this fires once the page is actually on screen. */
  /* ONE guard, and it is a latch, not a cancel. Two earlier versions of this failed the
     same way — something cancelled the pending print and the page just sat there:

       1. `searchParams` in the dependency list. The hook returns a new object every
          render, so the effect re-ran, and a re-run fires the previous run's cleanup,
          which cancelled the print.
       2. An `unmounted` ref. StrictMode runs effects mount → cleanup → mount on the SAME
          instance, so refs survive: the simulated unmount set it true, the remount never
          reset it, and it stayed true forever.

     So there is no cancellation path at all now. `autoPrinted` only ever prevents a
     SECOND print — which is exactly what the StrictMode double-invoke needs — and a real
     unmount inside the one-frame window would at worst print a page the user just left. */
  const autoPrinted = useRef(false);

  useEffect(() => {
    if (autoPrinted.current || !app) return;
    /* Read straight off the URL rather than through useSearchParams — see (1) above. */
    if (new URLSearchParams(window.location.search).get('print') !== '1') return;
    autoPrinted.current = true;

    /* Fonts first. Printing before Noto Sans JP resolves lays the document out in a
       fallback metric, so every page break lands somewhere other than where it will on
       the second try — and the two rAFs let React commit and the browser run layout
       before the snapshot is taken. */
    void (document.fonts?.ready ?? Promise.resolve()).then(() => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        window.print();
        /* Stripped AFTER printing, never before: window.print() blocks until the dialog
           closes, so by here the job is done and no later re-render can interfere. Left
           in the URL, a refresh or a back-navigation would reopen the dialog. */
        navigate(window.location.pathname, { replace: true });
      }));
    });
  }, [app, navigate]);

  useEffect(() => {
    const restoreTitle = document.title;
    const before = () => {
      /* flushSync, not a plain setState: beforeprint is a native event, so React would
         batch these into a microtask that lands AFTER the browser has snapshotted the
         page — the filter would still be on and the timestamp still blank on paper. */
      try {
        flushSync(() => { setDiffOnly(false); setPrintedAt(new Date()); });
      } catch {
        setDiffOnly(false); setPrintedAt(new Date());
      }
      if (printDocName) document.title = printDocName;
    };
    const after = () => { document.title = restoreTitle; };
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
      document.title = restoreTitle;   // a navigation mid-print must not strand the title
    };
  }, [printDocName]);

  /* Approving from HERE moves the same things approving from the 承認一覧 modal moved.
     This used to invalidate only ['application', id], which was fine while approvers acted
     in the modal and the page was read-only. Once 承認一覧 rows navigate here, that is the
     whole approval flow — and with staleTime 30s the row stayed in the inbox, and the
     sidebar badge kept its old number, for half a minute after 戻る.

     ['pendingApprovals'] is a PREFIX match, so it also clears the sidebar's
     ['pendingApprovals','badge'] without naming it. */
  const invalidateApp = () => {
    for (const key of [
      ['application', id],
      ['pendingApprovals'],
      ['myApplications'],
      ['approvalHistory'],
      ['dashboard', 'summary'],
    ]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
    /* The action panel sits at the bottom and vanishes once the step is acted on, so the
       page gets shorter while <main> (Layout's scroll box) keeps its offset — the approver
       was left staring at the empty tail of the page until a reload. Back to the top,
       where the new status badge and timeline are. */
    document.querySelector('main')?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  interface ApprovePayload {
    comment?: string;
    transfer_date?: string;
    adjusted_amount?: number;
    adjustment_reason?: string;
  }
  const approveMutation = useMutation({
    mutationFn: async (body: ApprovePayload) => (await apiClient.post(`/approvals/${id}/approve`, body)).data,
    onSuccess: (data) => {
      showToast(
        data.completed ? `🎉 ${t('status_completed')}`
        : data.final   ? `✅ ${t('approvals_final_btn')}`
        : isConfirmStep ? `✅ ${lang === 'en' ? 'Confirmed' : '確認しました'}`
        : `✅ ${t('toast_approved')}`);
      setPendingAction(null); setApprovalComment('');
      setShowAdjust(false); setAdjustAmount(''); setAdjustReason('');
      invalidateApp();
    },
    onError: (err: any) => showToast(`${t('toast_approve_fail')}: ${err.message}`, 'error'),
  });
  const returnMutation = useMutation({
    mutationFn: async (body: { comment: string; return_to: 'APPLICANT' | number }) =>
      (await apiClient.post(`/approvals/${id}/return`, body)).data,
    onSuccess: () => { showToast(`↩ ${t('toast_returned')}`); setPendingAction(null); setApprovalComment(''); setReturnTo(''); invalidateApp(); },
    onError: (err: any) => showToast(`${t('toast_return_fail')}: ${err.message}`, 'error'),
  });
  const rejectMutation = useMutation({
    mutationFn: async (comment: string) => (await apiClient.post(`/approvals/${id}/reject`, { comment })).data,
    onSuccess: () => { showToast(`✕ ${t('toast_rejected')}`); setPendingAction(null); setApprovalComment(''); invalidateApp(); },
    onError: (err: any) => showToast(`${t('toast_reject_fail')}: ${err.message}`, 'error'),
  });
  const isMutating = approveMutation.isPending || returnMutation.isPending || rejectMutation.isPending;

  const submitApproval = (action: 'approve' | 'return' | 'reject') => {
    if (action === 'approve') {
      /* The payment fields go ONLY when the step asks for them. The server 400s an
         unexpected 振込予定日, which is deliberate — it stops any approver writing a
         payment instruction through a step the admin never designated — so a
         conditional spread here is load-bearing, not tidiness. */
      approveMutation.mutate({
        comment: approvalComment,
        /* Only when actually filled. Sending '' would be rejected by the server's
           YYYY-MM-DD check, and sending the seeded value back unchanged is harmless
           but pointless — omitting it leaves whatever 経理 already set alone. */
        ...(needsPayment && transferDate ? { transfer_date: transferDate } : {}),
        ...(needsPayment && showAdjust && adjustAmount.trim() !== ''
          ? { adjusted_amount: Number(adjustAmount), adjustment_reason: adjustReason.trim() }
          : {}),
      });
      return;
    }
    /* 差し戻し / 却下 never carry payment data: the route is going backwards, so there
       is no payment to schedule. */
    if (action === 'return') {
      returnMutation.mutate({
        comment: approvalComment,
        return_to: returnTo === 'APPLICANT' ? 'APPLICANT' : Number(returnTo),
      });
      return;
    }
    rejectMutation.mutate(approvalComment);
  };

  if (showLoader) return <Layout title={t('loading')}><RingoLoader.Block /></Layout>;
  if (isLoading) return <Layout title={t('loading')}><></></Layout>;
  if (!app) return <Layout title={t('error_load')}><div className="p-8 text-ringo-500 font-bold">{t('settle_not_found')}</div></Layout>;

  /* Cancelled — a deliberately bare page.
   *
   * The applicant withdrew this request, so its contents are admin-only until it is purged; the
   * server sends only the header fields (see the redaction in GET /applications/:id), which is
   * why there is nothing here to hide. It renders instead of 404ing because whoever followed the
   * link — usually an approver with a stale notification — needs to learn WHY it disappeared.
   * An admin is not redacted and falls through to the normal view below.
   */
  const isOwner = !!currentUser && app.applicant_id === currentUser.id;
  const isAdminViewer = currentUser?.is_admin === true;

  if (app.status === 'CANCELLED' && !isOwner && !isAdminViewer) {
    return (
      <Layout title={app.template_name}>
        <div className="max-w-2xl mx-auto">
          <button
            onClick={goBack}
            className="mb-4 text-xs font-semibold text-warmgray-500 hover:text-ringo-600 transition-colors"
          >
            {/* `detail_back` was never defined in i18n, so this rendered the raw key. */}
            ← {back.label}
          </button>

          <div className="card space-y-4 text-center py-12">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-warmgray-100 flex items-center justify-center text-2xl">
              🚫
            </div>
            <div>
              <p className="text-lg font-bold text-warmgray-800">
                {lang === 'en' ? 'This application was cancelled' : 'この申請は取り消されました'}
              </p>
              <p className="text-sm text-warmgray-500 mt-1.5 leading-relaxed">
                {lang === 'en'
                  ? 'The applicant withdrew it, so no action is needed and its contents are no longer shown.'
                  : '申請者により取り消されたため、対応は不要です。内容は表示されません。'}
              </p>
            </div>

            {/* Only what the lists already showed: which form, whose, when. */}
            <div className="pt-2 flex flex-col items-center gap-1 text-xs text-warmgray-400">
              <span className="font-semibold text-warmgray-600">{app.template_name}</span>
              {app.application_number && <span className="font-mono">{app.application_number}</span>}
              {app.applicant_name && (
                <span>
                  {lang === 'en' ? 'Applicant' : '申請者'}: {app.applicant_name}
                </span>
              )}
            </div>
          </div>
        </div>
      </Layout>
    );
  }

  const backButton = (
    <button
      onClick={goBack}
      className="flex items-center gap-1.5 text-sm font-semibold text-warmgray-500 hover:text-warmgray-800 transition-colors"
    >
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5L3 12m0 0l7.5-7.5M3 12h18" />
      </svg>
      {back.label}
    </button>
  );

  if (app.status === 'DRAFT') {
    return (
      <Layout title={`${t('detail_draft_prefix')}: ${app.template_name}`}>
        <DraftEditor
          app={app}
          top={backButton}
          onSuccess={() => {
            queryClient.invalidateQueries({ queryKey: ['application', id] });
            navigate('/history');
          }}
        />
      </Layout>
    );
  }

  // ── Shared helpers ────────────────────────────────────────────────────────────

  // Filter out CANCELLED steps — dead branches from return+resubmit, no display value
  const live = app.steps.filter((s) => s.status !== 'CANCELLED');
  // One card per ROUTE PHASE, not per stage: 精算管理 is its own phase (migration 090) and
  // must not sit inside 精算 or share a box with 確認必須. slot_type (migration 091) is the
  // source; `stage` is the pre-091 fallback, which keeps acks folded into 精算 as before.
  const phaseOfStep = (s: Step): 'RINGI' | 'SETTLEMENT' | 'SETTLE_MGR' | 'CONFIRM' => {
    const st = s.slot_type ?? s.stage;
    if (st === 'SETTLE_MGR') return 'SETTLE_MGR';
    if (st === 'CONFIRM' || s.action_type === 'CONFIRM') return 'CONFIRM';
    return st === 'SETTLEMENT' ? 'SETTLEMENT' : 'RINGI';
  };
  const ringiSteps   = live.filter((s) => phaseOfStep(s) === 'RINGI');
  const settleSteps  = live.filter((s) => phaseOfStep(s) === 'SETTLEMENT');
  const mgrSteps     = live.filter((s) => phaseOfStep(s) === 'SETTLE_MGR');
  const ackSteps     = live.filter((s) => phaseOfStep(s) === 'CONFIRM');
  // Whole settlement stage — used for "was the settlement phase returned?", which must look
  // at every settlement-stage step regardless of which phase card it renders in.
  const settleStageSteps = live.filter((s) => s.stage === 'SETTLEMENT');
  const hasSettlementData = app.settlement_data && Object.keys(app.settlement_data).length > 0;
  /* Resolved here, not in useState, because `app` only exists past the early returns above. */
  const showPhaseTabs = !!hasSettlementData && !!app.settlement_schema;
  const activePhase: 'ringi' | 'settlement' =
    phase ?? (showPhaseTabs ? 'settlement' : 'ringi');

  /* One colour per meaning, and "current" is a LINE rather than a fill.
     Two things were wrong here:
       - REJECTED and RETURNED were both bg-ringo-500, so 却下 (final, nothing to do)
         looked identical to 差し戻し (yours again, act on it). Split into red = stopped
         and amber = needs attention, the granularity the admin modal already used.
       - PENDING was bg-mustard-500, a yellow sitting right next to the amber this view
         uses for 差し戻し — its comment box and its round divider. "Waiting on someone
         else" and "sent back to you" read alike at a glance.
     So PENDING is now hollow with a surrounding ring: against WAITING's solid grey the
     difference is filled-vs-hollow, not two shades of the same grey. The ring sits
     outside the 4px cream border, so it reads as a distinct outer circle. */
  const stepDot = (step: Step) =>
    `absolute -left-[11px] top-0 w-5 h-5 rounded-full border-4 border-[#F4F2EF] shadow-sm ${
      step.status === 'APPROVED' ? 'bg-emerald-500' :
      step.status === 'REJECTED' ? 'bg-red-500' :
      step.status === 'RETURNED' ? 'bg-amber-500' :
      step.status === 'PENDING'  ? 'bg-white ring-2 ring-warmgray-600 animate-pulse' :
      /* Carried from the previous round so the step counter still reads 2/5. It did
         act, just not in this round — a muted green says that without claiming the
         approval twice. */
      step.status === 'SKIPPED'  ? 'bg-emerald-200' :
      'bg-warmgray-300'
    }`;

  /* `stale` = this step belongs to an earlier resubmit round. Drained, never hidden:
     the applicant still needs to re-read why it came back, but it must not compete
     with the round that is actually live. */
  const renderStep = (step: Step, stale = false) => (
    <div
      key={`${step.stage}-${step.step_order}`}
      className={`relative pl-6 ${stale || step.status === 'SKIPPED' ? 'opacity-55 saturate-50' : ''}`}
    >
      <div className={stepDot(step)} />
      <div className="-mt-1">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="font-bold text-sm text-warmgray-800">{step.label}</div>
          {/* Says 現在 in words as well as in the ring — the state then survives a
              printed page, a colour-blind reader and a glance. */}
          {step.status === 'PENDING' && !stale && (
            <span className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-white border border-warmgray-400 text-[10px] font-bold text-warmgray-700 leading-none">
              {lang === 'en' ? 'NOW' : '現在'}
            </span>
          )}
          {/* Says WHY this step is sitting there with no date and no actor. Without
              it a carried row reads as an approver who has not acted. */}
          {step.status === 'SKIPPED' && (
            <span className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[10px] font-bold text-emerald-700 leading-none">
              {lang === 'en' ? 'Approved in the previous round' : '前ラウンドで承認済み'}
            </span>
          )}
        </div>
        {/* Who was on the route. When someone else actually acted (代理/管理者代行/全社承認)
            the box below names both — never silently credit one for the other. */}
        <div className="flex items-center gap-1.5 mt-1">
          <UserAvatar
            name={step.approver_name || '?'}
            avatarUrl={step.approver_avatar ?? undefined}
            size={5}
            className={step.status === 'APPROVED' ? 'opacity-50' : ''}
          />
          <span className="text-xs font-medium text-warmgray-500">
            {step.approver_name || t('detail_unassigned')}
          </span>
        </div>
        <ActedForBox
          actedAs={step.acted_as}
          actorName={step.actor_name}
          actorAvatar={step.actor_avatar}
          assignedName={step.approver_name}
          assignedAvatar={step.approver_avatar}
          lang={lang}
        />
        {step.acted_at && (
          <div className="text-[10px] text-warmgray-400 mt-1">
            {new Date(step.acted_at).toLocaleString(dateLocale)}
          </div>
        )}
        {step.comment && (
          <div className={`mt-2 text-xs p-2.5 rounded-lg min-w-0 overflow-hidden ${
            step.status === 'RETURNED'
              ? 'bg-amber-50 border border-amber-200 text-amber-800'
              : 'bg-white/60 border border-white/80 text-warmgray-700'
          }`}>
            <span className="font-bold">{t('detail_comment')}:</span>
            <CollapsibleComment text={step.comment} className="mt-0.5" />
          </div>
        )}
      </div>
    </div>
  );

  // Render steps with round dividers + collapse around current PENDING step
  const WINDOW = 2; // steps to show before/after current

  const renderStepsWithDividers = (steps: Step[], expanded: boolean, onToggle: () => void) => {
    const sorted = [...steps].sort((a, b) => a.step_order - b.step_order);
    const pendingIdx = sorted.findIndex((s) => s.status === 'PENDING');
    const focusIdx = pendingIdx >= 0 ? pendingIdx : sorted.length - 1;
    const shouldCollapse = !expanded && sorted.length > WINDOW * 2 + 1;

    // Determine which indices are visible when collapsed
    const visibleSet = new Set<number>();
    if (shouldCollapse) {
      for (let i = Math.max(0, focusIdx - WINDOW); i <= Math.min(sorted.length - 1, focusIdx + WINDOW); i++) {
        visibleSet.add(i);
      }
    }

    const nodes: React.ReactNode[] = [];

    // Hidden count above the window
    const hiddenAbove = shouldCollapse ? Math.max(0, focusIdx - WINDOW) : 0;
    const hiddenBelow = shouldCollapse ? Math.max(0, sorted.length - 1 - (focusIdx + WINDOW)) : 0;

    if (shouldCollapse && hiddenAbove > 0) {
      nodes.push(
        <button key="expand-above" onClick={onToggle}
          className="no-print w-full text-left pl-6 py-1 text-[10px] font-semibold text-warmgray-400 hover:text-ringo-500 transition-colors">
          ▲ {lang === 'en' ? `Show ${hiddenAbove} more above` : `上に${hiddenAbove}件`}
        </button>
      );
    }

    /* Highest round present = the live one. Everything below it is history and gets
       drained by renderStep's `stale`. */
    const maxRound = Math.max(...sorted.map((s) => roundOf(s.step_order)), 0);

    /* 再提出N is wrong for a rewind — the applicant did not resubmit, an approver
       sent it back. Name the destination instead. */
    const roundDivider = (round: number, key: string) => {
      const rewoundTo = rewindTargetOrder(sorted, round);
      const rewoundLabel = rewoundTo === null ? null
        : (sorted.find((s) => s.step_order === rewoundTo)?.label ?? `${ordinalOf(rewoundTo)}`);
      return (
      <div key={key} className="relative pl-6 my-3">
        <div className={`absolute -left-[1px] top-0 bottom-0 border-l-2 border-dashed ${
          round === 0 ? 'border-warmgray-300' : 'border-amber-400'
        }`} />
        <div className="flex items-center gap-2 -ml-4">
          <div className={`flex items-center gap-1.5 rounded-full px-3 py-1 z-10 relative shadow-sm border ${
            round === 0
              ? 'bg-white border-warmgray-300'
              : 'bg-amber-100 border-amber-300'
          }`}>
            {round > 0 && (
              <svg className="w-3 h-3 text-amber-700" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99" />
              </svg>
            )}
            <span className={`text-[11px] font-bold ${round === 0 ? 'text-warmgray-600' : 'text-amber-800'}`}>
              {round === 0 ? t('round_original')
               : rewoundLabel !== null
                 ? (lang === 'en' ? `Returned to ${rewoundLabel}` : `差し戻し（${rewoundLabel}へ）`)
                 : `${t('round_resubmit')}${round}`}
            </span>
          </div>
          {/* A rule across the full width, so the boundary reads as a break in the
              timeline rather than one more chip floating beside it. */}
          <div className={`flex-1 border-t-2 ${round === 0 ? 'border-warmgray-200' : 'border-amber-300'}`} />
        </div>
      </div>
      );
    };

    /* Header placement is decided by the pure helper at the top of this file, so the
       collapsed case is covered by a test rather than by reading the loop. */
    const orders  = sorted.map((s) => s.step_order);
    const headers = new Map(
      visibleRoundHeaders(orders, shouldCollapse ? visibleSet : null).map((h) => [h.index, h.round]),
    );
    /* The same headers as if nothing were collapsed. Paper shows every step, so it
       needs every round divider too — a printed timeline that jumps from 承認2 to a
       later round with no 差し戻し label reads as though the rounds were one run. */
    const headersAll = new Map(
      visibleRoundHeaders(orders, null).map((h) => [h.index, h.round]),
    );

    sorted.forEach((step, i) => {
      /* Collapsed steps are HIDDEN, not skipped. 「上に3件」 is a reasonable thing to
         show on a screen that can expand it and a hole in a document that cannot. */
      const offScreen = shouldCollapse && !visibleSet.has(i);
      const round = roundOf(step.step_order);

      if (headers.has(i)) {
        nodes.push(roundDivider(headers.get(i)!, `divider-${round}-${i}`));
      } else if (headersAll.has(i)) {
        nodes.push(
          <div key={`divider-print-${round}-${i}`} className="hidden print:block">
            {roundDivider(headersAll.get(i)!, `divider-print-inner-${round}-${i}`)}
          </div>,
        );
      }

      const node = renderStep(step, round < maxRound);
      nodes.push(offScreen
        ? <div key={`step-print-${step.stage}-${step.step_order}`} className="hidden print:block">{node}</div>
        : node);
    });

    if (shouldCollapse && hiddenBelow > 0) {
      nodes.push(
        <button key="expand-below" onClick={onToggle}
          className="no-print w-full text-left pl-6 py-1 text-[10px] font-semibold text-warmgray-400 hover:text-ringo-500 transition-colors">
          ▼ {lang === 'en' ? `Show ${hiddenBelow} more below` : `下に${hiddenBelow}件`}
        </button>
      );
    }

    if (!shouldCollapse && sorted.length > WINDOW * 2 + 1) {
      nodes.push(
        <button key="collapse" onClick={onToggle}
          className="no-print w-full text-left pl-6 py-1 text-[10px] font-semibold text-warmgray-400 hover:text-ringo-500 transition-colors">
          ▲ {lang === 'en' ? 'Collapse' : '折りたたむ'}
        </button>
      );
    }

    return nodes;
  };

  // Acknowledgment phase cards. 精算管理 = mustard (money desk), 確認必須 = amber
  // (circulation). Never collapsible: these phases are at most 3 steps.
  const ACK_CARD = {
    SETTLE_MGR: { label: t('phase_settle_mgr'), text: 'text-mustard-700', border: 'border-mustard-300' },
    CONFIRM:    { label: t('phase_confirm'),    text: 'text-amber-600',   border: 'border-amber-300' },
  } as const;
  const ackCard = (phase: keyof typeof ACK_CARD, list: Step[]) => list.length === 0 ? null : (
    <div className="card pt-6 pb-2">
      <p className={`text-[10px] font-bold uppercase tracking-widest ${ACK_CARD[phase].text} mb-4 ml-4`}>{ACK_CARD[phase].label}</p>
      <div className={`relative border-l-2 ${ACK_CARD[phase].border} ml-4 space-y-8 pb-4`}>
        {/* Explicit arrow, not `map(renderStep)` — map hands the index as the second
            argument, which would arrive as `stale` and dim every ack but the first. */}
        {list.map((s) => renderStep(s))}
      </div>
    </div>
  );

  // ── RETURNED: detect which phase was returned ────────────────────────────────
  /* The editor (with 「修正して再提出」) is the APPLICANT's screen only. Everyone else who can
     read a returned application — the approver who returned it, earlier approvers, admins,
     全社閲覧 — gets the normal read-only page below (timeline + 差し戻し comment). They used
     to get this editor too, and pressing 再提出 failed: the server only lets the applicant
     resubmit. */
  if (app.status === 'RETURNED' && isOwner) {
    // Settlement return: there are SETTLEMENT-stage steps with status = RETURNED
    const isSettlementReturned = settleStageSteps.some((s) => s.status === 'RETURNED');

    // Find the specific returned step (most recent) for the return-reason banner
    const allSteps = isSettlementReturned ? settleStageSteps : ringiSteps;
    const returnedStep = [...allSteps]
      .sort((a, b) => b.step_order - a.step_order)
      .find((s) => s.status === 'RETURNED');

    const onResubmitSuccess = () => {
      queryClient.invalidateQueries({ queryKey: ['application', id] });
      navigate('/history');
    };

    return (
      <Layout title={app.template_name}>
        {(() => {
          const top = (
            <>
              {backButton}
            {/* Phase indicator */}
            {isSettlementReturned && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-teal-50/80 border border-teal-200/60 text-teal-700 text-xs font-semibold">
                <span>💴</span>
                {t('phase_settlement')} — {t('returned_reason_title')}
              </div>
            )}

            {/* Return reason banner */}
            {returnedStep && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50/80 px-5 py-4 space-y-2">
                <div className="flex items-center gap-2">
                  <svg className="w-4 h-4 text-amber-600 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z" />
                  </svg>
                  <p className="text-sm font-bold text-amber-800">{t('returned_reason_title')}</p>
                  {returnedStep.approver_name && (
                    <span className="ml-auto text-[11px] text-amber-600 font-medium">{t('returned_by')}: {returnedStep.approver_name}</span>
                  )}
                </div>
                {returnedStep.comment ? (
                  <div className="pl-6 min-w-0 overflow-hidden">
                    <CollapsibleComment
                      text={returnedStep.comment}
                      className="text-sm text-amber-900 font-medium leading-relaxed"
                    />
                  </div>
                ) : (
                  <p className="text-xs text-amber-600 pl-6">{t('not_entered')}</p>
                )}
                <p className="text-xs text-amber-600 pl-6">{t('returned_edit_hint')}</p>
              </div>
            )}

            </>
          );
          const history = (
            <>
            <p className="section-title ml-2">{t('detail_timeline')}</p>

            <div className="card pt-6 pb-2">
              {app.has_settlement && (
                <p className="text-[10px] font-bold uppercase tracking-widest text-ringo-400 mb-4 ml-4">{t('phase_ringi')}</p>
              )}
              <div className="relative border-l-2 border-ringo-200 ml-4 space-y-8 pb-4">
                {renderStepsWithDividers(ringiSteps, expandedRingi, () => setExpandedRingi(e => !e))}
              </div>
            </div>

            {settleSteps.length > 0 && (
              <div className="card pt-6 pb-2">
                <p className="text-[10px] font-bold uppercase tracking-widest text-teal-500 mb-4 ml-4">{t('phase_settlement')}</p>
                <div className="relative border-l-2 border-teal-200 ml-4 space-y-8 pb-4">
                  {renderStepsWithDividers(settleSteps, expandedSettle, () => setExpandedSettle(e => !e))}
                </div>
              </div>
            )}
            {ackCard('SETTLE_MGR', mgrSteps)}
            {ackCard('CONFIRM', ackSteps)}
            </>
          );
          return isSettlementReturned
            ? <SettlementReturnEditor app={app} onSuccess={onResubmitSuccess} top={top} asideExtra={history} />
            : <DraftEditor app={app} mode="resubmit" onSuccess={onResubmitSuccess} top={top} asideExtra={history} />;
        })()}
      </Layout>
    );
  }

  /* 操作 menu items, in reading order: everyday → 精算 → destructive (red, last). */
  const en = lang === 'en';
  const headerActions: ActionMenuItem[] = [
    ...(app.status !== 'COMPLETED' && app.template_code ? [{
      icon: 'copy' as const, label: en ? 'Copy as new' : 'コピーして作成',
      hint: en ? 'Start a new application with this content' : 'この内容で新しい申請を作成します',
      onClick: () => navigate(`/applications/new/${app.template_code}?copyFrom=${app.id}`),
    }] : []),
    /* No gating: this page is already behind assertCanReadApp and a print shows nothing the
       reader cannot see. window.print() — the browser holds the session and Japanese fonts. */
    /* 添付ファイル一括ダウンロード — every file of this application in one ZIP (申請/ 精算/
       folders). Whoever can read the application may download its files. */
    ...((app.files?.length ?? 0) > 0 ? [{
      icon: 'download' as const,
      label: en ? `Download all attachments (${app.files!.length})` : `添付ファイルを一括ダウンロード（${app.files!.length}件）`,
      hint: en ? 'One ZIP with every file' : 'すべてのファイルをZIPでまとめて保存します',
      onClick: async () => {
        const err = await downloadAllAsZip(app.id);
        if (err) showToast(err, 'error');
      },
    }] : []),
    {
      icon: 'download' as const, label: en ? 'Save as PDF' : 'PDFで保存',
      hint: en ? 'Print or save this application' : '印刷・PDFで保存します',
      onClick: () => window.print(),
    },
    ...(app.actions?.withdraw_settlement ? [{
      icon: 'arrow-back' as const, label: en ? 'Withdraw settlement' : '精算を取り消す', divider: true,
      hint: en ? 'Back to unsettled — you can settle again' : '未精算に戻ります（再度精算できます）',
      onClick: () => setSettleEnd('withdraw'),
    }] : []),
    ...(app.actions?.close_unsettled ? [{
      icon: 'ban' as const, label: en ? 'Complete without settlement' : '精算せずに完了', danger: true, divider: true,
      hint: en ? 'It can never be settled afterwards' : '今後この申請は精算できません',
      onClick: () => setSettleEnd('close'),
    }] : []),
    ...(isOwner && canCancel(app) ? [{
      icon: 'trash' as const, label: en ? 'Cancel application' : '申請を取り消す', danger: true,
      divider: !app.actions?.close_unsettled,
      hint: en ? 'Withdraw a request that is not yet approved' : '承認前の申請を取り下げます',
      onClick: () => setConfirmCancel(true),
    }] : []),
  ];

  return (
    <Layout title={t('title_history')}>
      <ReceiptNumberContext.Provider value={receiptNos}>
      {/* PDFで保存 — paper gets its own document (components/print/ApplicationPrint);
          the whole screen UI below is hidden in print, so the two layouts never fight. */}
      <ApplicationPrint app={app} statusLabel={t(statusLabelKey(app.status, app.settlement_waived_at) as never)} printedAt={printedAt} lang={lang} />
      <div className="print:hidden">
      {approvalToast && <Toast {...approvalToast} onDismiss={dismissApprovalToast} />}
      {/* Stays on this page after confirming: the record is still readable by its applicant,
          and re-rendering it with the 取り消し banner IS the confirmation that it worked. */}
      <CancelApplicationDialog
        applicationId={app.id}
        isOpen={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        showToast={showToast}
      />
      <SettlementEndDialog
        applicationId={app.id}
        mode={settleEnd}
        onClose={() => setSettleEnd(null)}
        showToast={showToast}
      />
      <button
        onClick={goBack}
        className="no-print flex items-center gap-1.5 text-sm font-semibold text-warmgray-500 hover:text-warmgray-800 transition-colors mb-4"
      >
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5L3 12m0 0l7.5-7.5M3 12h18" />
        </svg>
        {back.label}
      </button>

      {/* 重複チェック — the same list the applicant saw at submit, so an approver can
          tell whether a clash was considered rather than missed. Deliberately NOT
          no-print: a printed record should carry the warning it was approved under.
          The applicant's reason renders only alongside a live overlap — it is stored at
          submit time while the overlap is recomputed on every read, so once the other
          application is cancelled the note would otherwise sit there explaining a clash
          that no longer exists. */}
      {(app.duplicates?.length ?? 0) > 0 && (
        <div className="card mb-4 border border-amber-300 bg-amber-50/70 space-y-2">
          <p className="flex items-center gap-1.5 text-sm font-bold text-amber-900">
            <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-2.994-1.5-3.86 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
            </svg>
            {lang === 'en' ? 'Another application covers the same date'
                           : '同じ日付の申請があります'}
          </p>
          <DuplicateList hits={app.duplicates ?? []} />
          {app.duplicate_note && (
            <div className="rounded-lg bg-white/70 border border-amber-200 px-2.5 py-2">
              <p className="text-[10px] font-bold uppercase tracking-widest text-amber-700 mb-0.5">
                {lang === 'en' ? 'Applicant’s reason' : '申請者の理由'}
              </p>
              <p className="text-xs text-warmgray-800 whitespace-pre-wrap break-words">
                {app.duplicate_note}
              </p>
            </div>
          )}
        </div>
      )}

      <div className="max-w-[1800px] mx-auto grid grid-cols-1 lg:grid-cols-3 print:grid-cols-1 gap-6 animate-fade-up">

        {/* Left: main content */}
        <div className="lg:col-span-2 space-y-6">

          {app.status === 'CANCELLED' && (
            <div className="card border border-warmgray-300/70 bg-warmgray-50/70 flex items-start gap-3">
              <span className="text-xl shrink-0">🚫</span>
              <div className="min-w-0">
                <p className="text-sm font-bold text-warmgray-800">
                  {lang === 'en' ? 'This application was cancelled' : 'この申請は取り消されました'}
                </p>
                <p className="text-xs text-warmgray-500 mt-1 leading-relaxed">
                  {lang === 'en'
                    ? (isAdminViewer
                        ? 'Visible to you as an administrator and to the applicant only — approvers see nothing but a cancellation notice. It is permanently deleted 30 days after cancellation; only an audit record remains.'
                        : 'Visible to you and to administrators only — approvers see nothing but a cancellation notice. It is permanently deleted 30 days after cancellation; only an audit record remains.')
                    : (isAdminViewer
                        ? 'この内容は管理者と申請者のみが閲覧できます（承認者には取り消しの表示のみ）。取り消しから30日後に完全に削除され、監査ログの記録のみが残ります。'
                        : 'この内容はご本人と管理者のみが閲覧できます（承認者には取り消しの表示のみ）。取り消しから30日後に完全に削除され、監査ログの記録のみが残ります。')}
                </p>
              </div>
            </div>
          )}

          {/* RINGI application data */}
          <div className="card space-y-6">
            <div className="border-b border-white/40 pb-5 space-y-3">
              {/* Top row: status/pattern/copy — applicant + template name pill.
                  flex-wrap lets the right cluster drop to its own line only when
                  it can't fit; on a roomy screen it stays a single tidy row. */}
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-x-3 gap-y-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={badgeClass(app.status)}>
                    {t(statusLabelKey(app.status, app.settlement_waived_at) as never)}
                  </span>
                  <PatternBadge patternId={app.pattern_id} size="sm" />
                  {/* ── Header actions: ONE primary button (the viewer's next step) + 操作 menu.
                      Every other action — everyday and destructive alike — lives in the menu,
                      each with an icon and a line saying what it does, destructive ones last
                      and red (components/common/ActionMenu). A future action is one more
                      `headerActions` entry, never another button in this row. Visibility comes
                      from the server's app.actions (backend services/settlementLifecycle.ts). */}
                  {app.status === 'APPROVED' && app.settlement_schema && !hasSettlementData && (
                    <button
                      onClick={() => navigate(`/applications/${app.id}/settlement`)}
                      className="no-print flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-600 text-white hover:bg-teal-700 transition-colors text-xs font-semibold shadow-sm"
                    >
                      <Icon name="wallet" className="w-3.5 h-3.5" />
                      {t('detail_create_settle')}
                    </button>
                  )}
                  <ActionMenu label={lang === 'en' ? 'Actions' : '操作'} title={lang === 'en' ? 'More actions' : 'その他の操作'} items={headerActions} />
                </div>
                <div className="flex items-center gap-2.5 min-w-0">
                  <UserAvatar name={app.applicant_name} avatarUrl={app.applicant_avatar} size={9} />
                  <div className="text-right min-w-0">
                    <p className="text-[10px] uppercase tracking-widest text-warmgray-400 mb-0.5">{t('detail_applicant_lbl')}</p>
                    <p className="font-bold text-warmgray-800 text-sm truncate max-w-[130px]" title={app.applicant_name}>{app.applicant_name}</p>
                  </div>
                  <span
                    className="px-2.5 py-1 rounded-lg bg-sky-50 border border-sky-200/70 text-sky-700 text-xs font-semibold truncate max-w-[40vw] sm:max-w-[180px] shrink-0"
                    title={app.template_name}
                  >
                    {app.template_name}
                  </span>
                </div>
              </div>

              {/* 未精算のまま完了 (migration 144) — say it plainly to everyone who opens it,
                  approvers and 精算管理 included: no money moved, and it cannot be settled. */}
              {app.settlement_waived_at && (
                <div className="rounded-xl border border-warmgray-200 bg-warmgray-50/80 px-4 py-3 text-sm text-warmgray-700">
                  <p className="font-bold">
                    {lang === 'en' ? 'Completed without settlement' : '精算せずに完了しました'}
                  </p>
                  <p className="text-xs text-warmgray-500 mt-0.5">
                    {new Date(app.settlement_waived_at).toLocaleDateString(dateLocale)}
                    {app.settlement_waived_by_name ? ` · ${app.settlement_waived_by_name}` : ''}
                    {lang === 'en' ? ' — this application can no longer be settled.' : ' — この申請は今後精算できません。'}
                  </p>
                  {app.settlement_waive_reason && (
                    <p className="text-xs mt-1">
                      {lang === 'en' ? 'Reason: ' : '理由：'}{app.settlement_waive_reason}
                    </p>
                  )}
                </div>
              )}

              {/* 件名 (subject) — the hero of the header */}
              <div className="rounded-xl border border-amber-200/60 bg-amber-50/60 px-4 py-3">
                <p className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400 mb-0.5">
                  {lang === 'en' ? 'Subject' : '件名'}
                </p>
                <p className="text-lg font-bold text-warmgray-800 break-words leading-snug">
                  {extractSubject(app) ?? '—'}
                </p>
              </div>

              {/* Application number + submitted date */}
              <div className="flex items-center gap-3 text-xs font-medium text-warmgray-500">
                <span className="font-mono">{app.application_number ?? t('detail_no_number')}</span>
                <span>•</span>
                <span>{t('detail_submitted_lbl')}: {new Date(app.created_at).toLocaleDateString(dateLocale)}</span>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-4">
                {/* One tab is not a tab: before 精算 exists this is the plain 申請内容
                    heading it has always been. */}
                {showPhaseTabs ? (
                  <PhaseTabs value={activePhase} onChange={setPhase}
                    ringiLabel={t('detail_content')} settlementLabel={t('detail_settle_data_title')} />
                ) : (
                  <p className="section-title mb-0">{t('detail_content')}</p>
                )}
                {/* Custom-rendered forms (custom/registry) own their whole layout, so the switch
                    would promise something it cannot deliver — not offered there.
                    One 表示形式 for both panes: they must never disagree about how a field reads. */}
                {tableViewAvailable && (activePhase === 'settlement' || !customDetail?.Form) && (
                  <div className="no-print">
                    <ViewModeToggle mode={viewMode} onChange={setViewMode} />
                  </div>
                )}
              </div>
              {/* BOTH panes are mounted and CSS picks one. Paper has no tabs: a printed
                  申請書 that silently contains only whichever tab happened to be open is
                  the wrong document, and which one it was is invisible once printed.
                  Each pane carries its own print-only heading, since the tab bar that
                  labelled them is no-print. */}
              <div className="animate-fade-up">
                <div className={activePhase === 'ringi' ? '' : 'hidden print:block'}>
                  {showPhaseTabs && (
                    <p className="hidden print:block section-title">{t('detail_content')}</p>
                  )}
                  {customDetail?.Form ? (
                    <customDetail.Detail
                      formData={app.form_data}
                      dailyAllowanceRate={app.applicant_daily_rate}
                      schema={app.schema_definition ?? undefined}
                    />
                  ) : (
                    <>
                      <FormDataViewer app={app} view={viewMode} />
                      {/* A hosted custom body (外出届) reads below its header fields. */}
                      {customDetail?.Body && <div className="mt-4"><customDetail.Detail formData={app.form_data} phase="ringi" applicationId={app.id} /></div>}
                    </>
                  )}
                </div>
                {showPhaseTabs && app.settlement_schema && (
                  <div className={activePhase === 'settlement' ? '' : 'hidden print:block print:mt-8'}>
                    <p className="hidden print:block section-title">{t('detail_settle_data_title')}</p>
                    <SettlementDataViewer
                      app={app} t={t} view={viewMode}
                      diffOnly={diffOnly} onDiffOnly={setDiffOnly}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Approval action panel — shown when current user is pending approver */}
          {/* The approval panel is an instrument, not a record: text inputs, a date
              picker and three irreversible buttons. On paper it is at best noise and at
              worst reads as though the document carries an unfilled approval form. */}
          {app.can_approve && (
            <div className="no-print card border border-amber-200/70 bg-amber-50/40 space-y-4 animate-fade-up">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-full bg-amber-500 text-white flex items-center justify-center text-xs font-bold shrink-0">✓</span>
                <p className="font-bold text-amber-900 text-sm">
                  {isConfirmStep
                    ? (lang === 'en' ? 'Your confirmation is required' : 'あなたの確認が必要です')
                    : (lang === 'en' ? 'Your approval is required' : 'あなたの承認が必要です')}
                </p>
              </div>
              {/* KOT 勤怠 — evidence from a system the applicant cannot edit. Read-only
                  information, so it sits here with the other context and deliberately
                  NOT in the irreversible-action button row below. Renders nothing at
                  all when KOT_ACCESS_TOKEN is unset. */}
              <KotAttendance applicationId={app.id} />

              {/* 振込予定日・金額調整 — only on the step an admin designated, and BOTH
                  OPTIONAL. The step offers them; it does not demand them. Leaving the
                  date blank approves normally and 経理 fills it in on the 精算管理 page,
                  which is what every settlement did before this feature existed. */}
              {needsPayment && (
                <div className="rounded-xl border border-teal-200/80 bg-teal-50/50 p-3 space-y-3">
                  <div className="space-y-1.5">
                    <p className="text-xs font-semibold text-teal-900">
                      {lang === 'en' ? 'Scheduled transfer date (optional)' : '振込予定日（任意）'}
                    </p>
                    <CalendarPicker value={transferDate} onChange={setTransferDate} />
                    {/* Back-dating a transfer is legitimate — a typo is not. A warning,
                        not a block. */}
                    {transferDate && transferDate < new Date().toISOString().slice(0, 10) && (
                      <p className="text-[11px] text-mustard-700">
                        {lang === 'en'
                          ? 'This date is in the past — check it is intended.'
                          : '過去の日付です。ご確認ください。'}
                      </p>
                    )}
                    <p className="text-[11px] text-warmgray-500">
                      {lang === 'en'
                        ? 'Optional — leave blank and accounting will set it. Settlements sharing a date are closed together.'
                        : '空欄のまま承認しても構いません（経理が入力します）。同じ振込予定日の精算はまとめて確定されます。'}
                    </p>
                  </div>

                  {/* 金額調整 is optional, so it stays collapsed — the common case is
                      "the amount is right", and that should remain one click. */}
                  {!showAdjust ? (
                    <button
                      type="button"
                      onClick={() => setShowAdjust(true)}
                      className="text-xs font-semibold text-teal-700 hover:text-teal-900 underline"
                    >
                      {lang === 'en' ? 'Adjust the amount' : '金額を調整する'}
                    </button>
                  ) : (
                    <div className="space-y-2 pt-2 border-t border-teal-200/70">
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-semibold text-teal-900">
                          {lang === 'en' ? 'Adjusted amount' : '調整後の金額'}
                        </p>
                        <button
                          type="button"
                          onClick={() => { setShowAdjust(false); setAdjustAmount(''); setAdjustReason(''); }}
                          className="text-[11px] text-warmgray-400 hover:text-warmgray-700"
                        >
                          {lang === 'en' ? 'Cancel' : 'やめる'}
                        </button>
                      </div>
                      <input
                        inputMode={numericInputMode()}
                        value={adjustAmount}
                        onChange={(e) => setAdjustAmount(e.target.value.replace(/[^\d.]/g, ''))}
                        className="input w-full text-sm text-right tabular-nums"
                        placeholder={lang === 'en' ? 'Amount in yen' : '金額（円）'}
                      />
                      <input
                        value={adjustReason}
                        onChange={(e) => setAdjustReason(e.target.value)}
                        className="input w-full text-sm"
                        placeholder={lang === 'en' ? 'Reason (required)' : '調整理由（必須）'}
                      />
                      {/* The same rule the server enforces, said before the request is
                          made rather than after it is refused. */}
                      {adjustAmount.trim() !== '' && !adjustReason.trim() && (
                        <p className="text-[11px] text-red-600">
                          {lang === 'en' ? 'A reason is required to change the amount.'
                                         : '金額を変更するには理由が必要です。'}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Comment box is ALWAYS visible, so 承認 is one click.
                  It used to appear only after picking an action, which made the common
                  case — approve with no comment — cost two clicks and hid the field that
                  差し戻し and 却下 require. */}
              <div className="space-y-2">
                <p className="text-xs font-semibold text-warmgray-600">
                  {isConfirmStep
                    ? (lang === 'en' ? 'Comment (optional)' : 'コメント（任意）')
                    : (lang === 'en'
                        ? 'Comment (required to return or reject)'
                        : 'コメント（差し戻し・却下の場合は必須）')}
                </p>
                <textarea
                  value={approvalComment}
                  onChange={(e) => setApprovalComment(e.target.value)}
                  rows={3}
                  className="input w-full resize-none text-sm"
                  placeholder={lang === 'en' ? 'Add a comment…' : 'コメントを入力…'}
                />
              </div>

              {/* 確認 steps are acknowledge-only — the API refuses 差し戻し/却下 on them,
                  so offer 確認する alone instead of buttons that always error. */}
              <div className="flex flex-wrap gap-2">
                {isConfirmStep ? (
                  <button
                    onClick={() => submitApproval('approve')}
                    disabled={isMutating}
                    className="btn-confirm text-sm disabled:opacity-50"
                  >
                    {isMutating ? '…' : `✓ ${lang === 'en' ? 'Confirm' : '確認する'}`}
                  </button>
                ) : (
                  <>
                    {/* 承認 submits immediately: it is the non-destructive action, and a
                        confirm step on the happy path is the one everybody clicks through
                        without reading. */}
                    <button
                      onClick={() => submitApproval('approve')}
                      /* The ONLY remaining block is the server's one surviving 422: an
                         amount change with no reason. A missing 振込予定日 is fine. */
                      disabled={isMutating
                        || (needsPayment && showAdjust && adjustAmount.trim() !== '' && !adjustReason.trim())}
                      title={needsPayment && showAdjust && adjustAmount.trim() !== '' && !adjustReason.trim()
                        ? (lang === 'en' ? 'A reason is required to change the amount'
                                         : '金額を変更するには理由が必要です')
                        : undefined}
                      className="btn bg-emerald-600 text-white hover:bg-emerald-700 text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isMutating ? '…' : `✓ ${lang === 'en' ? 'Approve' : '承認'}`}
                    </button>
                    {/* 差し戻し / 却下 go through a dialog — the last stop before the
                        applicant is notified. Disabled until a reason is given, since the
                        API rejects both without one. */}
                    <button
                      onClick={() => {
                        /* 承認1 has nobody in front of them, so the applicant is the only
                           destination — a one-option dropdown is a click that asks
                           nothing. Skip straight to the confirmation. */
                        const only = returnTargets.length === 0;
                        setReturnTo(only ? 'APPLICANT' : '');
                        setReturnStage(only ? 'confirm' : 'pick');
                        setPendingAction('return');
                      }}
                      disabled={isMutating || !approvalComment.trim()}
                      className="btn-mustard text-sm disabled:opacity-50"
                      title={!approvalComment.trim()
                        ? (lang === 'en' ? 'A reason is required' : '理由の入力が必要です')
                        : undefined}
                    >
                      ↩ {lang === 'en' ? 'Return' : '差し戻し'}
                    </button>
                    <button
                      onClick={() => setPendingAction('reject')}
                      disabled={isMutating || !approvalComment.trim()}
                      className="btn bg-red-600 text-white hover:bg-red-700 text-sm disabled:opacity-50"
                      title={!approvalComment.trim()
                        ? (lang === 'en' ? 'A reason is required' : '理由の入力が必要です') : undefined}
                    >
                      ✕ {lang === 'en' ? 'Reject' : '却下'}
                    </button>
                  </>
                )}
              </div>

              {/* STEP 1 — where does it go? Separate from the confirmation below
                  because that confirmation has to name the destination, and it cannot
                  do that until one has been chosen. */}
              <ConfirmDialog
                isOpen={pendingAction === 'return' && returnStage === 'pick'}
                title={lang === 'en' ? 'Where should this go back to?' : '差し戻し先を選択'}
                message={lang === 'en'
                  ? 'The applicant can edit and resubmit. An approver re-decides only — everything after them approves again.'
                  : '申請者に戻すと修正して再提出できます。承認者に戻す場合は再判断のみで、それ以降の承認はやり直しになります。'}
                confirmLabel={lang === 'en' ? 'Next' : '次へ'}
                confirmClass="btn-mustard"
                confirmDisabled={returnTo === ''}
                onConfirm={() => setReturnStage('confirm')}
                onCancel={() => { setPendingAction(null); setReturnStage('pick'); }}
              >
                <CustomSelect
                  value={returnTo}
                  onChange={setReturnTo}
                  placeholder={lang === 'en' ? 'Choose a destination…' : '差し戻し先を選択…'}
                  options={[
                    { value: 'APPLICANT', tone: 'ringo',
                      label: `${app.applicant_name}${lang === 'en' ? ' (applicant)' : '（申請者）'}` },
                    /* Earlier approvers of THIS round only — the same whitelist the
                       server re-checks. */
                    ...returnTargets.map((st) => ({
                      value: String(st.step_order),
                      tone: 'mustard' as const,
                      label: `${ordinalOf(st.step_order)}. ${st.label}${st.approver_name ? ` — ${st.approver_name}` : ''}`,
                    })),
                  ]}
                />
              </ConfirmDialog>

              {/* STEP 2 — the last stop before anyone is notified. */}
              <ConfirmDialog
                isOpen={pendingAction === 'reject' || (pendingAction === 'return' && returnStage === 'confirm')}
                title={pendingAction === 'reject'
                  ? (lang === 'en' ? 'Reject this application' : '申請を却下します')
                  : (lang === 'en' ? 'Return this application' : '申請を差し戻します')}
                message={pendingAction === 'reject'
                  ? (lang === 'en'
                      ? 'The applicant is notified and the application is closed. This cannot be undone.'
                      : '申請者に通知され、申請は終了します。この操作は取り消せません。')
                  : returnTo === 'APPLICANT' || returnTo === ''
                    ? (lang === 'en'
                        ? 'The applicant is notified and can edit and resubmit.'
                        : '申請者に通知され、修正して再提出できます。')
                    : (() => {
                        /* Say the destination out loud. This is the one screen where a
                           mis-click is expensive: it sends the route backwards and makes
                           everyone after the target approve again. */
                        const st = returnTargets.find((x) => String(x.step_order) === returnTo);
                        const who = `${st ? ordinalOf(st.step_order) : ''}. ${st?.label ?? ''}${st?.approver_name ? `（${st.approver_name}）` : ''}`;
                        return lang === 'en'
                          ? `Returned to ${who}. They and the applicant are notified, and every step after it approves again.`
                          : `${who} に差し戻します。差し戻し先と申請者に通知され、それ以降の承認はやり直しになります。`;
                      })()}
                confirmLabel={pendingAction === 'reject'
                  ? (lang === 'en' ? '✕ Reject' : '✕ 却下する')
                  : (lang === 'en' ? '↩ Return' : '↩ 差し戻す')}
                confirmClass={pendingAction === 'reject'
                  ? 'btn bg-red-600 text-white hover:bg-red-700'
                  : 'btn-mustard'}
                onConfirm={() => { const a = pendingAction; setPendingAction(null); setReturnStage('pick'); if (a) submitApproval(a); }}
                /* Back to the panel, not back to the picker: the chosen destination is
                   kept in state, so reopening 差し戻し resumes where it left off. */
                onCancel={() => { setPendingAction(null); setReturnStage('pick'); }}
              />
            </div>
          )}

          {/* 精算内容 is no longer a card of its own — it is the second tab above, so the
              approval panel sits AFTER both panes instead of between them. */}
        </div>

        {/* Right: timeline */}
        <div className="space-y-4">
          <p className="section-title ml-2">{t('detail_timeline')}</p>

          {/* A rewind keeps the application PENDING_*, so the big RETURNED banner above
              never fires for one. Everyone who opens the page — the applicant included —
              would otherwise see the route silently sitting on an earlier step. */}
          {rewindNotice && (
            <div className="card border border-amber-300 bg-amber-50/70 space-y-1.5">
              <p className="text-sm font-bold text-amber-900">
                ↩ {lang === 'en'
                  ? `${rewindNotice.by} returned this to ${rewindNotice.ordinal}. ${rewindNotice.label}`
                  : `${rewindNotice.by} が ${rewindNotice.ordinal}. ${rewindNotice.label} に差し戻しました`}
              </p>
              {rewindNotice.comment && (
                <div className="text-xs text-amber-800">
                  <span className="font-bold">{t('detail_comment')}:</span>
                  <CollapsibleComment text={rewindNotice.comment} className="mt-0.5" />
                </div>
              )}
            </div>
          )}

          {/* RINGI steps — hidden for pattern_id=2 (direct settlement, no ringi phase) */}
          {ringiSteps.length > 0 && (
            <div className="card pt-6 pb-2">
              {app.has_settlement && (
                <p className="text-[10px] font-bold uppercase tracking-widest text-ringo-400 mb-4 ml-4">{t('phase_ringi')}</p>
              )}
              <div className="relative border-l-2 border-ringo-200 ml-4 space-y-8 pb-4">
                {renderStepsWithDividers(ringiSteps, expandedRingi, () => setExpandedRingi(e => !e))}
              </div>
            </div>
          )}

          {/* SETTLEMENT steps (only shown if they exist) */}
          {settleSteps.length > 0 && (
            <div className="card pt-6 pb-2">
              <p className="text-[10px] font-bold uppercase tracking-widest text-teal-500 mb-4 ml-4">{t('phase_settlement')}</p>
              <div className="relative border-l-2 border-teal-200 ml-4 space-y-8 pb-4">
                {renderStepsWithDividers(settleSteps, expandedSettle, () => setExpandedSettle(e => !e))}
              </div>
            </div>
          )}

          {ackCard('SETTLE_MGR', mgrSteps)}
          {ackCard('CONFIRM', ackSteps)}

          {/* Fallback: transportation apps with no steps yet (auto-approved edge case) */}
          {live.length === 0 && (
            <div className="card pt-6 pb-2">
              <div className="relative border-l-2 border-warmgray-200 ml-4 pb-4 text-sm text-warmgray-400">
                {lang === 'ja' ? 'ステップなし（自動承認）' : 'No steps (auto-approved)'}
              </div>
            </div>
          )}
        </div>

      </div>
      </div>
      </ReceiptNumberContext.Provider>
    </Layout>
  );
}
