import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm, useWatch, type Control, type UseFormSetValue } from 'react-hook-form';
import { useQuery } from '@tanstack/react-query';
import apiClient from '../../services/apiClient';
import FormTitleHeader from './FormTitleHeader';
import StandardInput from './StandardInput';
import { useLang } from '../../context/LanguageContext';
import { evalFormula, formulaDeps } from '../../utils/formulaEval';
import { payPeriodLabel } from '../../utils/payPeriod';
import { fieldColSpanClass, flattenFieldGroups } from './fieldLayout';
import { seedFrom } from './seedFrom';
import { conditionMet } from './fieldVisibility';
import { CellErrorContext, FIELD_ERRORS_EVENT, errorText, topField, gotoProblem, type ServerFieldError } from '../../utils/fieldErrors';
import { customFormFor } from './custom/registry';
import { useAuth } from '../../context/AuthContext';

interface FormField {
  name: string;
  label: string;
  label_en?: string;
  type: string;
  required?: boolean;
  multiple?: boolean;
  fields?: FormField[];
  min_rows?: number;
  max_rows?: number;
  add_label?: string;
  add_label_en?: string;
  sum_target?: string;
  sum_field?:  string;
  formula?:    string;
  /** date field: sibling text field to fill with this date's 給与月度. */
  pay_period_field?: string;
  /** date field: name of a sibling date to seed this field from (休暇申請's 終了日 ← 開始日). */
  default_from?: string;
  /** date field: siblings to fill with the working-day counts of this date's 月度
   *  (通勤変更届's 所定労働日数 / 変更前の日数). Needs the 会社休日 calendar, which
   *  only the server has, so this is fetched rather than computed here. */
  workdays_targets?: { scheduled?: string; before?: string };
  computed?: boolean;
  placeholder?: string;
  helper_text?: string;
  default_value?: string | number | boolean | null;
  options?: Array<{ value: string; label_ja: string; label_en: string }>;
  validation?: {
    regex?: string;
    min?: number;
    max?: number;
    maxlength?: number;
  };
  conditional_on?: {
    field: string;
    equals: string | number | boolean | Array<string | number | boolean>;
  };
  col_span?: string;
  hidden?: boolean;
  /** 件名の自動作成 — empty → the server builds it from the entered data. */
  subject_template?: string;
  subject_auto_only?: boolean;
  show_date?: boolean;
  date_diff_from?: string;
  date_diff_to?: string;
}

interface Template {
  id: string;
  code?: string;
  title?: string | null;
  title_ja: string;
  schema_definition: { fields: FormField[]; custom_settings?: Record<string, unknown> };
  settlement_schema: { fields: FormField[]; custom_settings?: Record<string, unknown> };
  /** Custom-renderer form hosted below the header fields (forms/custom/registry). */
  component_type?: string | null;
}

interface SumSource {
  watchName: string;
  targetName: string;
  kind: 'field' | 'repeat_group';
  childName?: string;
  /** The child's row condition — a hidden cell must not count (server: applyComputedFormData). */
  childCond?: FormField['conditional_on'];
}

interface SumWatcherProps {
  control: Control<Record<string, unknown>>;
  setValue: UseFormSetValue<Record<string, unknown>>;
  sources: SumSource[];
}

function SumWatcher({ control, setValue, sources }: SumWatcherProps): null {
  const watchedNames = useMemo(
    () => Array.from(new Set(sources.map((source) => source.watchName))),
    [sources],
  );
  const values = useWatch({ control, name: watchedNames });

  useEffect(() => {
    const valueMap = new Map<string, unknown>();
    watchedNames.forEach((name, index) => valueMap.set(name, (values as unknown[])[index]));

    const totals = new Map<string, number>();
    // Targets that had at least one actual contributor. A sum with NO contributors must stay
    // BLANK, not 0: an optional 明細 nobody filled in would otherwise submit 0, and 0 is a
    // real number — it shows as "0円" on the approval chip, the list row and the detail page,
    // which reads as "this costs nothing" instead of "not entered". Rows that exist and hold
    // zero still sum to 0, because that is a genuine answer.
    const contributed = new Set<string>();
    sources.forEach((source) => {
      const watchedValue = valueMap.get(source.watchName);
      let subtotal = 0;

      if (source.kind === 'repeat_group') {
        const rows = Array.isArray(watchedValue) ? watchedValue : [];
        if (rows.length > 0) contributed.add(source.targetName);
        subtotal = rows.reduce((sum, row) => {
          if (!row || typeof row !== 'object' || Array.isArray(row) || !source.childName) return sum;
          if (source.childCond && !conditionMet(source.childCond, row as Record<string, unknown>)) return sum;
          return sum + (Number((row as Record<string, unknown>)[source.childName]) || 0);
        }, 0);
      } else {
        if (watchedValue !== undefined && watchedValue !== null && watchedValue !== '') {
          contributed.add(source.targetName);
        }
        subtotal = Number(watchedValue) || 0;
      }

      totals.set(source.targetName, (totals.get(source.targetName) ?? 0) + subtotal);
    });

    totals.forEach((total, targetName) => {
      setValue(targetName, contributed.has(targetName) ? total : '', {
        shouldDirty: false,
        shouldTouch: false,
        shouldValidate: false,
      });
    });
  }, [values, watchedNames, sources, setValue]);

  return null;
}

interface DynamicFormProps {
  template: Template;
  onSubmit: (data: Record<string, unknown>) => Promise<void>;
  onDraft?: (data: Record<string, unknown>) => Promise<void>;
  /** Label / hint of the onDraft button — 「一時保存」 on a returned application. */
  draftLabel?: string;
  draftHint?: string;
  isSettlementPhase?: boolean;
  disabled?: boolean;
  defaultValues?: Record<string, unknown>;
  submitLabel?: string;
  /** Values injected from outside (e.g. _daily_rate from applicant role) — always synced, even after mount */
  externalValues?: Record<string, unknown>;
  /** One-shot copy from ringi — triggers a form reset merging over schema defaults */
  initialValues?: Record<string, unknown>;
  /**
   * The schema's headline amount (`amount_field`) as the user types it, DEBOUNCED.
   *
   * Exists so the route preview can resolve AMOUNT_LT / AMOUNT_GTE conditions live —
   * a route that stops at 承認3 below 1万円 should stop on screen as the figure is
   * entered, not come as a surprise after submitting. Debounced here rather than in
   * each caller so one policy covers every surface, and fired only when the settled
   * value actually differs: a keystroke that does not change the number must not
   * trigger a request.
   */
  onAmountChange?: (amount: number | null) => void;
}

export default function DynamicForm({
  template,
  onSubmit,
  onDraft,
  draftLabel,
  draftHint,
  isSettlementPhase = false,
  disabled = false,
  defaultValues,
  submitLabel,
  externalValues,
  onAmountChange,
  initialValues,
}: DynamicFormProps) {
  const { t, lang } = useLang();
  const [isDrafting, setIsDrafting] = useState(false);
  const [validationMsg, setValidationMsg] = useState<string | null>(null);
  const submittingRef = useRef(false); // prevent double-submit on rapid click

  const activeSchema = isSettlementPhase ? template.settlement_schema : template.schema_definition;
  /* 件名の自動作成 (subject_template): the field stays a normal, editable input, but
     leaving it empty is allowed — the server then builds it from the entered data
     (backend services/subjectTemplate.ts). So: not required here, and no 初期値 (a
     pre-filled value would mean it is never empty, so never built). */
  const allFields: FormField[] = useMemo(() => {
    const autoSubject = (f: FormField): FormField => (f.subject_template?.trim()
      ? { ...f, required: false, default_value: undefined,
          placeholder: lang === 'en' ? 'Leave empty to fill in automatically' : '空欄の場合は自動で作成されます' }
      : f);
    /* 入力欄を表示しない: the 件名 is generated only — no input at all (server ignores it too). */
    const shown = (f: FormField) => !(f.subject_auto_only && f.subject_template?.trim());
    return (activeSchema?.fields ?? []).filter(shown).map((f) => (f.type === 'field_group'
      ? { ...f, fields: (f.fields ?? []).filter(shown).map(autoSubject) } : autoSubject(f)));
  }, [activeSchema, lang]);
  // field_group is visual-only; flatten to a leaf list for all logic (defaults,
  // conditional, sums, validation). The original allFields drives layout/render.
  const allLeaves: FormField[] = useMemo(() => flattenFieldGroups(allFields), [allFields]);

  /* Custom body (外出届 …): rendered below the builder's header fields, owns its keys
     of form_data; everything else here — submit, draft, errors, amount — is shared. */
  const custom = customFormFor(template.component_type);
  const Body = custom?.Body;
  const customPhase = isSettlementPhase ? 'settlement' as const : 'ringi' as const;
  const customSettings = activeSchema?.custom_settings;
  const [showBodyProblems, setShowBodyProblems] = useState(false);
  const { user: authUser } = useAuth();

  const resolvedDefaults = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    const schema: Record<string, unknown> = {};
    allLeaves.forEach((f) => {
      if (f.default_value === '__today__') schema[f.name] = today;
      else if (f.default_value != null) schema[f.name] = f.default_value;
    });
    // Merge initialValues (e.g. copied-from-ringi) at MOUNT so every input —
    // including repeat_group/route_entry that init from their value once — starts
    // with the copied data. A post-mount reset can't reliably re-seed those.
    const merged = { ...schema, ...defaultValues, ...(initialValues ?? {}) };
    /* A new 外出届 starts with one empty day; a draft / copy brings its own. */
    return Body && custom?.empty && !Array.isArray(merged.days) ? { ...merged, ...custom.empty() } : merged;
  }, []); // intentionally static — only used as initial form values

  const resolvedDefaultsRef = useRef(resolvedDefaults);
  // initialValues is already folded into the mount defaults above; only re-run
  // the reset for LATER changes to initialValues, not the first (mount) value.
  const initialValuesHandledRef = useRef(false);

  const {
    register, unregister, handleSubmit, getValues, setValue, watch, control, reset,
    setError, clearErrors, getFieldState,
    formState: { errors, isSubmitting },
  } = useForm<Record<string, unknown>>({
    defaultValues: resolvedDefaults,
    mode: 'onSubmit',
    reValidateMode: 'onSubmit',
  });

  // When parent pushes initialValues (e.g. copied from ringi), merge over defaults.
  // The first (mount) value is already in defaultValues above — skip it so the
  // repeat/route inputs keep their correctly-initialised state; only reset on a
  // genuinely new initialValues pushed after mount.
  useEffect(() => {
    if (!initialValuesHandledRef.current) { initialValuesHandledRef.current = true; return; }
    if (!initialValues || Object.keys(initialValues).length === 0) return;
    reset({ ...resolvedDefaultsRef.current, ...initialValues }, { keepDefaultValues: false });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialValues]);

  // Sync externalValues (e.g. _daily_rate from applicant's role) whenever they change,
  // then immediately recompute any formula fields whose deps include those injected keys.
  // This avoids waiting for ComputedNumberDisplay's own useEffect chain to cascade.
  useEffect(() => {
    if (!externalValues) return;

    // Step 1: inject the external values into form state
    Object.entries(externalValues).forEach(([key, val]) => {
      if (val != null) setValue(key as never, val as never, { shouldDirty: false });
    });

    // Step 2: immediately recompute formula fields that depend on any external key
    const externalKeys = new Set(Object.keys(externalValues));
    const currentValues = { ...getValues(), ...externalValues };
    allFields.forEach((f) => {
      if (!f.formula) return;
      const deps = formulaDeps(f.formula);
      if (!deps.some((d) => externalKeys.has(d))) return;
      const numVals: Record<string, number> = {};
      deps.forEach((d) => {
        const v = currentValues[d];
        numVals[d] = typeof v === 'number' ? v : parseFloat(String(v ?? '0')) || 0;
      });
      const result = evalFormula(f.formula, numVals as Record<string, unknown>);
      setValue(f.name as never, result as never, { shouldDirty: false });
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(externalValues)]);

  /* 給与月度: a date field can name a sibling to fill with its 月度 (通勤変更届's
     変更月度 from 変更(予定)日). Same "auto-fill a sibling" shape as user_picker's
     count_field, and recomputed on the server on submit, so this is a live preview
     rather than the record. 前月21日〜当月20日 — the 21st belongs to the next 月度. */
  const periodSources = useMemo(
    () => allLeaves.filter((f) => f.pay_period_field).map((f) => f.name),
    [allLeaves],
  );
  const watchedPeriodDates = useWatch({
    control, name: periodSources.length ? periodSources : ['__noop_period__'],
  });
  useEffect(() => {
    if (periodSources.length === 0) return;
    periodSources.forEach((name, i) => {
      const target = allLeaves.find((f) => f.name === name)?.pay_period_field;
      if (!target) return;
      const label = payPeriodLabel((watchedPeriodDates as unknown[])[i]);
      /* Only write a real label. Clearing the date leaves the last 月度 visible
         rather than blanking a field the user may have typed into by hand. */
      if (label) setValue(target as never, label as never, { shouldDirty: false });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(watchedPeriodDates), periodSources.length]);

  /* 終了日 ← 開始日. Most leave is a single day, so the applicant typed the same date
     twice; 「デフォルトは開始日＝終了日が入る。2日以上の場合は申請者が修正する」.
     Declared on the TARGET (`end_date.default_from = "start_date"`), so the field that
     gets written is the one that declares the behaviour.

     Written only when the target is EMPTY or now EARLIER than its source. The second half
     is not politeness: moving 開始日 forward past an already-chosen 終了日 otherwise leaves
     a backwards range that `validation.date_after_or_equal` rejects at submit with nothing
     on screen explaining why. A later date the applicant chose on purpose is never
     overwritten — that is the 「申請者が修正する」 half of the rule. */
  const seedPairs = useMemo(
    () => allLeaves
      .filter((f) => f.default_from)
      .map((f) => ({ target: f.name, source: f.default_from as string, type: f.type })),
    [allLeaves],
  );
  const watchedSeedSources = useWatch({
    control, name: seedPairs.length ? seedPairs.map((p) => p.source) : ['__noop_seed__'],
  });
  /* Generalised (初期値を他の項目から): any text / number / select / date may declare
     default_from. seedFrom() is the rule — fill while the target is empty or still our
     last copy; a user edit stops it. Dates keep "also when earlier" above. */
  const prevSeedSources = useRef<unknown[]>([]);
  useEffect(() => {
    if (seedPairs.length === 0) return;
    seedPairs.forEach(({ target, type }, i) => {
      const next = (watchedSeedSources as unknown[])[i];
      const v = seedFrom(prevSeedSources.current[i], next, getValues(target as never), type);
      if (v !== undefined) setValue(target as never, v as never, { shouldDirty: false });
    });
    prevSeedSources.current = [...(watchedSeedSources as unknown[])];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(watchedSeedSources), seedPairs.length]);

  /* 所定労働日数 / 変更前の日数 — a live preview of what the server will compute.
     They became `computed` in migration 117 and are DIVISORS in 支給額, so leaving
     them at 0 while the applicant fills the form in would look broken. The server
     recomputes both on submit from the same functions; this is a preview, not the
     record. */
  /* Seed the `_`-prefixed CONTEXT fields, not the answers.
     所定労働日数 carries `formula: "_scheduled_work_days"`, so writing 22 straight
     onto it was pointless: the next render evaluated that formula, found no such
     variable, substituted 0 (evalFormula does this silently) and wrote 0 back.
     Filling the variable instead makes the formula — and 支給額's `_commute_cap`,
     and 通勤手当's `_commute_allowance` — evaluate on the client exactly as they
     do on the server, with no per-field special case.

     A form needs this when its schema DECLARES such fields; 114 and 117 declared
     them so the whitelist would not strip them, which makes their presence the
     honest marker. */
  const contextFields = useMemo(
    () => allLeaves.filter((f) => f.name.startsWith('_')).map((f) => f.name),
    [allLeaves],
  );
  /* The two keys buildComputeContext reads by name. Narrow trigger, whole-draft
     payload: a third input added to the context arrives in the body already and
     only this list would need it. */
  /* old_/new_ mode + distance: 通勤変更届 from migration 136, one pair per side. A mode
     change alone must refetch — switching a side to 電車 zeroes its 距離別通勤手当. */
  /* daily_allowances / departure_date: 出張精算's 日当 is priced per row by the rate on
     each 日付 (migration 140) — a day added or re-dated must re-ask the server. */
  /* housing_allowance / housing_distance: 入社時申請's 住宅手当 (migration 153) — エリア and
     amount follow the 直線距離 and the 勤務地's rules. */
  const CTX_INPUTS = ['change_date', 'home_distance', 'old_mode', 'new_mode', 'old_distance', 'new_distance',
                      'daily_allowances', 'departure_date', 'new_work_location', 'housing_allowance', 'housing_distance'];
  const watchedCtxInputs = useWatch({
    control, name: contextFields.length ? CTX_INPUTS : ['__noop_ctx__'],
  });
  /* ANY input, not the first one. Gating on change_date alone meant a 徒歩・自転車・車
     applicant — who fills in 自宅から会社までの距離 and no 変更日 — never triggered the
     fetch at all, so 通勤手当（距離別） sat at 0円 while the server would have paid
     4,200. The inputs are independent: 変更日 drives the day counts, 距離 drives the
     allowance, and either alone is worth asking about.

     Nothing at all = no request: posting an empty draft on mount only buys a reply
     saying every answer is 0. */
  const ctxInputKey = JSON.stringify(watchedCtxInputs);
  const ctxHasInput = (watchedCtxInputs as unknown[]).some((v) => String(v ?? '').trim() !== '');

  /* 400ms — 距離 is typed digit by digit, and each digit moves 通勤手当. Debounced into
     the QUERY KEY rather than into a setTimeout around the fetch, which is what makes
     the next part possible. */
  const [debouncedCtxKey, setDebouncedCtxKey] = useState(ctxInputKey);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedCtxKey(ctxInputKey), 400);
    return () => clearTimeout(t);
  }, [ctxInputKey]);

  /* A QUERY, not a bare fetch in an effect. The first version posted straight from a
     useEffect, which left no cache entry — so when an admin changed a 距離別通勤手当 band
     or a 勤務地's 支給上限額, the ADMIN_REF_UPDATED event had nothing to invalidate and an
     open form kept showing the old 通勤手当 and 支給額 until the applicant happened to
     retype a date. As a query it is reachable: SSEProvider's `commute` scope lists
     ['commute','context'] and the refetch picks up the new rates.

     Never authority — the server recomputes the whole context on write and overwrites
     whatever the client sent, so this only ever decides what is DISPLAYED. */
  const { data: ctxData } = useQuery({
    queryKey: ['commute', 'context', debouncedCtxKey],
    queryFn:  async () => (await apiClient.post('/commute/context', getValues())).data,
    enabled:  contextFields.length > 0 && ctxHasInput,
    staleTime: 5 * 60 * 1000,
    /* A failed preview leaves the last values alone rather than zeroing them — the
       server's own calculation on submit is what counts. */
    retry: false,
  });

  useEffect(() => {
    if (!ctxData) return;
    const row = ctxData as Record<string, unknown>;
    for (const name of contextFields) {
      const v = row[name];
      if (typeof v === 'number') {
        setValue(name as never, v as never, { shouldDirty: false, shouldValidate: false });
      }
    }
    /* A computed select (入社時申請's エリア) takes its value straight from the server's
       answer — '' while undecided, so a stale エリア never lingers. */
    for (const f of allLeaves) {
      if (f.type === 'select' && (f as { computed?: boolean }).computed && typeof row[f.name] === 'string') {
        setValue(f.name as never, row[f.name] as never, { shouldDirty: false, shouldValidate: false });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctxData, contextFields.length]);

  /* The field the admin marked as this phase's headline amount. One per schema by
     construction (the builder makes it single-select), so the last one wins if a
     hand-edited schema ever carries two. */
  const amountFieldName = useMemo(
    () => allLeaves.filter((f) => f.type === 'number' && (f as { amount_field?: boolean }).amount_field)
                   .map((f) => f.name).pop() ?? null,
    [allLeaves],
  );
  const watchedAmount = useWatch({ control, name: amountFieldName ?? '__noop_amount__' });

  const ownKeys = custom?.ownKeys ?? [];
  const watchedOwn = useWatch({ control, name: ownKeys.length ? [...ownKeys] : ['__noop_own__'] }) as unknown[];
  const ownValue = useMemo(
    () => Object.fromEntries(ownKeys.map((k, i) => [k, watchedOwn[i]])) as Record<string, unknown>,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [JSON.stringify(watchedOwn)],
  );
  const onBodyChange = (patch: Record<string, unknown>) => {
    Object.entries(patch).forEach(([k, v]) => setValue(k as never, v as never, { shouldDirty: true }));
    /* The headline amount (route preview, amount chip) follows the body live. The
       server recomputes it on submit. */
    if (custom?.amount && amountFieldName) {
      const next = custom.amount({ ...ownValue, ...patch }, customPhase, customSettings, authUser?.daily_allowance_rate ?? null);
      setValue(amountFieldName as never, next as never, { shouldDirty: false });
    }
  };
  const lastSentAmountRef = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    if (!onAmountChange || !amountFieldName) return;
    const n = Number(watchedAmount);
    const next = Number.isFinite(n) && String(watchedAmount ?? '').trim() !== '' ? n : null;
    /* 600ms: long enough that typing 35980 is one request rather than five, short
       enough that the route has changed by the time the eye moves to it. */
    const t = setTimeout(() => {
      if (lastSentAmountRef.current === next) return;
      lastSentAmountRef.current = next;
      onAmountChange(next);
    }, 600);
    return () => clearTimeout(t);
  }, [watchedAmount, amountFieldName, onAmountChange]);

  const conditionalSources = useMemo(
    () => Array.from(new Set(allLeaves.map((f) => f.conditional_on?.field).filter(Boolean))) as string[],
    [allLeaves],
  );
  const watchedConds = useWatch({ control, name: conditionalSources.length ? conditionalSources : ['__noop__'] });

  const activeFields: FormField[] = useMemo(() => {
    if (conditionalSources.length === 0) return allLeaves;
    const sourceMap: Record<string, unknown> = {};
    conditionalSources.forEach((name, i) => {
      sourceMap[name] = (watchedConds as unknown[])[i];
    });
    /* Same rule as every read view and the server (fieldVisibility.conditionMet) — a second
       copy here is how the read views drifted out of step with the form. */
    return allLeaves.filter((f) => !f.conditional_on || conditionMet(f.conditional_on, sourceMap));
  }, [allLeaves, watchedConds, conditionalSources]);

  // Names of currently-visible leaf fields — drives both conditional rendering
  // and which group children show inside their box.
  const activeNameSet = useMemo(() => new Set(activeFields.map((f) => f.name)), [activeFields]);

  // A field hidden because its conditional_on isn't met must NOT block submit via
  // its `required` rule. Unregister every leaf that's currently condition-hidden
  // so RHF stops validating it; it re-registers when its condition becomes true.
  // (Fields hidden only via `hidden:true` stay active — e.g. computed totals.)
  //
  // keepDefaultValue MUST stay true. A conditional field is hidden at mount (its
  // condition is off), so this effect unregistered it immediately — and with
  // keepDefaultValue:false that threw away the 初期値 seeded from the schema. The
  // field then appeared EMPTY the moment its condition turned on, which read as
  // "テンプレートで初期値を入力しても反映されない". Dropping the VALUE is still right
  // (a hidden field is not applicable, so it must not submit a stale entry); it is
  // the DEFAULT that has to survive, because the default is the schema's, not the
  // user's.
  useEffect(() => {
    const inactive = allLeaves.filter((f) => f.conditional_on && !activeNameSet.has(f.name));
    if (inactive.length) unregister(inactive.map((f) => f.name) as never, { keepValue: false, keepDefaultValue: true });
  }, [activeNameSet, allLeaves, unregister]);

  /* ...and re-seed on the way back in, rather than trusting RHF to restore the
     default on re-register. This is the observable half: when a conditional field
     becomes visible and holds nothing, its schema 初期値 is written in.

     Guarded on "holds nothing" so it can never overwrite a real value — e.g. one
     restored from a draft, or copied from the 稟議. Hiding clears the value
     (keepValue:false above), so in practice a field that is hidden and shown again
     comes back with its default, which is the same thing a fresh form shows. */
  const seededOnShowRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const today = new Date().toISOString().slice(0, 10);
    allLeaves.forEach((f) => {
      if (!f.conditional_on || f.default_value == null) return;
      if (!activeNameSet.has(f.name)) { seededOnShowRef.current.delete(f.name); return; }
      if (seededOnShowRef.current.has(f.name)) return;
      seededOnShowRef.current.add(f.name);
      const current = getValues(f.name as never) as unknown;
      if (current === undefined || current === null || current === '') {
        const val = f.default_value === '__today__' ? today : f.default_value;
        setValue(f.name as never, val as never, { shouldDirty: false });
      }
    });
  }, [activeNameSet, allLeaves, getValues, setValue]);

  const sumSources = useMemo<SumSource[]>(() => {
    const computedTargets = new Set(
      activeFields.filter((f) => f.type === 'number' && f.computed).map((f) => f.name),
    );
    const sources: SumSource[] = [];

    activeFields.forEach((field) => {
      if (field.sum_target && computedTargets.has(field.sum_target)) {
        sources.push({ watchName: field.name, targetName: field.sum_target, kind: 'field' });
      }

      if (field.type === 'repeat_group') {
        (field.fields ?? []).forEach((child) => {
          if ((child.type === 'number' || child.type === 'allowance_days' || child.type === 'select') && child.sum_target && computedTargets.has(child.sum_target)) {
            sources.push({
              watchName: field.name,
              targetName: child.sum_target,
              kind: 'repeat_group',
              childName: child.name,
              childCond: child.conditional_on,
            });
          }
        });
      }

      // route_entry stores [{fare, ...}] — sum_target+sum_field on the computed field declares the link
      if (field.type === 'route_entry') {
        activeFields.forEach((cf) => {
          if (cf.computed && cf.sum_target === field.name && cf.sum_field) {
            sources.push({
              watchName: field.name,
              targetName: cf.name,
              kind: 'repeat_group',
              childName: cf.sum_field,
            });
          }
        });
      }
    });

    return sources;
  }, [activeFields]);

  /* ── Server validation errors → red fields ─────────────────────────────────
     apiClient broadcasts a 400's per-field list (utils/fieldErrors.ts). Each error
     marks its top-level field (react-hook-form, same red ring as client errors) and,
     for 明細, the exact cell. The banner lists every message, because some targets
     are hidden computed fields with no box of their own. An edit clears that field's
     mark; the next submit clears the rest. */
  const [serverCells, setServerCells] = useState<Record<string, string>>({});
  const leafNames = useMemo(() => new Set([...allLeaves.map((f) => f.name), ...(custom?.ownKeys ?? [])]), [allLeaves, custom]);

  const scrollToFirstError = () => requestAnimationFrame(() => {
    /* Innermost marked element: a custom body nests problems (外出 card ⊃ leg), and the
       card's first input is not the thing to fix. Focus only real field errors. */
    const all = [...document.querySelectorAll<HTMLElement>('[data-field-error="true"], [data-problem="true"]')];
    const el = all.find((e) => !e.querySelector('[data-problem="true"]')) ?? all[0];
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (el.dataset.fieldError) el.querySelector<HTMLElement>('input, textarea, select')?.focus({ preventScroll: true });
  });

  useEffect(() => {
    const onErrors = (e: Event) => {
      const list = ((e as CustomEvent).detail ?? []) as ServerFieldError[];
      const mine = list.filter((x) => leafNames.has(topField(x.field)));
      if (mine.length === 0) return;                    // another form's errors
      const byTop = new Map<string, string[]>();
      const cells: Record<string, string> = {};
      for (const x of mine) {
        const msg = errorText(x, lang);
        const top = topField(x.field);
        byTop.set(top, [...(byTop.get(top) ?? []), msg]);
        if (x.field !== top) cells[x.field] = msg;
      }
      byTop.forEach((msgs, top) => setError(top, { type: 'server', message: msgs.join(' / ') }));
      setServerCells(cells);
      if (mine.some((x) => custom?.ownKeys?.includes(topField(x.field)))) setShowBodyProblems(true);
      setValidationMsg([
        lang === 'en' ? 'Please fix the highlighted fields:' : '次の項目を修正してください：',
        ...mine.map((x) => `・${errorText(x, lang)}`),
      ].join('\n'));
      scrollToFirstError();
    };
    window.addEventListener(FIELD_ERRORS_EVENT, onErrors);
    return () => window.removeEventListener(FIELD_ERRORS_EVENT, onErrors);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leafNames, lang, setError]);

  useEffect(() => {
    const sub = watch((_v, { name }) => {
      if (!name) return;
      const top = topField(name);
      if (getFieldState(top).error?.type === 'server') clearErrors(top);
    });
    return () => sub.unsubscribe();
  }, [watch, getFieldState, clearErrors]);

  const cellErrorApi = useMemo(() => ({
    get: (path: string) => serverCells[path],
    clear: (path: string) => setServerCells((prev) => {
      if (!(path in prev)) return prev;
      const next = { ...prev }; delete next[path]; return next;
    }),
  }), [serverCells]);

  const handleFormSubmit = async (data: Record<string, unknown>) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setValidationMsg(null);
    setServerCells({});
    const bodyProblems = custom?.problems?.(ownValue, customPhase, customSettings) ?? [];
    if (bodyProblems.length > 0) {
      submittingRef.current = false;
      setShowBodyProblems(true);
      setValidationMsg([
        lang === 'en' ? 'Please fix the highlighted items:' : '次の項目を修正してください：',
        ...bodyProblems.slice(0, 8).map((p) => `・${lang === 'en' ? p.en : p.ja}`),
        ...(bodyProblems.length > 8 ? [lang === 'en' ? `…and ${bodyProblems.length - 8} more` : `…ほか${bodyProblems.length - 8}件`] : []),
      ].join('\n'));
      gotoProblem(bodyProblems[0].path);  // straight to the exact field blocking the submit
      return;
    }
    try {
      await onSubmit({
        template_id: template.id,
        stage: isSettlementPhase ? 'SETTLEMENT' : 'RINGI',
        form_data: data,
      });
    } finally {
      submittingRef.current = false;
    }
  };

  const handleInvalid = () => {
    setValidationMsg(lang === 'en'
      ? 'Please fix the highlighted fields before submitting.'
      : '入力内容に不備があります。赤いフィールドを確認してください。'
    );
    // Wait for the error state to paint (data-field-error attrs appear), then
    // scroll to the first errored field in document order and focus its input.
    scrollToFirstError();
  };

  const handleDraftClick = async () => {
    if (!onDraft) return;
    setIsDrafting(true);
    try {
      await onDraft({
        template_id: template.id,
        stage: isSettlementPhase ? 'SETTLEMENT' : 'RINGI',
        form_data: getValues() as Record<string, unknown>,
      });
    } finally {
      setIsDrafting(false);
    }
  };

  if (!activeSchema?.fields) {
    return (
      <div className="card text-center text-warmgray-400 py-12">
        Form template could not be loaded.
      </div>
    );
  }

  // Render a single leaf field (used at top level and inside group boxes).
  const renderLeaf = (field: FormField) => (
    <div key={field.name} className={fieldColSpanClass(field)}>
      {/* spacer — holds empty columns so the next field starts where the designer wants it.
          A 12-column grid reflows greedily: 3+3+4 leaves 2 columns, the next 3-wide field
          cannot fit and drops to its own line, and the form reads as a staircase. A spacer
          makes that gap deliberate instead of emergent. It carries no value, no label and no
          validation — it is layout, expressed as data like everything else in a form here. */}
      {field.type === 'spacer' ? null : field.type === 'header' ? (
        <div className="flex items-center gap-3 py-1">
          <div className="flex flex-col gap-0.5 min-w-0">
            <span className="text-sm font-bold text-warmgray-700 leading-tight">{field.label}</span>
            {field.helper_text && (
              <span className="text-xs text-warmgray-400">{field.helper_text}</span>
            )}
          </div>
          <div className="flex-1 h-px bg-warmgray-200/70" />
        </div>
      ) : (
        <StandardInput
          field={field as never}
          register={register}
          setValue={setValue}
          watch={watch}
          error={errors[field.name]}
          initialValue={
            field.type === 'file'
              ? (defaultValues?.[field.name] as string | undefined)
              : undefined
          }
        />
      )}
    </div>
  );

  return (
    <CellErrorContext.Provider value={cellErrorApi}>
    <form
      onSubmit={handleSubmit(handleFormSubmit, handleInvalid)}
      /* IMPLICIT SUBMISSION. A browser submits a form when Enter is pressed in any
         single-line input, so 金額 + Enter fired the whole 申請 — no confirmation step,
         straight to POST and navigate away, with the half-filled page gone. Reported on
         接待交際費 and 立替, but every template and the 精算 form render through THIS form,
         so the guard belongs here and nowhere else. (TransportationForm uses no <form> at
         all, which is why it was never affected. Login.tsx keeps Enter on purpose.)

         Enter stays alive wherever it means something, which is what the three exclusions
         below are for — they are not defensive padding:
           • isComposing — Enter confirms an IME conversion. Swallowing it would break
             Japanese input in every field.
           • BUTTON / A — preventDefault on keydown suppresses the synthetic click, so
             excluding them is what keeps 申請する, 下書き保存, 行を追加 and keyboard-only
             users working.
           • TEXTAREA / contenteditable — Enter is a newline. */
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
        const el = e.target as HTMLElement;
        if (el.tagName === 'TEXTAREA' || el.tagName === 'BUTTON' || el.tagName === 'A') return;
        if (el.isContentEditable) return;
        e.preventDefault();
      }}
      className="card space-y-6"
    >
      <FormTitleHeader
        code={template.code}
        titleJa={template.title_ja}
        titleEn={template.title}
        subtitle={isSettlementPhase ? '精算フェーズ / Settlement' : '稟議フェーズ / Ringi'}
      />

      {validationMsg && (
        <div className="flex items-start gap-2.5 px-4 py-3 rounded-xl bg-red-50/80 border border-red-200/70 text-red-700 text-sm animate-fade-up">
          <svg className="w-4 h-4 mt-0.5 shrink-0 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z"/></svg>
          <span className="whitespace-pre-line">{validationMsg}</span>
          <button type="button" onClick={() => setValidationMsg(null)} className="ml-auto text-red-400 hover:text-red-600 shrink-0">✕</button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-12 gap-x-6 gap-y-5">
        {allFields.map((field) => {
          // Visual group box — renders its visible children in a nested grid.
          if (field.type === 'field_group') {
            /* map_link (経路地図) is detail-only: server-built, nothing to enter here. */
            const kids = (field.fields ?? []).filter((c) => !c.hidden && c.type !== 'map_link' && activeNameSet.has(c.name));
            if (kids.length === 0) return null;
            return (
              <fieldset key={field.name} className="col-span-1 md:col-span-12 rounded-2xl border border-warmgray-200/70 bg-white/40 px-4 pt-2 pb-4">
                {field.label && (
                  <legend className="px-2 text-xs font-bold uppercase tracking-widest text-warmgray-500">{field.label}</legend>
                )}
                {field.helper_text && <p className="text-[11px] text-warmgray-400 mb-2 px-2">{field.helper_text}</p>}
                <div className="grid grid-cols-1 md:grid-cols-12 gap-x-6 gap-y-5">
                  {kids.map(renderLeaf)}
                </div>
              </fieldset>
            );
          }
          if (field.hidden || field.type === 'map_link' || !activeNameSet.has(field.name)) return null;
          return renderLeaf(field);
        })}
      </div>

      {Body && (
        <Body value={ownValue} onChange={onBodyChange} phase={customPhase} settings={customSettings as never}
          showProblems={showBodyProblems} onShowProblems={() => setShowBodyProblems(true)} />
      )}

      {sumSources.length > 0 && (
        <SumWatcher
          control={control}
          setValue={setValue}
          sources={sumSources}
        />
      )}

      <div className="pt-4 border-t border-white/30 flex items-center justify-between">
        {onDraft ? (
          <button
            type="button"
            className="btn-ghost text-sm flex items-center gap-1.5"
            disabled={isDrafting || isSubmitting || disabled}
            onClick={handleDraftClick}
          >
            {isDrafting ? (
              <svg className="animate-spin w-3.5 h-3.5" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
              </svg>
            ) : (
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M17 3H5a2 2 0 00-2 2v14l4-4h10a2 2 0 002-2V5a2 2 0 00-2-2z" />
              </svg>
            )}
            {isDrafting ? `${t('btn_save')}...` : (draftLabel ?? t('btn_draft'))}
          </button>
        ) : (
          <span />
        )}

        <div className="flex items-center gap-3">
          <p className="text-[11px] text-warmgray-400 hidden sm:block">
            {onDraft && (draftHint ?? t('draft_hint'))}
          </p>
          <button
            type="submit"
            className="btn-primary"
            disabled={isSubmitting || disabled}
          >
            {isSubmitting ? (
              <>
                <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                </svg>
                {t('loading')}
              </>
            ) : submitLabel ? (
              submitLabel
            ) : isSettlementPhase ? (
              t('btn_settle_submit')
            ) : (
              t('btn_submit')
            )}
          </button>
        </div>
      </div>
    </form>
    </CellErrorContext.Provider>
  );
}
