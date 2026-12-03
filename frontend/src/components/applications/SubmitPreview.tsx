/**
 * プレビュー画面 — every submit path shows what will be sent before it is sent.
 *
 *   申請する → (client checks) → useSubmitPreview().open(...) → POST /applications/preview
 *     ├ 400 + errors → apiClient marks the fields red (utils/fieldErrors); no dialog
 *     └ ok           → this dialog: server-calculated values, 重複 warning, route
 *                        戻って修正 (form untouched underneath) | 提出する → caller's submit(note)
 *
 * IT IS A PREVIEW, SO IT MUST BE READ AT A GLANCE. First version reused the page widgets
 * (full field cards + the vertical route timeline with avatars) and became a long scroll
 * of mostly white space. Now: the approval modal's DENSE two-column field grid (the same
 * renderer approvers use, so what you check is what they read) beside a one-line-per-step
 * route list. Desktop shows everything without scrolling for a normal form.
 *
 * 重複チェック lives here (it was a separate dialog after 提出). It must stay hard to miss:
 * it sits FIRST, red-bordered, with the same text / list / reason box as before, and
 * 提出する stays disabled until the applicant ticks that they checked it. Still a warning,
 * not a block — a same-day claim is often legitimate.
 *
 * If the preview request fails for any reason other than validation, the dialog still
 * opens with the caller's own data (`fallback`), marked as not server-checked: a broken
 * preview must never stop someone filing.
 */
import { useState } from 'react';
import { createPortal } from 'react-dom';
import apiClient from '../../services/apiClient';
import { useLang } from '../../context/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import { useScrollLock } from '../../hooks/useScrollLock';
import DetailFieldGrid from '../forms/DetailFieldGrid';
import ViewModeToggle, { useDetailViewMode } from '../forms/ViewModeToggle';
import { customFormFor, type CustomDetailProps } from '../forms/custom/registry';
import DuplicateList, { type DuplicateHit } from '../common/DuplicateList';
import UserAvatar from '../common/UserAvatar';

export interface PreviewRequest {
  phase: 'ringi' | 'settlement';
  template_id?: string;
  application_id?: string;
  /** Omit to preview what is stored (申請履歴's 下書き「提出」). */
  form_data?: Record<string, unknown>;
}

/** A step from the page's route preview (same shape RouteTimeline takes). */
export interface PreviewRouteStep {
  step_order: number;
  label?: string;
  approver_name?: string;
  approver_avatar?: string | null;
  action_type?: string | null;
  stage?: string;
  slot_type?: string | null;
  inactive?: boolean;
}

export interface PreviewOptions {
  title: string;                      // form name shown in the header
  submitLabel?: string;               // 「提出する」 by default
  /** The route the page already shows — rendered as a compact list. */
  routeSteps?: PreviewRouteStep[];
  /** Shown if the preview request fails (not validation): the caller's own data. */
  fallback?: { schema?: { fields?: unknown[]; view?: unknown } | null; component_type?: string | null };
}

interface PreviewResult {
  form_data: Record<string, unknown>;
  schema: { fields?: unknown[] } | null;
  component_type: string | null;
  duplicates: DuplicateHit[];
  unchecked?: boolean;                // fallback: server did not check it
  /** 表形式 setting of the form (main schema) + the key the reader's choice is stored under. */
  view?: unknown;
  template_name?: string;
}

type Submit = (duplicateNote?: string) => Promise<void> | void;

export function useSubmitPreview(onError: (message: string) => void) {
  const [state, setState] = useState<{ result: PreviewResult; opts: PreviewOptions; submit: Submit; settlement: boolean } | null>(null);

  const open = async (req: PreviewRequest, opts: PreviewOptions, submit: Submit) => {
    try {
      const { data } = await apiClient.post('/applications/preview', req);
      setState({ result: data as PreviewResult, opts, submit, settlement: req.phase === 'settlement' });
    } catch (err: any) {
      const status = err?.status ?? err?.response?.status;
      // Validation: the form is already marked red by apiClient — say so and stop.
      if (status === 400 || status === 403 || !opts.fallback || !req.form_data) {
        onError(err?.response?.data?.error ?? err?.message ?? 'プレビューの作成に失敗しました');
        return;
      }
      setState({
        result: {
          form_data: req.form_data, schema: opts.fallback.schema ?? null,
          component_type: opts.fallback.component_type ?? null, duplicates: [], unchecked: true,
          view: opts.fallback.schema?.view,
        },
        opts, submit, settlement: req.phase === 'settlement',
      });
    }
  };

  const dialog = state && (
    <SubmitPreviewDialog
      {...state}
      onBack={() => setState(null)}
      onConfirm={(note) => { const s = state.submit; setState(null); void s(note); }}
    />
  );
  return { open, dialog };
}

/* ── Compact route: one line per step, grouped by phase ──────────────────────── */
const PHASE_META: Record<string, { ja: string; en: string; dot: string; text: string }> = {
  RINGI:      { ja: '稟議',     en: 'Approval',   dot: 'bg-ringo-400',   text: 'text-ringo-600' },
  SETTLEMENT: { ja: '精算',     en: 'Settlement', dot: 'bg-teal-400',    text: 'text-teal-600' },
  SETTLE_MGR: { ja: '精算管理', en: 'Accounting', dot: 'bg-mustard-400', text: 'text-mustard-700' },
  CONFIRM:    { ja: '確認',     en: 'Acknowledge', dot: 'bg-amber-400',  text: 'text-amber-700' },
};
const phaseOf = (s: PreviewRouteStep) => {
  const st = s.slot_type ?? s.stage;
  if (st === 'SETTLE_MGR') return 'SETTLE_MGR';
  if (st === 'CONFIRM' || s.action_type === 'CONFIRM') return 'CONFIRM';
  return st === 'SETTLEMENT' ? 'SETTLEMENT' : 'RINGI';
};

function CompactRoute({ steps, en }: { steps: PreviewRouteStep[]; en: boolean }) {
  const groups = ['RINGI', 'SETTLEMENT', 'SETTLE_MGR', 'CONFIRM']
    .map((ph) => ({ ph, list: steps.filter((s) => phaseOf(s) === ph) }))
    .filter((g) => g.list.length > 0);
  if (groups.length === 0) {
    return <p className="text-xs text-warmgray-400">{en ? 'No approval steps' : '承認ステップなし'}</p>;
  }
  let n = 0;
  return (
    <div className="space-y-2.5">
      {groups.map(({ ph, list }) => (
        <div key={ph}>
          <p className={`text-[10px] font-bold tracking-widest ${PHASE_META[ph].text}`}>
            {en ? PHASE_META[ph].en : PHASE_META[ph].ja}
          </p>
          <ol className="mt-1 space-y-1">
            {list.map((s) => {
              if (!s.inactive) n += 1;
              return (
                <li key={`${ph}-${s.step_order}`}
                  className={`flex items-center gap-2 text-xs leading-5 ${s.inactive ? 'text-warmgray-300 line-through opacity-60' : 'text-warmgray-700'}`}>
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${s.inactive ? 'bg-warmgray-200' : PHASE_META[ph].dot}`} />
                  <span className="text-warmgray-400 tabular-nums w-4 shrink-0 text-right">{s.inactive ? '–' : n}</span>
                  <UserAvatar name={s.approver_name || '?'} avatarUrl={s.approver_avatar} size={6} ring="ring-1 ring-white" />
                  <span className="font-semibold min-w-0 break-words">{s.approver_name || (en ? '(unassigned)' : '（未設定）')}</span>
                  {s.label && <span className="text-[11px] text-warmgray-400 shrink-0">{s.label}</span>}
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </div>
  );
}

function SubmitPreviewDialog({ result, opts, settlement, onBack, onConfirm }: {
  result: PreviewResult; opts: PreviewOptions; settlement: boolean;
  onBack: () => void; onConfirm: (note?: string) => void;
}) {
  const { lang } = useLang();
  const en = lang === 'en';
  const { user } = useAuth();
  const [note, setNote] = useState('');
  const [dupChecked, setDupChecked] = useState(false);
  useScrollLock(true);

  const hasDup = result.duplicates.length > 0;
  const fields = (result.schema?.fields ?? []) as never[];
  const hasRoute = !!opts.routeSteps;
  /* 通常 / 表形式 — the detail page's switch: same admin setting, same remembered choice. */
  const customForm = !!customFormFor(result.component_type)?.Form;
  const { mode: viewMode, setMode: setViewMode, available: tableViewAvailable } =
    useDetailViewMode(result.view ? { view: result.view } : null, result.template_name ?? opts.title);

  return createPortal(
    <div className="fixed inset-0 z-modal flex items-end sm:items-center justify-center sm:p-4">
      <div className="absolute inset-0 bg-warmgray-900/50 backdrop-blur-sm" onClick={onBack} />
      <div
        role="dialog" aria-modal="true" aria-labelledby="submit-preview-title"
        className="relative bg-surface-50 sm:rounded-2xl rounded-t-2xl shadow-2xl w-full sm:max-w-5xl max-h-[94vh] sm:max-h-[90vh] flex flex-col animate-scale-in"
      >
        {/* Header — one line */}
        <div className="px-5 py-3 border-b border-warmgray-100 flex items-baseline gap-2 flex-wrap">
          <span className="text-[11px] font-bold tracking-widest text-warmgray-400">
            {en ? 'REVIEW' : '提出内容の確認'}
          </span>
          <h2 id="submit-preview-title" className="text-base font-bold text-warmgray-800">{opts.title}</h2>
          <span className={`text-[11px] font-semibold px-1.5 py-0.5 rounded ${settlement ? 'bg-teal-50 text-teal-700' : 'bg-ringo-50 text-ringo-700'}`}>
            {settlement ? (en ? 'Settlement' : '精算') : (en ? 'Application' : '申請')}
          </span>
          <span className="text-[11px] text-warmgray-400 sm:ml-auto">
            {en ? 'Shown exactly as approvers will see it' : '承認者にはこの内容で表示されます'}
          </span>
        </div>

        <div className="flex-1 overflow-y-auto ringo-scroll px-5 py-3 space-y-3">
          {/* 重複 — FIRST and loud: same text, list and reason box as the old dialog. */}
          {hasDup && (
            <section className="rounded-xl border-2 border-red-300 bg-red-50/80 p-3 space-y-2" aria-live="polite">
              <div className="flex items-start gap-2">
                <span className="text-lg leading-none">⚠️</span>
                <div>
                  <h3 className="text-sm font-bold text-red-700">
                    {en ? 'An application already covers this date' : '同じ日付の申請があります'}
                  </h3>
                  <p className="text-xs text-red-700/90 mt-0.5 leading-relaxed">
                    {en
                      ? 'You have already filed an application covering one of these days. Check it is not the same claim, then submit if it is separate work.'
                      : '同じ日を含む申請をすでに提出しています。二重申請でないかご確認のうえ、別件であればそのまま提出してください。'}
                  </p>
                </div>
              </div>
              <DuplicateList hits={result.duplicates} />
              <div className="grid sm:grid-cols-[1fr_auto] gap-2 sm:items-end">
                <label className="block">
                  <span className="block text-[11px] font-semibold text-warmgray-600 mb-1">
                    {en ? 'Reason (optional — shown to the approver)' : '理由（任意・承認者に表示されます）'}
                  </span>
                  <input
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    maxLength={500}
                    placeholder={en ? 'e.g. a separate visit the same afternoon' : '例）午後に別件で訪問したため'}
                    className="input w-full text-sm bg-white"
                  />
                </label>
                <label className="flex items-center gap-2 text-sm font-semibold text-red-800 cursor-pointer select-none sm:pb-2.5">
                  <input type="checkbox" checked={dupChecked} onChange={(e) => setDupChecked(e.target.checked)}
                    className="w-4 h-4 accent-red-600" />
                  {en ? 'I checked — this is a separate claim' : '確認しました（別件として提出します）'}
                </label>
              </div>
            </section>
          )}

          {result.unchecked && (
            <p className="text-xs rounded-lg bg-amber-50 border border-amber-200 text-amber-800 px-3 py-1.5">
              {en ? 'The server check could not run — amounts are as entered and will be recalculated on submit.'
                  : 'サーバーでの確認ができませんでした。金額は入力どおり表示しています（提出時に再計算されます）。'}
            </p>
          )}

          {/* Content (dense, as in the approval modal) │ route (one line per step) */}
          <div className={hasRoute ? 'grid gap-3 lg:grid-cols-[minmax(0,1fr)_15rem] lg:items-start' : ''}>
            <div className="rounded-xl bg-white/80 border border-warmgray-100 px-4 py-3 min-w-0">
              {tableViewAvailable && !customForm && (
                <div className="flex justify-end mb-2">
                  <ViewModeToggle mode={viewMode} onChange={setViewMode} />
                </div>
              )}
              {customForm ? (
                <CustomDetail type={result.component_type}
                  formData={result.form_data as never}
                  dailyAllowanceRate={user?.daily_allowance_rate ?? undefined}
                  schema={(result.schema ?? undefined) as never}
                  compact
                />
              ) : (
                <>
                  <DetailFieldGrid schemaFields={fields} data={result.form_data} settlement={settlement} dense view={viewMode} />
                  {customFormFor(result.component_type)?.Body && (
                    <div className="mt-3"><CustomDetail type={result.component_type} formData={result.form_data} phase={settlement ? 'settlement' : 'ringi'} compact /></div>
                  )}
                </>
              )}
            </div>
            {hasRoute && (
              <aside className="rounded-xl bg-white/60 border border-warmgray-100 px-4 py-3 lg:sticky lg:top-0">
                <p className="text-[11px] font-bold tracking-widest text-warmgray-400 mb-2">
                  {en ? 'APPROVAL ROUTE' : '承認ルート'}
                </p>
                <CompactRoute steps={opts.routeSteps!} en={en} />
              </aside>
            )}
          </div>
        </div>

        {/* Footer — always visible */}
        <div className="px-5 py-3 border-t border-warmgray-100 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2">
          {hasDup && !dupChecked && (
            <p className="text-[11px] font-semibold text-red-600 sm:mr-auto">
              {en ? 'Tick the duplicate check above to submit.' : '上の重複確認にチェックすると提出できます。'}
            </p>
          )}
          <button type="button" className="btn-ghost" onClick={onBack}>
            {en ? '← Back to edit' : '← 戻って修正'}
          </button>
          <button
            type="button"
            className="btn-primary disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={hasDup && !dupChecked}
            onClick={() => onConfirm(hasDup ? note.trim() || undefined : undefined)}
          >
            {opts.submitLabel ?? (en ? 'Submit' : '提出する')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** A custom-renderer form's own read view (custom/registry). */
function CustomDetail({ type, ...props }: { type: string | null } & CustomDetailProps) {
  const Detail = customFormFor(type)!.Detail;
  return <Detail {...props} />;
}
