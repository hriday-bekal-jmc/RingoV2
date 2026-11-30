import { useState, useMemo, useCallback, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import apiClient from '../../services/apiClient';
import { rateOn, type RateRow } from '../../utils/dailyRates';
import { useLang } from '../../context/LanguageContext';
import NumberInput from './NumberInput';
import { useAuth } from '../../context/AuthContext';
import CalendarPicker from './CalendarPicker';
import CustomSelect from './CustomSelect';
import TripToggle from './TripToggle';
import FormTitleHeader from './FormTitleHeader';
import FileUploadInput from './FileUploadInput';
import EvidenceInput from './EvidenceInput';

// ── Exported types ─────────────────────────────────────────────────────────────

export interface TransportRoute {
  id: string;
  mode?: string;        // transport mode value (e.g. 'train', 'taxi') — optional
  mode_custom?: string; // free-text label when mode === 'other' (legacy data)
  from_station: string;
  to_station: string;
  fare: number;
  round_trip?: boolean; // 往復 → the entered fare counts twice
  /** 証拠添付 for THIS leg — newline-joined, see utils/evidenceValue.ts. */
  proof?: string;
}

export const TRANSPORT_MODE_OPTIONS = [
  { value: 'train', label_ja: '電車',     label_en: 'Train' },
  { value: 'bus',   label_ja: 'バス',     label_en: 'Bus' },
  { value: 'taxi',  label_ja: 'タクシー', label_en: 'Taxi' },
];

/**
 * A single daily expense entry.
 * Named fields preserved for backward-compat with existing saved applications.
 * Index signature allows schema-driven fields with any name.
 */
export interface TransportEntry {
  id: string;
  // Known field names — kept for backward compat with existing saved data
  date?: string;
  destination?: string;
  purpose?: string;
  routes?: TransportRoute[];
  allowance_days?: number;
  other_expense?: number;
  note?: string;
  // Dynamic schema-defined fields
  [key: string]: unknown;
}

export interface TransportFormData {
  title: string;
  entries: TransportEntry[];
  transport_total: number;
  allowance_total: number;
  other_total: number;
  grand_total: number;
}

// ── Props — matches DynamicForm interface shape ────────────────────────────────

interface SchemaField {
  name: string;
  label: string;
  label_en?: string;
  type: string;
  required?: boolean;
  placeholder?: string;
  /** True = renders inside per-day entry section */
  entry_field?: boolean;
  validation?: { min?: number; max?: number; maxlength?: number };
  options?: { value: string; label_ja: string; label_en: string }[];
  /** allowance_days: 'user_role' (default) = from allowance_rates table; 'custom' = custom_rate ¥/day */
  rate_source?: 'user_role' | 'custom';
  custom_rate?: number;
  /** route_entry: show copy-return button. Default true when undefined */
  show_copy_return?: boolean;
  /** route_entry: show a per-route 片道/往復 toggle (往復 doubles the fare) */
  show_round_trip?: boolean;
  /** route_entry: a 証拠 slot on each leg — the 乗換案内 URL that proves its fare. */
  show_proof?: boolean;
  /** route_entry: show mode selector per route row. Options array defines choices */
  show_mode?: boolean;
  /** evidence: which attach buttons to offer. Unset = all three. */
  evidence_kinds?: ('image' | 'file' | 'url')[];
  /** evidence: cap on how many items one field may hold. Unset = unlimited. */
  max_items?: number;
  /** Hint shown under the input. */
  helper_text?: string;
  /** file: Drive folder category for uploaded files */
  file_category?: string;
  /** file: accepted extensions, comma-separated (e.g. ".pdf,.jpg,.png") */
  accept?: string;
}

interface Template {
  id: string;
  code?: string;
  title?: string | null;
  title_ja: string;
  description_ja?: string | null;
  description_en?: string | null;
  schema_definition?: { fields: SchemaField[] };
}

interface TransportationFormProps {
  template: Template;
  onSubmit: (data: { template_id: string; stage: string; form_data: TransportFormData }) => Promise<void>;
  onDraft?: (data: { template_id: string; stage: string; form_data: TransportFormData }) => Promise<void>;
  /** Label of the onDraft button — 「一時保存」 on a returned application. */
  draftLabel?: string;
  disabled?: boolean;
  defaultValues?: Partial<TransportFormData>;
}

// ── Fallback entry fields (used when migration 036 hasn't run yet) ─────────────

const FALLBACK_ALLOWANCE_OPTIONS = [
  { value: '0',   label_ja: '0',   label_en: '0' },
  { value: '0.5', label_ja: '0.5', label_en: '0.5' },
  { value: '1',   label_ja: '1',   label_en: '1' },
];

const FALLBACK_ENTRY_FIELDS: SchemaField[] = [
  { name: 'date',           label: '日付',         label_en: 'Date',             type: 'date',          required: true,  entry_field: true },
  { name: 'destination',    label: '訪問先',       label_en: 'Visit destination', type: 'text',         required: true,  entry_field: true },
  { name: 'purpose',        label: '用務',         label_en: 'Business / duty',  type: 'text',          required: false, entry_field: true },
  { name: 'routes',         label: '交通費',       label_en: 'Routes',           type: 'route_entry',   required: false, entry_field: true, show_mode: true, show_round_trip: true, options: TRANSPORT_MODE_OPTIONS },
  { name: 'allowance_days', label: '日当支給日数', label_en: 'Allowance Days',   type: 'allowance_days',required: false, entry_field: true, options: FALLBACK_ALLOWANCE_OPTIONS },
  { name: 'other_expense',  label: 'その他費用',   label_en: 'Other Expenses',   type: 'number',        required: false, entry_field: true, validation: { min: 0 } },
  { name: 'note',           label: '備考',         label_en: 'Note',             type: 'text',          required: false, entry_field: true },
];

// ── Helpers ────────────────────────────────────────────────────────────────────

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

function autoTitle(): string {
  const d = new Date();
  return `${d.getFullYear()}年${d.getMonth() + 1}月分`;
}

function newRoute(): TransportRoute {
  return { id: crypto.randomUUID(), mode: '', from_station: '', to_station: '', fare: 0, round_trip: false };
}

// A route's contribution to the total — 往復 (round trip) counts the fare twice.
function routeFare(r: TransportRoute): number {
  return (Number(r.fare) || 0) * (r.round_trip ? 2 : 1);
}

function newEntry(entryFields: SchemaField[]): TransportEntry {
  const e: TransportEntry = { id: crypto.randomUUID() };
  for (const f of entryFields) {
    switch (f.type) {
      case 'date':          e[f.name] = todayStr(); break;
      case 'route_entry':   e[f.name] = [newRoute()]; break;
      case 'allowance_days':e[f.name] = 0; break;
      case 'number':        e[f.name] = 0; break;
      default:              e[f.name] = ''; break;
    }
  }
  return e;
}

function findFieldByType(fields: SchemaField[], type: string): SchemaField | undefined {
  return fields.find((f) => f.type === type);
}

function entryRoutes(e: TransportEntry, entryFields: SchemaField[]): TransportRoute[] {
  const rf = findFieldByType(entryFields, 'route_entry');
  if (!rf) return [];
  return (e[rf.name] as TransportRoute[] | undefined) ?? [];
}

function entryFare(e: TransportEntry, entryFields: SchemaField[]): number {
  // Sum each route's contribution (往復 routes count twice — see routeFare).
  return entryRoutes(e, entryFields).reduce((s, r) => s + routeFare(r), 0);
}

function getAllowanceRate(field: SchemaField, userDailyRate: number | null): number {
  if (field.rate_source === 'custom' && field.custom_rate != null) return field.custom_rate;
  return userDailyRate ?? 0;
}

/** 日当 for a DATE — the rate in effect that day (migration 140); the server reprices
 *  every entry the same way on submit, so this is the preview of that. */
type RateFor = (date?: string) => number | null;

function entryDate(e: TransportEntry, entryFields: SchemaField[]): string | undefined {
  const df = findFieldByType(entryFields, 'date');
  return df ? (e[df.name] as string | undefined) : undefined;
}

function entryAllowanceAmt(e: TransportEntry, entryFields: SchemaField[], rateFor: RateFor): number {
  const af = findFieldByType(entryFields, 'allowance_days');
  if (!af) return 0;
  return Number(e[af.name] ?? 0) * getAllowanceRate(af, rateFor(entryDate(e, entryFields)));
}

function entryOtherAmt(e: TransportEntry, entryFields: SchemaField[]): number {
  // Find first number field that is not computed/sum_target
  const nf = entryFields.find((f) => f.type === 'number');
  if (!nf) return 0;
  return Math.max(0, Number(e[nf.name] ?? 0) || 0);
}

function calcTotals(
  entries: TransportEntry[],
  entryFields: SchemaField[],
  rateFor: RateFor,
): { transport_total: number; allowance_total: number; other_total: number; grand_total: number } {
  let transport_total = 0;
  let allowance_total = 0;
  let other_total = 0;
  for (const e of entries) {
    transport_total += entryFare(e, entryFields);
    allowance_total += entryAllowanceAmt(e, entryFields, rateFor);
    other_total     += entryOtherAmt(e, entryFields);
  }
  return { transport_total, allowance_total, other_total, grand_total: transport_total + allowance_total + other_total };
}

function entrySubtotal(e: TransportEntry, entryFields: SchemaField[], rateFor: RateFor): number {
  return entryFare(e, entryFields) + entryAllowanceAmt(e, entryFields, rateFor) + entryOtherAmt(e, entryFields);
}

function yen(n: number): string {
  return `¥${n.toLocaleString('ja-JP')}`;
}

// ── Validation ─────────────────────────────────────────────────────────────────

interface EntryErrors {
  [fieldName: string]: string;
}

// ── Main Component ─────────────────────────────────────────────────────────────

export default function TransportationForm({
  template,
  onSubmit,
  onDraft,
  draftLabel,
  disabled = false,
  defaultValues,
}: TransportationFormProps) {
  const { lang } = useLang();
  const { user } = useAuth();

  const dailyRate = user?.daily_allowance_rate ?? null;
  /* Dated 日当 changes (「11/21〜 2200円」): each entry previews at the rate on its 日付. */
  const { data: rateData } = useQuery<{ history?: RateRow[] }>({
    queryKey: ['myDailyRates'],
    queryFn: async () => (await apiClient.get('/allowance-rates')).data,
    staleTime: 5 * 60 * 1000,
  });
  const rateHistory = rateData?.history;
  const rateFor = useCallback<RateFor>(
    (date) => rateOn(date, dailyRate, rateHistory ?? []),
    [dailyRate, rateHistory],
  );

  // ── Schema field split ────────────────────────────────────────────────────
  const allSchemaFields = template.schema_definition?.fields ?? [];
  const headerFields = useMemo(
    () => {
      const hf = allSchemaFields.filter((f) => !f.entry_field);
      // If no header fields in schema, fall back to title-only
      return hf.length > 0 ? hf : [
        { name: 'title', label: '件名', label_en: 'Subject', type: 'text', required: true, placeholder: '例）2025年5月分' } as SchemaField,
      ];
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [template.schema_definition],
  );

  const entryFields = useMemo(
    () => {
      const ef = allSchemaFields.filter((f) => !!f.entry_field);
      // Fall back to hardcoded defaults if migration 036 hasn't run yet
      return ef.length > 0 ? ef : FALLBACK_ENTRY_FIELDS;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [template.schema_definition],
  );

  // Find named fields by type for UI rendering
  const routeField     = useMemo(() => findFieldByType(entryFields, 'route_entry'),   [entryFields]);
  const allowanceField = useMemo(() => findFieldByType(entryFields, 'allowance_days'),[entryFields]);
  const dateField      = useMemo(() => entryFields.find((f) => f.type === 'date'),    [entryFields]);
  const destField      = useMemo(
    () => entryFields.find((f) => f.name === 'destination') ??
          entryFields.find((f) => f.type === 'text'),
    [entryFields],
  );

  // ── State ─────────────────────────────────────────────────────────────────
  const [entries, setEntries] = useState<TransportEntry[]>(
    defaultValues?.entries ?? [],
  );
  const [currentEntry, setCurrentEntry] = useState<TransportEntry>(() => newEntry(entryFields));
  // id of the saved entry currently loaded into the editor (null = adding new)
  const [editingId, setEditingId] = useState<string | null>(null);
  const [headerData, setHeaderData] = useState<Record<string, string>>(() => {
    // Subject defaults to the current 年月分 (e.g. 2026年7月分) — editable by the user.
    return { title: defaultValues?.title ?? autoTitle() };
  });
  const [errors, setErrors] = useState<EntryErrors>({});
  const [validationMsg, setValidationMsg] = useState<string | null>(null);
  const [isDrafting, setIsDrafting] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const entryFormRef = useRef<HTMLDivElement>(null);

  // Scroll the entry-input form into view (used when editing a row, and when a
  // validation error needs the user's attention). Then focus the first errored
  // field so the reason for a failed save is obvious.
  const scrollToEntryForm = useCallback((focusError = false) => {
    requestAnimationFrame(() => {
      entryFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (focusError) {
        const el = entryFormRef.current?.querySelector<HTMLElement>('[data-field-error="true"]');
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el?.querySelector<HTMLElement>('input, textarea, select')?.focus({ preventScroll: true });
      }
    });
  }, []);

  const busy = disabled || isDrafting || isSubmitting;

  // ── Derived ───────────────────────────────────────────────────────────────
  const currentRoutes = useMemo(
    () => routeField ? (currentEntry[routeField.name] as TransportRoute[] | undefined) ?? [] : [],
    [currentEntry, routeField],
  );

  const currentTransportFare = useMemo(
    () => currentRoutes.reduce((s, r) => s + routeFare(r), 0),
    [currentRoutes],
  );

  const currentAllowanceDays = useMemo(
    () => allowanceField ? Number(currentEntry[allowanceField.name] ?? 0) : 0,
    [currentEntry, allowanceField],
  );

  const totals = useMemo(() => calcTotals(entries, entryFields, rateFor), [entries, entryFields, rateFor]);

  const hasDuplicateDate = useMemo(() => {
    if (!dateField) return false;
    const d = currentEntry[dateField.name] as string | undefined;
    // Exclude the entry currently being edited — its own date isn't a conflict.
    return !!d && entries.some((e) => e.id !== editingId && (e[dateField.name] as string) === d);
  }, [entries, currentEntry, dateField, editingId]);

  // Sort saved entries by date ascending (blank dates sink to the end).
  const sortByDateAsc = useCallback((list: TransportEntry[]): TransportEntry[] => {
    if (!dateField) return list;
    return [...list].sort((a, b) => {
      const da = (a[dateField.name] as string) || '9999-99-99';
      const db = (b[dateField.name] as string) || '9999-99-99';
      return da < db ? -1 : da > db ? 1 : 0;
    });
  }, [dateField]);

  // ── Payload builder ───────────────────────────────────────────────────────
  const buildPayload = useCallback(
    (ents: TransportEntry[]): { template_id: string; stage: string; form_data: TransportFormData } => {
      const t = calcTotals(ents, entryFields, rateFor);
      return {
        template_id: template.id,
        stage: 'SETTLEMENT',
        form_data: {
          title: (headerData['title'] as string | undefined) ?? autoTitle(),
          entries: ents,
          ...t,
        },
      };
    },
    [template.id, rateFor, headerData, entryFields],
  );

  // ── Validate current entry ────────────────────────────────────────────────
  const validateEntry = useCallback((): boolean => {
    const errs: EntryErrors = {};
    for (const f of entryFields) {
      if (!f.required) continue;
      const val = currentEntry[f.name];
      if (f.type === 'date' || f.type === 'text') {
        if (!val || !(val as string).trim()) {
          errs[f.name] = lang === 'ja' ? `${f.label}は必須です` : `${f.label_en ?? f.label} is required`;
        }
      }
    }
    // At least one route with from+to if route_entry field present
    if (routeField) {
      const routes = (currentEntry[routeField.name] as TransportRoute[] | undefined) ?? [];
      const hasRoute = routes.some((r) => r.from_station.trim() && r.to_station.trim());
      if (!hasRoute) {
        errs[routeField.name] = lang === 'ja' ? '乗車駅・降車駅を1つ以上入力してください' : 'Enter at least one route';
      }
    }
    setErrors(errs);
    return Object.keys(errs).length === 0;
  }, [currentEntry, entryFields, routeField, lang]);

  // ── 一時保存 (save today's entry to list) ────────────────────────────────
  const handleSaveEntry = useCallback(async () => {
    if (!validateEntry()) {
      setValidationMsg(lang === 'ja' ? '入力内容に不備があります。赤い項目を確認してください。' : 'Please fix the highlighted fields.');
      scrollToEntryForm(true);
      return;
    }
    if (hasDuplicateDate && dateField) {
      setErrors((prev) => ({ ...prev, [dateField.name]: lang === 'ja' ? 'この日付は既に保存されています' : 'This date is already saved' }));
      setValidationMsg(lang === 'ja' ? 'この日付は既に保存されています。日付を変更してください。' : 'This date is already saved.');
      scrollToEntryForm(true);
      return;
    }
    setValidationMsg(null);
    // Editing an existing entry replaces it in place; otherwise append. Always
    // re-sorted by date ascending so the list stays chronological.
    const merged = editingId
      ? entries.map((e) => (e.id === editingId ? currentEntry : e))
      : [...entries, currentEntry];
    const newEntries = sortByDateAsc(merged);
    setEntries(newEntries);
    setCurrentEntry(newEntry(entryFields));
    setEditingId(null);
    setErrors({});
    if (onDraft) {
      setIsDrafting(true);
      try { await onDraft(buildPayload(newEntries)); } finally { setIsDrafting(false); }
    }
  }, [currentEntry, entries, entryFields, validateEntry, onDraft, buildPayload, hasDuplicateDate, dateField, lang, editingId, sortByDateAsc, scrollToEntryForm]);

  // ── Edit a saved entry — load it back into the editor + scroll to it ───────
  const handleEditEntry = useCallback((entry: TransportEntry) => {
    setCurrentEntry({ ...entry });
    setEditingId(entry.id);
    setErrors({});
    setValidationMsg(null);
    scrollToEntryForm();
  }, [scrollToEntryForm]);

  const handleCancelEdit = useCallback(() => {
    setCurrentEntry(newEntry(entryFields));
    setEditingId(null);
    setErrors({});
  }, [entryFields]);

  // ── Delete saved entry ────────────────────────────────────────────────────
  const handleDeleteEntry = useCallback((id: string) => {
    setEntries((prev) => prev.filter((e) => e.id !== id));
    if (editingId === id) handleCancelEdit();
  }, [editingId, handleCancelEdit]);

  // ── 下書き保存 (save all as draft) ───────────────────────────────────────
  const isCurrentEntryPartiallyFilled = useCallback((): boolean => {
    // Check if user has touched currentEntry (routes filled, or any text field non-empty)
    if (routeField) {
      const routes = (currentEntry[routeField.name] as TransportRoute[] | undefined) ?? [];
      if (routes.some((r) => r.from_station.trim() || r.to_station.trim())) return true;
    }
    for (const f of entryFields) {
      if (f.type === 'text' || f.type === 'date') {
        const val = (currentEntry[f.name] as string | undefined) ?? '';
        if (val.trim()) return true;
      }
    }
    return false;
  }, [currentEntry, entryFields, routeField]);

  const handleDraftAll = useCallback(async () => {
    if (!onDraft) return;
    setIsDrafting(true);
    const ents = isCurrentEntryPartiallyFilled() ? [...entries, currentEntry] : entries;
    try { await onDraft(buildPayload(ents)); } finally { setIsDrafting(false); }
  }, [onDraft, entries, currentEntry, buildPayload, isCurrentEntryPartiallyFilled]);

  // ── 申請する (submit all) ─────────────────────────────────────────────────
  const handleSubmit = useCallback(async () => {
    if (entries.length === 0) {
      setValidationMsg(lang === 'ja' ? '明細を1件以上追加してから申請してください。' : 'Add at least one entry before submitting.');
      scrollToEntryForm();
      return;
    }
    setValidationMsg(null);
    setIsSubmitting(true);
    try { await onSubmit(buildPayload(entries)); } finally { setIsSubmitting(false); }
  }, [entries, onSubmit, buildPayload, lang, scrollToEntryForm]);

  // ── Route row helpers ─────────────────────────────────────────────────────
  /* Which legs have the 証拠 chooser open. Keyed on the route id so deleting a leg
     above does not pop someone else's panel open. */
  const [openProof, setOpenProof] = useState<Set<string>>(() => new Set());

  const updateRoute = useCallback((ri: number, updated: TransportRoute) => {
    if (!routeField) return;
    const name = routeField.name;
    setCurrentEntry((p) => ({
      ...p,
      [name]: (p[name] as TransportRoute[]).map((r, i) => (i === ri ? updated : r)),
    }));
  }, [routeField]);

  const deleteRoute = useCallback((ri: number) => {
    if (!routeField) return;
    const name = routeField.name;
    setCurrentEntry((p) => {
      const routes = p[name] as TransportRoute[];
      if (routes.length <= 1) return p;
      return { ...p, [name]: routes.filter((_, i) => i !== ri) };
    });
  }, [routeField]);

  const addRoute = useCallback(() => {
    if (!routeField) return;
    const name = routeField.name;
    setCurrentEntry((p) => ({ ...p, [name]: [...(p[name] as TransportRoute[]), newRoute()] }));
  }, [routeField]);

  const swapRoute = useCallback((ri: number) => {
    if (!routeField) return;
    const name = routeField.name;
    setCurrentEntry((p) => ({
      ...p,
      [name]: (p[name] as TransportRoute[]).map((r, i) =>
        i === ri ? { ...r, from_station: r.to_station, to_station: r.from_station } : r,
      ),
    }));
  }, [routeField]);

  // ── Field change helper ───────────────────────────────────────────────────
  const setEntryField = useCallback((name: string, value: unknown) => {
    setCurrentEntry((p) => ({ ...p, [name]: value }));
  }, []);

  // ── Render entry field ────────────────────────────────────────────────────
  const renderEntryField = (f: SchemaField) => {
    const fieldLabel = (lang === 'en' && f.label_en) ? f.label_en : f.label;
    const hasError = !!errors[f.name];

    switch (f.type) {

      case 'route_entry': {
        return (
          <div key={f.name}>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-warmgray-700 uppercase tracking-wider">
                {fieldLabel}
                {f.required && <span className="text-red-500 ml-0.5">*</span>}
              </span>
              <span className="text-xs font-semibold text-ringo-600 tabular-nums">
                {lang === 'ja' ? '交通費計:' : 'Total:'} {yen(currentTransportFare)}
              </span>
            </div>
            <div className="space-y-2.5 rounded-xl border border-ringo-100 bg-ringo-50/40 p-3">
              {currentRoutes.map((route, ri) => (
                <div key={route.id} className="flex flex-col gap-1.5">
                  {/* Mode selector row (only when show_mode: true; falls back to TRANSPORT_MODE_OPTIONS) */}
                  {f.show_mode && (
                    /* flex-wrap for the same reason as the leg row below: the select is
                       w-full on a phone, so 「その他」's text input had no room beside it. */
                    <div className="flex flex-wrap items-center gap-2">
                      <CustomSelect
                        value={route.mode ?? ''}
                        onChange={(val) => updateRoute(ri, { ...route, mode: val, mode_custom: val !== 'other' ? undefined : route.mode_custom })}
                        disabled={busy}
                        placeholder={lang === 'en' ? 'Mode' : '交通手段'}
                        options={(f.options && f.options.length > 0 ? f.options : TRANSPORT_MODE_OPTIONS)
                          .map((o) => ({ value: o.value, label: (lang === 'en' ? o.label_en : o.label_ja) ?? o.value }))}
                        className="text-xs w-full sm:w-auto"
                      />
                      {route.mode === 'other' && (
                        <input
                          type="text"
                          value={route.mode_custom ?? ''}
                          onChange={(e) => updateRoute(ri, { ...route, mode_custom: e.target.value })}
                          placeholder={lang === 'en' ? 'Specify transport' : '交通手段を入力'}
                          disabled={busy}
                          className="input w-full sm:flex-1 min-w-0 text-xs"
                        />
                      )}
                    </div>
                  )}
                  {/* From / swap / to, then fare / delete.

                      Wraps to two lines below `sm`. As one row it did not fit a phone:
                      the swap button, the fare box and the gaps are ~150px of fixed
                      width, leaving the two station inputs about 42px each at 320px —
                      one character wide. Giving the fare the full width on its own
                      line is also what makes a long amount readable. */}
                  <div className="flex flex-wrap items-center gap-1.5 md:gap-2">
                    <div className="flex w-full items-center gap-1.5 md:gap-2 min-w-0 sm:w-auto sm:flex-1">
                    <input
                      type="text"
                      value={route.from_station}
                      onChange={(e) => updateRoute(ri, { ...route, from_station: e.target.value })}
                      placeholder={lang === 'ja' ? '乗車駅 / 出発地' : 'From'}
                      disabled={busy}
                      className="input flex-1 min-w-0 text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => swapRoute(ri)}
                      disabled={busy}
                      title={lang === 'ja' ? '乗降を入替' : 'Swap'}
                      className="shrink-0 w-8 h-8 flex items-center justify-center rounded-lg border border-warmgray-300 bg-white text-warmgray-400 hover:text-ringo-600 hover:border-ringo-300 transition-colors disabled:opacity-40"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
                      </svg>
                    </button>
                    <input
                      type="text"
                      value={route.to_station}
                      onChange={(e) => updateRoute(ri, { ...route, to_station: e.target.value })}
                      placeholder={lang === 'ja' ? '降車駅 / 到着地' : 'To'}
                      disabled={busy}
                      className="input flex-1 min-w-0 text-sm"
                    />
                    </div>
                    <div className="flex w-full items-center gap-1.5 md:gap-2 sm:w-auto">
                    <div className="relative flex-1 min-w-0 sm:flex-none sm:w-24 md:w-28">
                      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-warmgray-400 pointer-events-none">¥</span>
                      <NumberInput
                        value={route.fare === 0 ? '' : route.fare}
                        onChange={(v) => updateRoute(ri, { ...route, fare: v === '' ? 0 : v })}
                        placeholder="0"
                        disabled={busy}
                        className="input pl-6 w-full text-sm"
                      />
                    </div>
                    {currentRoutes.length > 1 && (
                      <button
                        type="button"
                        onClick={() => deleteRoute(ri)}
                        disabled={busy}
                        className="shrink-0 w-7 h-7 flex items-center justify-center rounded-lg text-warmgray-400 hover:text-red-500 hover:bg-red-50 transition-colors disabled:opacity-30"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                        </svg>
                      </button>
                    )}
                    </div>{/* /fare + delete */}
                  </div>
                  {/* 片道 / 往復 toggle — 往復 doubles this route's fare */}
                  {f.show_round_trip && (
                    <div className="flex items-center gap-2">
                      <TripToggle roundTrip={!!route.round_trip} disabled={busy} onChange={(v) => updateRoute(ri, { ...route, round_trip: v })} />
                      {route.round_trip && route.fare > 0 && (
                        <span className="text-[11px] text-ringo-600 font-semibold tabular-nums">= {yen(routeFare(route))}</span>
                      )}
                    </div>
                  )}
                  {/* 証拠 for this leg, collapsed behind one small button so a five-leg
                      day stays readable. Opens automatically once anything is attached,
                      because that is when 追加 and 削除 are wanted. */}
                  {f.show_proof && (
                    openProof.has(route.id) || (route.proof ?? '') !== '' ? (
                      <div className="pl-1 border-l-2 border-ringo-200">
                        <EvidenceInput
                          value={route.proof ?? ''}
                          onChange={(v) => updateRoute(ri, { ...route, proof: v })}
                          fieldName={`${f.name}.${route.id}.proof`}
                          fileCategory={f.file_category ?? 'transportation'}
                          disabled={busy}
                          compact
                        />
                      </div>
                    ) : (
                      <button type="button" disabled={busy}
                        onClick={() => setOpenProof((st) => new Set(st).add(route.id))}
                        className="self-start inline-flex items-center gap-1 text-[11px] font-semibold text-warmgray-500 hover:text-ringo-600 transition-colors">
                        <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M18.375 12.739l-7.693 7.693a4.5 4.5 0 01-6.364-6.364l10.94-10.94A3 3 0 1119.5 7.372L8.552 18.32m.009-.01l-.01.01m5.699-9.941l-7.81 7.81a1.5 1.5 0 002.112 2.13" />
                        </svg>
                        {lang === 'ja' ? '証拠を追加' : 'Add evidence'}
                      </button>
                    )
                  )}
                </div>
              ))}

              {hasError && <p className="text-xs text-red-500">⚠ {errors[f.name]}</p>}

              <div className="flex items-center gap-2 pt-1 flex-wrap">
                <button
                  type="button"
                  onClick={addRoute}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-ringo-300 bg-white px-3 py-1.5 text-xs font-semibold text-ringo-600 hover:bg-ringo-50 disabled:opacity-40 transition-colors"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                  </svg>
                  {lang === 'ja' ? '経路追加' : 'Add route'}
                </button>
              </div>
            </div>
          </div>
        );
      }

      case 'allowance_days': {
        const effectiveRate = getAllowanceRate(f, rateFor(entryDate(currentEntry, entryFields)));
        const rateLabel = effectiveRate > 0 ? `¥${effectiveRate.toLocaleString('ja-JP')}/日` : null;
        // Use admin-configured options, or fall back to default 0/0.5/1
        const allowOpts = (f.options && f.options.length > 0)
          ? f.options.map((o) => ({ value: parseFloat(o.value), label: lang === 'en' ? o.label_en : o.label_ja }))
          : [{ value: 0, label: '0' }, { value: 0.5, label: '0.5' }, { value: 1, label: '1' }];
        return (
          <div key={f.name} className="flex flex-col gap-1.5">
            <label className="label">
              {fieldLabel}
              {rateLabel && <span className="ml-1.5 text-xs text-warmgray-400 font-normal">({rateLabel})</span>}
            </label>
            <div className="flex items-center gap-2 flex-wrap">
              {allowOpts.map(({ value: v, label: lbl }) => (
                <button
                  key={v}
                  type="button"
                  disabled={busy}
                  onClick={() => setEntryField(f.name, v)}
                  className={`px-4 py-1.5 rounded-lg text-sm font-semibold border transition-colors ${
                    currentAllowanceDays === v
                      ? 'bg-ringo-500 text-white border-ringo-500'
                      : 'bg-white text-warmgray-600 border-warmgray-300 hover:border-ringo-300 hover:text-ringo-600'
                  } disabled:opacity-40`}
                >
                  {lbl}
                </button>
              ))}
              {currentAllowanceDays > 0 && effectiveRate > 0 && (
                <span className="text-xs text-ringo-600 font-semibold tabular-nums">
                  = {yen(currentAllowanceDays * effectiveRate)}
                </span>
              )}
            </div>
          </div>
        );
      }

      case 'number': {
        const minVal = f.validation?.min;
        return (
          <div key={f.name} className="flex flex-col gap-1.5">
            <label className="label">
              {fieldLabel}
              {f.required && <span className="text-red-500 ml-0.5">*</span>}
            </label>
            {/* Full width on a phone so a long amount is readable; capped from `sm` up
                so a lone money field does not stretch across a desktop form. */}
            <div className="relative w-full sm:w-36">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-warmgray-400 pointer-events-none">¥</span>
              <NumberInput
                value={Number(currentEntry[f.name] ?? 0) === 0 ? '' : Number(currentEntry[f.name])}
                onChange={(v) => setEntryField(f.name, v === '' ? 0 : Math.max(minVal ?? 0, Math.trunc(v)))}
                placeholder={f.placeholder ?? '0'}
                disabled={busy}
                className={`input pl-6${hasError ? ' border-red-400' : ''}`}
              />
            </div>
            {hasError && <p className="text-xs text-red-500">⚠ {errors[f.name]}</p>}
          </div>
        );
      }

      case 'date': {
        const dateVal = (currentEntry[f.name] as string | undefined) ?? '';
        return (
          <div key={f.name} className="flex flex-col gap-1.5">
            <label className="label">
              {fieldLabel}
              {f.required && <span className="text-red-500 ml-0.5">*</span>}
            </label>
            <CalendarPicker
              value={dateVal || undefined}
              onChange={(val) => setEntryField(f.name, val)}
              disabled={busy}
              required={f.required}
            />
            {hasError && <p className="text-xs text-red-500">⚠ {errors[f.name]}</p>}
            {hasDuplicateDate && !hasError && (
              <p className="text-xs text-amber-600">
                ⚠ {lang === 'ja' ? 'この日付はすでに保存されています' : 'An entry for this date already exists'}
              </p>
            )}
          </div>
        );
      }

      case 'select': {
        const opts = f.options ?? [];
        const currentVal = (currentEntry[f.name] as string | undefined) ?? '';
        return (
          <div key={f.name} className="flex flex-col gap-1.5">
            <label className="label">
              {fieldLabel}
              {f.required && <span className="text-red-500 ml-0.5">*</span>}
            </label>
            <CustomSelect
              value={currentVal}
              onChange={(val) => setEntryField(f.name, val)}
              disabled={busy}
              placeholder={lang === 'en' ? 'Select' : '選択'}
              options={opts.map((o) => ({ value: o.value, label: (lang === 'en' ? o.label_en : o.label_ja) ?? o.value }))}
              className={hasError ? 'border-red-400' : ''}
            />
            {hasError && <p className="text-xs text-red-500">⚠ {errors[f.name]}</p>}
          </div>
        );
      }

      case 'evidence': {
        /* Without this case the switch falls through to `default` and silently renders
           a bare text input — the applicant would see a box with no way to attach
           anything and no hint that one was expected. */
        return (
          <div key={f.name} className="flex flex-col gap-1.5">
            <label className="label">
              {fieldLabel}
              {f.required && <span className="text-red-500 ml-0.5">*</span>}
            </label>
            <EvidenceInput
              value={(currentEntry[f.name] as string | undefined) ?? ''}
              onChange={(v) => setEntryField(f.name, v)}
              fieldName={f.name}
              fileCategory={f.file_category}
              kinds={f.evidence_kinds}
              maxItems={f.max_items}
              disabled={busy}
            />
            {f.helper_text && <p className="text-[11px] text-warmgray-400">{f.helper_text}</p>}
          </div>
        );
      }

      case 'file': {
        return (
          <div key={f.name} className="flex flex-col gap-1.5">
            <label className="label">
              {fieldLabel}
              {f.required && <span className="text-red-500 ml-0.5">*</span>}
            </label>
            <FileUploadInput
              value={(currentEntry[f.name] as string | undefined) ?? ''}
              onChange={(v) => setEntryField(f.name, v)}
              fieldName={f.name}
              fileCategory={f.file_category}
              accept={f.accept}
              disabled={busy}
            />
            {hasError && <p className="text-xs text-red-500">⚠ {errors[f.name]}</p>}
          </div>
        );
      }

      case 'textarea': {
        return (
          <div key={f.name} className="flex flex-col gap-1.5">
            <label className="label">
              {fieldLabel}
              {f.required && <span className="text-red-500 ml-0.5">*</span>}
            </label>
            <textarea
              value={(currentEntry[f.name] as string | undefined) ?? ''}
              onChange={(e) => setEntryField(f.name, e.target.value)}
              placeholder={f.placeholder ?? ''}
              disabled={busy}
              rows={3}
              className={`input resize-none${hasError ? ' border-red-400' : ''}`}
            />
            {hasError && <p className="text-xs text-red-500">⚠ {errors[f.name]}</p>}
          </div>
        );
      }

      default: {
        // text, and any other type
        return (
          <div key={f.name} className="flex flex-col gap-1.5">
            <label className="label">
              {fieldLabel}
              {f.required && <span className="text-red-500 ml-0.5">*</span>}
            </label>
            <input
              type="text"
              value={(currentEntry[f.name] as string | undefined) ?? ''}
              onChange={(e) => setEntryField(f.name, e.target.value)}
              placeholder={f.placeholder ?? ''}
              disabled={busy}
              className={`input${hasError ? ' border-red-400' : ''}`}
            />
            {hasError && <p className="text-xs text-red-500">⚠ {errors[f.name]}</p>}
          </div>
        );
      }
    }
  };

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="card space-y-6">

      {/* The form name. This renderer is swapped in for DynamicForm on
          component_type=transportation, and the title block used to live inside
          DynamicForm — so this screen showed no form name at all. The subtitle is
          the template description rather than a 稟議/精算 phase label: this form has
          only one entry phase, so the phase would say nothing useful. */}
      <FormTitleHeader
        code={template.code}
        titleJa={template.title_ja}
        titleEn={template.title}
        subtitle={lang === 'en' ? template.description_en : template.description_ja}
      />

      {/* ── Validation banner ─────────────────────────────────────────────── */}
      {validationMsg && (
        <div className="flex items-center gap-2 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm font-medium animate-fade-up">
          <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01M10.3 3.9L2.4 18a2 2 0 001.7 3h15.8a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" /></svg>
          <span>{validationMsg}</span>
          <button type="button" onClick={() => setValidationMsg(null)} className="ml-auto text-red-400 hover:text-red-600 shrink-0">✕</button>
        </div>
      )}

      {/* ── Header: admin-editable schema fields ─────────────────────────── */}
      <div className="space-y-4">
        {headerFields.map((f) => (
          <div key={f.name} className="flex flex-col gap-1.5">
            <label className="label">
              {lang === 'en' && f.label_en ? f.label_en : f.label}
              {f.required && <span className="text-red-500 ml-0.5">*</span>}
            </label>
            {f.type === 'date' ? (
              <CalendarPicker
                value={(headerData[f.name] as string | undefined) || undefined}
                onChange={(val) => setHeaderData((p) => ({ ...p, [f.name]: val }))}
                disabled={busy}
                required={f.required}
              />
            ) : (
              <input
                type="text"
                value={headerData[f.name] ?? ''}
                onChange={(e) => setHeaderData((p) => ({ ...p, [f.name]: e.target.value }))}
                placeholder={f.placeholder ?? ''}
                disabled={busy}
                className="input"
              />
            )}
          </div>
        ))}
      </div>

      {/* ── Applicant info (read-only) ────────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="flex flex-col gap-1.5">
          <label className="label">{lang === 'ja' ? '申請者氏名' : 'Applicant Name'}</label>
          <input readOnly value={user?.full_name ?? ''} className="input bg-warmgray-50 cursor-default" />
        </div>
        <div className="flex flex-col gap-1.5">
          {/* The 日当 is per person (migration 103), not per role — so no role name here,
              just the amount the applicant is paid per day. */}
          <label className="label">{lang === 'ja' ? '一日あたりの日当' : 'Daily allowance (per day)'}</label>
          <input
            readOnly
            value={rateFor(todayStr()) != null ? `${(rateFor(todayStr()) ?? 0).toLocaleString('ja-JP')}円` : '—'}
            className="input bg-warmgray-50 cursor-default tabular-nums"
          />
        </div>
      </div>

      {/* ── New entry input form ──────────────────────────────────────────── */}
      <div
        ref={entryFormRef}
        className={`rounded-2xl border shadow-sm overflow-hidden transition-colors ${editingId ? 'bg-amber-50/40 border-amber-300 ring-1 ring-amber-200' : 'bg-white border-warmgray-200'}`}
      >
        <div className={`px-5 py-3 border-b flex items-center justify-between gap-2 ${editingId ? 'bg-amber-100/70 border-amber-200' : 'bg-ringo-50 border-ringo-100'}`}>
          <h3 className={`text-sm font-bold flex items-center gap-1.5 ${editingId ? 'text-amber-800' : 'text-ringo-700'}`}>
            {editingId
              ? (lang === 'ja' ? '✎ この明細を編集しています' : '✎ Editing this entry')
              : (lang === 'ja' ? '＋ 今日の明細を入力' : '+ Enter today\'s entry')}
          </h3>
          {editingId && (
            <button type="button" onClick={handleCancelEdit} disabled={busy}
              className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-white/70 border border-amber-300 text-amber-700 hover:bg-white transition-colors">
              {lang === 'ja' ? '編集をやめる' : 'Cancel edit'}
            </button>
          )}
        </div>

        <div className="p-5 space-y-4">
          {/* Render all entry fields dynamically (wrapped so scroll-to-error can find them) */}
          {entryFields.map((f) => (
            <div key={f.name} data-field-error={errors[f.name] ? 'true' : undefined}>
              {renderEntryField(f)}
            </div>
          ))}

          {/* Entry footer: subtotal + save button */}
          <div className="flex items-center justify-between rounded-xl bg-ringo-50 border border-ringo-100 px-4 py-2.5">
            <span className="text-xs font-semibold text-warmgray-600">
              {lang === 'ja' ? 'この日の小計:' : 'Day subtotal:'}
              {' '}
              <span className="tabular-nums text-ringo-700">
                {yen(entrySubtotal(currentEntry, entryFields, rateFor))}
              </span>
            </span>
            <button
              type="button"
              onClick={handleSaveEntry}
              disabled={busy}
              className="btn-primary !py-1.5 !px-4 text-sm flex items-center gap-1.5"
            >
              {isDrafting ? (
                <>
                  <svg className="animate-spin w-3.5 h-3.5" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                  </svg>
                  {lang === 'ja' ? '保存中…' : 'Saving…'}
                </>
              ) : (
                editingId
                  ? (lang === 'ja' ? '更新' : 'Update')
                  : (lang === 'ja' ? '一時保存' : 'Save entry')
              )}
            </button>
          </div>
        </div>
      </div>

      {/* ── Saved entries list ────────────────────────────────────────────── */}
      <div>
        <h3 className="text-sm font-bold text-warmgray-700 mb-3 flex items-center gap-2">
          <svg className="w-4 h-4 text-warmgray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 10h16M4 14h16M4 18h16" />
          </svg>
          {lang === 'ja' ? `保存済み明細（${entries.length}件）` : `Saved entries (${entries.length})`}
        </h3>

        {entries.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 rounded-xl border border-dashed border-warmgray-300 bg-white text-center gap-2">
            <svg className="w-8 h-8 text-warmgray-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
            <p className="text-sm text-warmgray-500 font-medium">
              {lang === 'ja' ? 'まだ保存された明細がありません' : 'No saved entries yet'}
            </p>
            <p className="text-xs text-warmgray-400">
              {lang === 'ja' ? '上のフォームから日々の交通費を入力してください' : 'Enter daily expenses using the form above'}
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {entries.map((e) => {
              const sub  = entrySubtotal(e, entryFields, rateFor);
              const fare = entryFare(e, entryFields);
              const allowAmt = entryAllowanceAmt(e, entryFields, rateFor);
              const otherAmt = entryOtherAmt(e, entryFields);
              // Read display fields by name (falls back gracefully)
              const displayDate  = dateField     ? (e[dateField.name]     as string | undefined)  ?? '' : '';
              const displayDest  = destField     ? (e[destField.name]     as string | undefined)  ?? '' : '';
              const displayPurp  = entryFields.find(f => f.name === 'purpose')
                ? (e['purpose'] as string | undefined) ?? '' : '';
              return (
                <div
                  key={e.id}
                  className={`rounded-xl border bg-white px-4 py-3 flex items-start justify-between gap-3 shadow-sm transition-colors ${editingId === e.id ? 'border-ringo-400 ring-1 ring-ringo-200' : 'border-warmgray-200'}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      {displayDate && <span className="text-sm font-semibold text-warmgray-800 tabular-nums">{displayDate}</span>}
                      {displayDest && <span className="text-sm text-warmgray-600 break-words min-w-0">— {displayDest}</span>}
                      {displayPurp && <span className="text-xs text-warmgray-400 break-words min-w-0">({displayPurp})</span>}
                    </div>
                    <div className="mt-1 flex items-center gap-3 text-xs text-warmgray-500 flex-wrap">
                      {fare > 0 && <span>交通費: {yen(fare)}</span>}
                      {allowAmt > 0 && <span>日当: {yen(allowAmt)}</span>}
                      {otherAmt > 0 && <span>その他: {yen(otherAmt)}</span>}
                    </div>
                  </div>
                  <div className="shrink-0 flex items-center gap-1.5">
                    <span className="text-sm font-bold text-ringo-700 tabular-nums mr-1">{yen(sub)}</span>
                    <button
                      type="button"
                      onClick={() => handleEditEntry(e)}
                      disabled={busy}
                      className="w-6 h-6 flex items-center justify-center rounded-md text-warmgray-400 hover:text-ringo-600 hover:bg-ringo-50 transition-colors disabled:opacity-30"
                      title={lang === 'ja' ? '編集' : 'Edit'}
                    >
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4 20h4L18.5 9.5a2.1 2.1 0 00-3-3L5 17v3zM13.5 6.5l3 3" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteEntry(e.id)}
                      disabled={busy}
                      className="w-6 h-6 flex items-center justify-center rounded-md text-warmgray-400 hover:text-red-500 hover:bg-red-50 transition-colors disabled:opacity-30"
                      title={lang === 'ja' ? '削除' : 'Remove'}
                    >
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ── Totals summary (only when entries exist) ─────────────────────── */}
      {entries.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: lang === 'ja' ? '交通費合計' : 'Transport', value: totals.transport_total, accent: false },
            { label: lang === 'ja' ? '日当合計' : 'Allowance', value: totals.allowance_total, accent: false },
            { label: lang === 'ja' ? 'その他合計' : 'Other', value: totals.other_total, accent: false },
            { label: lang === 'ja' ? '申請合計' : 'Grand Total', value: totals.grand_total, accent: true },
          ].map(({ label, value, accent }) => (
            <div
              key={label}
              className={`rounded-xl border px-4 py-3 text-center ${
                accent ? 'border-ringo-200 bg-ringo-50' : 'border-warmgray-200 bg-white'
              }`}
            >
              <p className="text-[11px] text-warmgray-500 mb-1">{label}</p>
              {/* break-all so a long total wraps inside its tile rather than widening
                  the grid and pushing the row off screen. The figure is never
                  truncated — an amount the user cannot fully read is worse than one
                  that takes two lines. */}
              <p className={`text-base font-bold tabular-nums break-all ${accent ? 'text-ringo-700' : 'text-warmgray-800'}`}>
                {yen(value)}
              </p>
            </div>
          ))}
        </div>
      )}

      {/* ── Action buttons ────────────────────────────────────────────────── */}
      <div className="flex items-center justify-end gap-3 pt-2 border-t border-warmgray-100">
        {onDraft && (
          <button
            type="button"
            onClick={handleDraftAll}
            disabled={busy}
            className="btn-ghost flex items-center gap-1.5"
          >
            {isDrafting ? (
              <>
                <svg className="animate-spin w-3.5 h-3.5" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                </svg>
                {lang === 'ja' ? '保存中…' : 'Saving…'}
              </>
            ) : (
              draftLabel ?? (lang === 'ja' ? '下書き保存' : 'Save draft')
            )}
          </button>
        )}
        <button
          type="button"
          onClick={handleSubmit}
          disabled={busy || entries.length === 0}
          className="btn-primary flex items-center gap-1.5"
        >
          {isSubmitting ? (
            <>
              <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
              </svg>
              {lang === 'ja' ? '申請中…' : 'Submitting…'}
            </>
          ) : (
            lang === 'ja'
              ? `申請する${entries.length > 0 ? `（${entries.length}件）` : ''}`
              : `Submit${entries.length > 0 ? ` (${entries.length})` : ''}`
          )}
        </button>
      </div>
    </div>
  );
}
