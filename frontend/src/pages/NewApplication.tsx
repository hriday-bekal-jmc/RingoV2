import { useState, useEffect, useMemo } from 'react';
import { useParams, useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient from '../services/apiClient';
import Layout from '../components/common/Layout';
import DynamicForm from '../components/forms/DynamicForm';
import TransportationForm from '../components/forms/TransportationForm';
import type { TransportFormData } from '../components/forms/TransportationForm';
import { useLang } from '../context/LanguageContext';
import CustomSelect from '../components/forms/CustomSelect';
import RouteTimeline from '../components/common/RouteTimeline';
import Toast, { useToast } from '../components/common/Toast';
import { useDelayedLoading } from '../hooks/useDelayedLoading';
import { sanitizeCopiedFormData, sanitizeCopiedTransportData } from '../utils/copyApplication';
import ConfirmDialog from '../components/common/ConfirmDialog';
import DuplicateList, { type DuplicateHit } from '../components/common/DuplicateList';

interface RouteStep {
  step_order: number;
  label: string;
  action_type: string;
  approver_name?: string;
  approver_role?: string;
  stage?: string;
}

interface ApprovalRoute {
  id: string;
  name: string;
  is_default: boolean;
  steps: RouteStep[];
}

interface RoutePreview {
  routes: ApprovalRoute[];
  all_patterns: { id: string; name: string; is_default: boolean }[];
  department_has_route: boolean;
  unassigned_slots?: { slot_code: string; label: string; slot_type: string }[];
  /** An AMOUNT condition exists that this response could not decide yet. */
  amount_dependent?: boolean;
}

// RoutePreviewCard and ChevronRight replaced by RouteTimeline component

// ── Main page ─────────────────────────────────────────────────────────────────

export default function NewApplication() {
  const { templateCode } = useParams<{ templateCode: string }>();
  const [searchParams] = useSearchParams();
  const copyFromId = searchParams.get('copyFrom');
  const navigate = useNavigate();
  /* navigate(-1) is a dead button when there is no previous entry — a pasted URL, a
     link from a notification mail, or a hard refresh. React Router marks that first
     entry with key 'default'; fall back rather than silently doing nothing. */
  const location = useLocation();
  const goBack = () => {
    if (location.key !== 'default') navigate(-1);
    else navigate('/dashboard');
  };
  const queryClient = useQueryClient();
  const { t, lang } = useLang();
  const { toast, show: showToast, dismiss } = useToast();
  const [selectedPatternId, setSelectedPatternId] = useState<string>('');
  const [routeExpanded, setRouteExpanded] = useState(true);
  /* 重複チェック — the pending submission, held while the applicant reads the warning.
     Null means "nothing to ask about"; the dialog is open exactly when this is set. */
  const [dupWarn, setDupWarn] = useState<{ payload: any; hits: DuplicateHit[] } | null>(null);
  const [dupNote, setDupNote] = useState('');

  const { data: template, isLoading: templateLoading, isError: templateError } = useQuery({
    queryKey: ['template', templateCode],
    queryFn: async () => {
      const res = await apiClient.get(`/templates/${templateCode}`);
      return res.data;
    },
    enabled: !!templateCode,
    // SSE TEMPLATE_UPDATED event invalidates this immediately when admin edits.
    // 5min staleTime = safety net for tab re-focuses between edits.
    staleTime: 5 * 60_000,
    gcTime:    30 * 60_000,
  });

  const showTemplateLoader = useDelayedLoading(templateLoading);

  // "Copy as new" — source application, reused via the same authz-gated
  // detail endpoint. Sanitized against the CURRENT schema below (never the
  // source's own — fields removed since then are simply dropped).
  const { data: copySource, isLoading: copySourceLoading } = useQuery({
    queryKey: ['application', copyFromId],
    queryFn: async () => (await apiClient.get(`/applications/${copyFromId}`)).data,
    enabled: !!copyFromId,
    staleTime: 60_000,
  });

  // Matches DynamicForm's own activeSchema selection (isSettlementPhase below)
  // so copied field names line up with what actually renders.
  const copyInitialValues = useMemo(() => {
    if (!copySource || !template || template.component_type === 'transportation') return undefined;
    const schema = template.pattern_id === 2 ? template.settlement_schema : template.schema_definition;
    return sanitizeCopiedFormData(schema?.fields ?? [], copySource.form_data ?? {});
  }, [copySource, template]);

  const copyTransportDefaults = useMemo((): Partial<TransportFormData> | undefined => {
    if (!copySource || !template || template.component_type !== 'transportation') return undefined;
    const entryFields = (template.schema_definition?.fields ?? []).filter((f: { entry_field?: boolean }) => f.entry_field);
    return sanitizeCopiedTransportData((copySource.form_data ?? {}) as TransportFormData, entryFields);
  }, [copySource, template]);

  // Transportation's defaultValues is read once at mount (no reactive reset like
  // DynamicForm's initialValues) — hold rendering until the copy source is ready.
  const waitingForCopySource = !!copyFromId && copySourceLoading;

  // Reset selected pattern when template changes
  useEffect(() => { setSelectedPatternId(''); }, [template?.id]);

  /* The headline amount as typed, debounced by DynamicForm. Feeds the route preview so
     AMOUNT conditions resolve live — 「1万円未満なら5以降不要」 greys out 承認5-6 while
     the figure is being entered instead of after submitting. */
  const [routeAmount, setRouteAmount] = useState<number | null>(null);

  /* Keyed and addressed by CODE, not id. The code is in the URL from the first render,
     so this no longer waits for GET /templates/:code to come back — both requests leave
     together instead of one after the other. That round trip was most of the delay
     before the 承認ルート card could draw anything. */
  const { data: routePreview, isLoading: routeLoading } = useQuery<RoutePreview>({
    queryKey: ['route-preview', templateCode, selectedPatternId, routeAmount],
    queryFn: async (): Promise<RoutePreview> => {
      const url = `/applications/route-preview?template_code=${encodeURIComponent(templateCode!)}`
        + (selectedPatternId ? `&pattern_id=${selectedPatternId}` : '')
        + (routeAmount != null ? `&amount=${routeAmount}` : '');
      return (await apiClient.get(url)).data as RoutePreview;
    },
    enabled: !!templateCode,
    staleTime: 0,
    /* Hold the route already on screen while the new one loads. Without this the
       timeline unmounts on every amount change and the card collapses to a loader,
       which reads as the page glitching under the cursor. */
    placeholderData: (prev) => prev,
  });

  // Set default pattern on first load (only when selectedPatternId is still empty)
  useEffect(() => {
    if (!routePreview || selectedPatternId) return;
    const def = routePreview.all_patterns?.find(p => p.is_default) ?? routePreview.all_patterns?.[0];
    if (def) setSelectedPatternId(def.id);
  }, [routePreview, selectedPatternId]);

  const selectedRoute = routePreview?.routes[0];

  /* The actual POST. Split out so the duplicate dialog can call it after the applicant
     has decided, without re-running the check. */
  const postApplication = async (payload: any, note?: string) => {
    try {
      await apiClient.post('/applications', {
        ...payload,
        pattern_id: selectedPatternId || undefined,
        ...(note?.trim() ? { duplicate_note: note.trim() } : {}),
      });
      queryClient.invalidateQueries({ queryKey: ['myApplications'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard', 'summary'] });
      navigate('/history?submitted=1');
    } catch (error: any) {
      const msg = error?.response?.data?.error ?? error?.message ?? t('toast_submit_error');
      showToast(`${t('toast_submit_error')}: ${msg}`, 'error');
    }
  };

  const handleFormSubmit = async (payload: any) => {
    /* Ask first whether this clashes with something they already filed. A failure here
       must never stop someone filing — an unanswered check falls through to the normal
       submit, because a missed warning is recoverable and a form that cannot be
       submitted is not. */
    try {
      const { data } = await apiClient.post('/applications/duplicate-check', {
        template_id: payload.template_id,
        form_data:   payload.form_data,
      });
      const hits = (data?.duplicates ?? []) as DuplicateHit[];
      if (hits.length > 0) {
        setDupNote('');
        setDupWarn({ payload, hits });
        return;
      }
    } catch { /* ignore — fall through and submit */ }

    await postApplication(payload);
  };

  const handleDraft = async (payload: any) => {
    try {
      await apiClient.post('/applications/draft', payload);
      queryClient.invalidateQueries({ queryKey: ['myApplications'] });
      navigate('/history?drafted=1');
    } catch (error: any) {
      const msg = error?.response?.data?.error ?? error?.message ?? t('error_load');
      showToast(msg, 'error');
    }
  };

  return (
    <Layout title={t('title_new_app')}>
      {toast && <Toast message={toast.message} type={toast.type} onDismiss={dismiss} />}

      {/* 重複チェック — a warning, never a block. The confirm button is enabled from the
          start and the reason is optional: a same-day claim is often legitimate (a trip
          in the morning, an unrelated client visit at night), and making people argue
          their way past it would just teach them to click through without reading. */}
      <ConfirmDialog
        isOpen={dupWarn !== null}
        title={lang === 'en' ? 'A application already covers this date'
                             : '同じ日付の申請があります'}
        message={lang === 'en'
          ? 'You have already filed an application covering one of these days. Check it is not the same claim, then submit if it is separate work.'
          : '同じ日を含む申請をすでに提出しています。二重申請でないかご確認のうえ、別件であればそのまま提出してください。'}
        confirmLabel={lang === 'en' ? 'Submit anyway' : 'このまま提出する'}
        confirmClass="btn-mustard"
        cancelLabel={lang === 'en' ? 'Go back' : '戻って確認する'}
        onConfirm={() => { const d = dupWarn; setDupWarn(null); if (d) void postApplication(d.payload, dupNote); }}
        onCancel={() => setDupWarn(null)}
      >
        <div className="space-y-2">
          <DuplicateList hits={dupWarn?.hits ?? []} />
          <div>
            <p className="text-[11px] font-semibold text-warmgray-600 mb-1">
              {lang === 'en' ? 'Reason (optional — shown to the approver)'
                             : '理由（任意・承認者に表示されます）'}
            </p>
            <input
              value={dupNote}
              onChange={(e) => setDupNote(e.target.value)}
              maxLength={500}
              placeholder={lang === 'en' ? 'e.g. a separate visit the same afternoon'
                                         : '例）午後に別件で訪問したため'}
              className="input w-full text-sm"
            />
          </div>
        </div>
      </ConfirmDialog>
      {/* 入力フォームを画面の最上部に、承認ルートは右側（PC）・最下部（スマホ）へ.
          PC: the page fills <main> (lg:h-full — Layout gives main a definite height) and the
          two columns scroll INDEPENDENTLY, so the route never scrolls off-screen while the
          form is filled in. Deliberately no 100dvh: Layout.tsx documents viewport units
          freezing at a stale value after a native file picker, and this form uploads files.
          Phone: one column in DOM order — the form first, the route under it. */}
      <div className="max-w-6xl mx-auto space-y-5 lg:space-y-0 lg:h-full lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[minmax(0,1fr)] lg:gap-6">
        <div className="space-y-5 lg:min-h-0 lg:overflow-y-auto ringo-scroll lg:pr-3">
          {/* 戻る. Was `md:hidden`, so only phones ever had a way out of a half-filled form —
              on desktop the only escape was the sidebar or the browser's own back button.
              `navigate(-1)` rather than a hard `/applications/new`: arriving here from 申請履歴
              via 「コピーして新規申請」 should go back to 申請履歴, not to a template picker the
              user never saw. */}
          <button
            type="button"
            onClick={goBack}
            className="flex items-center gap-1.5 text-sm font-semibold text-warmgray-500 hover:text-warmgray-800 transition-colors"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5L3 12m0 0l7.5-7.5M3 12h18" />
            </svg>
            {lang === 'en' ? 'Back' : '戻る'}
          </button>

          {/* Copy-source chip — traceability back to the application this was copied from */}
          {copyFromId && copySource && (
            <div className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-sky-50 border border-sky-200/60 text-sky-700 text-xs font-semibold animate-fade-up">
              <svg className="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 17.25v3.375c0 .621-.504 1.125-1.125 1.125h-9.75a1.125 1.125 0 01-1.125-1.125V7.875c0-.621.504-1.125 1.125-1.125H6.75a9.06 9.06 0 011.5.124m7.5 10.376h3.375c.621 0 1.125-.504 1.125-1.125V11.25c0-4.46-3.243-8.161-7.5-8.876a9.06 9.06 0 00-1.5-.124H9.375c-.621 0-1.125.504-1.125 1.125v3.5m7.5 10.375H9.375a1.125 1.125 0 01-1.125-1.125v-9.25m12 6.625v-1.875a3.375 3.375 0 00-3.375-3.375h-1.5a1.125 1.125 0 01-1.125-1.125v-1.5a3.375 3.375 0 00-3.375-3.375H9.75" />
              </svg>
              {lang === 'en' ? 'Copied from' : 'コピー元'}: <span className="font-mono">{copySource.application_number ?? copySource.id.slice(0, 8)}</span>
            </div>
          )}

          {/* Loading / Error — delayed so a fast template fetch shows no flash */}
          {showTemplateLoader && (
            <div className="card flex items-center gap-3 text-warmgray-400 py-10 justify-center">
              <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
              </svg>
              {t('form_loading')}
            </div>
          )}
          {templateError && (
            <div className="card text-ringo-600 text-sm text-center py-8">
              {t('form_load_error')}
            </div>
          )}

          {/* TransportationForm reads defaultValues once at mount (no reactive
              reset) — hold off rendering until the copy source has arrived. */}
          {template && template.component_type === 'transportation' && !waitingForCopySource && (
            <TransportationForm
              template={template}
              onSubmit={handleFormSubmit}
              onDraft={handleDraft}
              disabled={routePreview?.department_has_route === false}
              defaultValues={copyTransportDefaults}
            />
          )}
          {template && template.component_type !== 'transportation' && (
            <DynamicForm
              template={template}
              onSubmit={handleFormSubmit}
              onDraft={handleDraft}
              // pattern_id=2 → settlement-only form. Renders schema fields w/ "Settlement" header label.
              isSettlementPhase={template.pattern_id === 2}
              disabled={routePreview?.department_has_route === false}
              initialValues={copyInitialValues}
              onAmountChange={setRouteAmount}
            />
          )}
        </div>

        {/* 承認ルート — moved here from the top of the page, otherwise unchanged. */}
        {template && (
          <aside className="space-y-4 lg:min-h-0 lg:overflow-y-auto ringo-scroll lg:pr-1">
            {/* Route preview panel — shown for every pattern. Stage = SETTLEMENT when
                pattern_id=2 (direct settlement), RINGI otherwise. Selector + timeline
                identical to other application flows. */}
            {template && (
              <div className="card space-y-4">
                {/* Collapsible header */}
                <button
                  type="button"
                  className="flex items-center justify-between w-full text-left group"
                  onClick={() => setRouteExpanded(e => !e)}
                >
                  <div>
                    <p className="section-title mb-0">
                      {template.pattern_id === 2 ? (lang === 'ja' ? '精算承認ルート' : 'Settlement Route') : t('route_approval')}
                    </p>
                    {!routeExpanded && selectedRoute && (
                      <p className="text-xs text-warmgray-400 mt-0.5">
                        {selectedRoute.steps.length}{lang === 'ja' ? 'ステップ' : ' steps'} — {selectedRoute.name}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {routeLoading && (
                      <svg className="animate-spin w-3 h-3 text-warmgray-400" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                      </svg>
                    )}
                    <svg className={`w-4 h-4 text-warmgray-400 transition-transform duration-200 ${routeExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                    </svg>
                  </div>
                </button>

                {/* Expandable content */}
                {routeExpanded && (
                  <div className="space-y-4">
                    {routePreview && !routePreview.department_has_route && (
                      <div className="flex items-start gap-2.5 text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
                        <span className="text-base">⚠️</span>
                        <p>
                          {lang === 'ja'
                            ? 'このフォームの承認パターンが設定されていません。管理者にお問い合わせください。'
                            : 'No approval pattern configured for this form. Contact your admin.'}
                        </p>
                      </div>
                    )}

                    {routePreview && (routePreview.all_patterns?.length ?? 0) > 1 && (
                      <div className="space-y-1.5">
                        <label className="label">{t('route_select')}</label>
                        <CustomSelect
                          options={(routePreview.all_patterns ?? []).map((p) => ({
                            value: p.id,
                            label: `${p.name}${p.is_default ? t('route_default_suffix') : ''}`,
                          }))}
                          value={selectedPatternId}
                          onChange={setSelectedPatternId}
                        />
                      </div>
                    )}

                    {/* The card used to render NOTHING here until the fetch resolved, so it
                        was its header and no more — then the timeline dropped in at full
                        height and shoved the buttons below it down the page. That jump is
                        what reads as 「急に出てくる」.

                        The skeleton reserves the same height so the card is its final size
                        from the first paint. Shown ONLY when there is nothing to draw yet:
                        on a refetch (amount typed, pattern switched) `placeholderData` keeps
                        the previous timeline on screen, and swapping that for a skeleton
                        would reintroduce exactly the glitch that option was added to stop. */}
                    {!selectedRoute && (
                      <div className="bg-white/40 backdrop-blur-sm rounded-xl border border-white/60 p-4"
                           aria-hidden="true">
                        {/* Stacked like the timeline it stands in for — a horizontal skeleton
                            would swap for a TALL vertical route and jump the column. */}
                        <div className="flex flex-col items-center gap-2 animate-pulse motion-reduce:animate-none">
                          {[0, 1, 2].map((i) => (
                            <div key={i} className="flex flex-col items-center gap-2 shrink-0">
                              <div className="flex flex-col items-center gap-1.5">
                                <div className="w-9 h-9 rounded-full bg-warmgray-200/70" />
                                <div className="w-12 h-2 rounded bg-warmgray-200/50" />
                              </div>
                              {i < 2 && <div className="w-0.5 h-5 rounded bg-warmgray-200/50" />}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {selectedRoute && selectedRoute.steps.length > 0 && (
                      <div className="bg-white/40 backdrop-blur-sm rounded-xl border border-white/60 p-4">
                        <RouteTimeline
                          steps={selectedRoute.steps}
                          originLabel={t('route_applicant_node')}
                          doneLabel={t('route_done_node')}
                          accent={template.pattern_id === 2 ? 'teal' : 'ringo'}
                          lang={lang}
                          orientation="vertical"
                        />
                        {/* Says so instead of implying the drawn route is final. Shown only
                            while an AMOUNT rule is still undecided — once the amount is in,
                            the greying above IS the answer and this would contradict it. */}
                        {routePreview?.amount_dependent && (
                          <p className="mt-2 text-[11px] text-warmgray-500">
                            {lang === 'en'
                              ? 'Some approvals may be skipped depending on the amount entered.'
                              : '金額により、一部の承認が省略される場合があります。'}
                          </p>
                        )}
                      </div>
                    )}

                    {/* Empty route → say EXACTLY which slots need an approver for this
                        user, so the admin fills those specific ones (not a guess). */}
                    {selectedRoute && selectedRoute.steps.length === 0 && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-sm text-amber-800 space-y-1.5">
                        <p className="font-semibold">{t('route_no_steps')}</p>
                        {(routePreview?.unassigned_slots?.length ?? 0) > 0 && (
                          <div className="text-xs text-amber-700">
                            <span className="font-semibold">{lang === 'ja' ? '承認者が未設定のスロット：' : 'Slots with no approver:'}</span>
                            <div className="mt-1 flex flex-wrap gap-1.5">
                              {routePreview!.unassigned_slots!.map((s) => (
                                <span key={s.slot_code} className="inline-flex items-center px-2 py-0.5 rounded-full bg-white border border-amber-200 font-medium">
                                  {s.label}
                                </span>
                              ))}
                            </div>
                            <p className="mt-1.5 text-[11px] text-amber-600">
                              {lang === 'ja'
                                ? '管理 › メンバー › 該当ユーザーのルート設定で、上記スロットに承認者を割り当ててください。'
                                : 'Assign approvers to the slots above in Admin › Members › this user’s route settings.'}
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Two-stage flow banner — ONLY for pattern_id=3 (ringi → settle).
                Hidden for pattern_id=2 (direct settlement, single phase) and transportation. */}
            {template?.pattern_id === 3 && template?.component_type !== 'transportation' && (
              <div className="card !py-3 !px-4 border border-teal-200/60 bg-teal-50/40 space-y-2">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-widest text-teal-600">{t('two_stage_flow_label')}</span>
                  <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-teal-100 text-teal-700 border border-teal-200/60">💴 {t('two_stage_badge')}</span>
                </div>
                {/* Visual 3-phase chain */}
                <div className="flex items-center gap-2 flex-wrap text-[11px] text-warmgray-600">
                  {/* Phase 1: RINGI */}
                  <div className="flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-full bg-ringo-500 flex items-center justify-center text-white text-[9px] font-bold shrink-0">1</span>
                    <span className="font-medium">{t('phase_ringi')}</span>
                  </div>
                  <svg className="w-3 h-3 text-warmgray-300 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                  </svg>
                  {/* Phase 2: 精算入力 (user action) */}
                  <div className="flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-full bg-amber-400 flex items-center justify-center text-white text-[9px] font-bold shrink-0">2</span>
                    <span className="font-medium">{t('phase_waiting_settle')}</span>
                  </div>
                  <svg className="w-3 h-3 text-warmgray-300 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                  </svg>
                  {/* Phase 3: Settlement approval */}
                  <div className="flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-full bg-teal-500 flex items-center justify-center text-white text-[9px] font-bold shrink-0">3</span>
                    <span className="font-medium">{t('phase_settlement')}</span>
                  </div>
                  <svg className="w-3 h-3 text-warmgray-300 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                  </svg>
                  <div className="flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-full bg-emerald-500 flex items-center justify-center text-white text-[10px] shrink-0">✓</span>
                    <span className="font-medium">{t('route_done_node')}</span>
                  </div>
                </div>
                <p className="text-[11px] text-teal-700">{t('two_stage_hint')}</p>
              </div>
            )}

          </aside>
        )}
      </div>
    </Layout>
  );
}
