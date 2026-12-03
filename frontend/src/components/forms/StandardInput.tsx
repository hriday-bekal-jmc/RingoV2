import { useState, useRef, useEffect, useMemo, useContext } from 'react';
import {
  UseFormRegister,
  RegisterOptions,
  FieldError,
  Merge,
  FieldErrorsImpl,
  UseFormSetValue,
  UseFormWatch,
} from 'react-hook-form';
import apiClient from '../../services/apiClient';
import CalendarPicker from './CalendarPicker';
import TimePicker from './TimePicker';
import CustomSelect from './CustomSelect';
import AiFileReaderInput from './AiFileReaderInput';
import { duplicateRowAt } from './repeatRows';
import DistanceLookupInput from './DistanceLookupInput';
import { useOptionsSource } from '../../hooks/useOptionsSource';
import UserPickerInput from './UserPickerInput';
import TripToggle from './TripToggle';
import FileThumb from '../common/FileThumb';
import EvidenceInput from './EvidenceInput';
import { TRANSPORT_MODE_OPTIONS } from './TransportationForm';
import { evalFormula, formulaDeps } from '../../utils/formulaEval';
import {
  countDays, toCalendar, EMPTY_CALENDAR, type DayExclusion,
} from '../../utils/workingDays';
import { useQuery } from '@tanstack/react-query';
import { fieldColSpanClass } from './fieldLayout';
import { RepeatSubtotals } from './RepeatGroupDisplay';
import { conditionMet } from './fieldVisibility';

/** Types that draw layout, never data — they hold no value and must not be stored. */
const LAYOUT_TYPES = new Set(['header', 'spacer']);

/**
 * The children a repeat-group ROW should show.
 *
 * Same rule the read views and the server use — the server already validates a row against its
 * own values (formValidation.conditionMatches reads localData first), so a required child hidden
 * by an unmet condition never blocks submit. Only the rendering was missing it.
 */
function rowVisibleChildren<T>(children: T[], row: Record<string, unknown>): T[] {
  return children.filter((c) => {
    const cond = (c as { conditional_on?: unknown }).conditional_on;
    return !cond || conditionMet(cond, row);
  });
}
import { useLang } from '../../context/LanguageContext';
import { numericInputMode } from '../../utils/numericInputMode';
import NumberInput from './NumberInput';
import { seedFrom } from './seedFrom';
import { isAiReadable, ATTACH_HINT } from '../../utils/fileTypes';
import { CellErrorContext, cellPath } from '../../utils/fieldErrors';

// File URLs are same-origin (vite proxy /api in dev, reverse proxy in prod)

interface FormField {
  name: string;
  label: string;          // Japanese (legacy default)
  label_en?: string;      // English (admin-set)
  helper_text?: string;
  placeholder?: string;
  default_value?: string | number | boolean | null;
  type: string;
  required?: boolean;
  multiple?: boolean;
  fields?: FormField[];
  min_rows?: number;
  max_rows?: number;
  /** repeat_group: child field names a duplicated row must NOT inherit. */
  duplicate_clears?: string[];
  /** repeat_group: 日付ごとの小計 — child column to group number subtotals on. */
  subtotal_by?: string;
  add_label?: string;
  add_label_en?: string;
  computed?: boolean;
  sum_target?: string;
  sum_field?:  string;   // child field name to aggregate inside repeat_group
  formula?:    string;   // safe math expression; implies computed
  count_field?: string;  // user_picker: auto-set sibling field with array length
  pay_period_field?: string; // date: auto-set sibling field with this date's 月度
  unit?:       string;   // display unit suffix instead of ¥ prefix (e.g. "人" for counts)
  thousands_sep?: boolean; // number: comma separators in read views (default on)
  money?:      boolean;  // number: currency — ¥ prefix + live comma formatting while typing + ¥ in read view
  decimal?:    boolean;  // number: accept decimals (step="any"); default is whole numbers only
  auto_number?: boolean; // text (repeat_group): prefill sequential row number (001, 002…), editable
  /** 初期値を他の項目から — sibling (same row) / form field this one is filled from. */
  default_from?: string;
  auto_number_locked?: boolean;  // 変更不可 — server-assigned on submit (migration 143)
  auto_number_prefix?: string;   // 'application' = 「申請番号-001」
  receipt_number?: boolean;      // file: each upload gets 「申請番号-001」 on submit
  col_span?: 'half' | 'full';
  show_mode?:         boolean;  // route_entry: show mode selector per row
  show_copy_return?:  boolean;  // route_entry: show copy-return button (default true)
  show_round_trip?:   boolean;  // route_entry: per-leg 片道/往復 toggle (往復 doubles fare)
  show_date?:         boolean;  // route_entry: show travel date per row
  /** route_entry: a 証拠 slot on EACH leg. A 乗換案内 URL proves one journey, so the
   *  evidence belongs beside the fare it proves rather than beside the whole day. */
  show_proof?:        boolean;
  target_date_field?:   string;
  target_amount_field?: string;
  date_diff_from?: string;
  /** date_diff: sibling select naming which end(s) are half days. See formValidation.ts. */
  half_mode_field?: string;
  /** date_diff: which kinds of day do NOT count. Absent/empty = 暦日 (every day).
   *  See utils/workingDays.ts; the server recomputes this on write. */
  date_diff_excludes?: DayExclusion[];
  /** distance_lookup: the sibling fields it reads from and the one it fills. */
  source_address_field?: string;
  source_mode_field?: string;
  /** 有料道路 select (USE / AVOID) — 通勤変更届, migration 139. */
  source_toll_field?: string;
  /** 変更後の勤務地 select — measure to that 勤務地's office (migration 142). */
  source_location_field?: string;
  /** 'STRAIGHT' = 直線距離 (住宅手当, migration 153). */
  distance_basis?: 'ROUTE' | 'STRAIGHT';
  /** select: choices loaded from the DB instead of `options` ('work_locations'). */
  options_source?: string;
  target_distance_field?: string;
  date_diff_to?:   string;
  extract_fields?:      Array<{ target: string; hint: string }>;
  /** evidence: which attach buttons to offer. Unset = all three. */
  evidence_kinds?: ('image' | 'file' | 'url')[];
  /** evidence: cap on how many items one field may hold. Unset = unlimited. */
  max_items?: number;
  file_category?:       string;
  accept?:              string;
  options?: string[] | { value: string; label?: string; label_ja?: string; label_en?: string }[];
  validation?: {
    regex?: string;
    min?: number;
    max?: number;
    maxlength?: number;
    /** Time fields: earliest/latest HH:mm, step in minutes */
    min_time?: string;
    max_time?: string;
    step?: number;
    validate_nights_from?: { check_in: string; check_out: string };
  };
}

interface UploadedFile {
  id: string;
  url: string;
  original_name: string;
  mime?: string;  // server's byte-sniffed type, present on fresh uploads only
}

interface StandardInputProps {
  field: FormField;
  register: UseFormRegister<Record<string, unknown>>;
  setValue?: UseFormSetValue<Record<string, unknown>>;
  watch?: UseFormWatch<Record<string, unknown>>;
  error?: FieldError | Merge<FieldError, FieldErrorsImpl<Record<string, unknown>>>;
  isDraft?: boolean;
  /** Pre-existing comma-separated file URLs (for edit/resubmit scenarios). */
  initialValue?: string;
}

/** Parse a stored file URL back into a display object.
 *  Modern URL: /api/files/<uuid>  (gated, served via authz check)
 *  Legacy URL: /uploads/{timestamp}_{sanitized_original_name}
 *  Both relative — same-origin in prod, vite proxy in dev → cookies sent.
 */
function parseFileUrl(url: string, index: number): UploadedFile {
  const filename = url.split('/').pop() ?? `file_${index + 1}`;
  const original_name = decodeURIComponent(filename.replace(/^\d+_/, ''));
  return { id: url, url, original_name };
}

type RepeatRow = Record<string, unknown>;

const MAX_REPEAT_ROWS = 50;

function isEmptyValue(value: unknown): boolean {
  if (value == null || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function isMeaningfulValue(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  return !isEmptyValue(value);
}

function rowHasValue(row: RepeatRow, fields: FormField[]): boolean {
  return fields.some((f) => !LAYOUT_TYPES.has(f.type) && isMeaningfulValue(row[f.name]));
}

function cleanRepeatRows(rows: RepeatRow[], fields: FormField[]): RepeatRow[] {
  return rows
    .filter((row) => rowHasValue(row, fields))
    .map((row) => {
      const clean: RepeatRow = {};
      fields.forEach((f) => {
        if (!LAYOUT_TYPES.has(f.type) && !isEmptyValue(row[f.name])) clean[f.name] = row[f.name];
      });
      return clean;
    });
}

function blankRepeatRow(fields: FormField[]): RepeatRow {
  const row: RepeatRow = {};
  fields.forEach((f) => {
    if (f.default_value !== undefined) row[f.name] = f.default_value;
    else if (f.type === 'checkbox' && (!f.options || f.options.length === 0)) row[f.name] = false;
    else row[f.name] = '';
  });
  return row;
}

function normalizeRepeatRows(value: unknown, fields: FormField[], visibleRows: number): RepeatRow[] {
  if (Array.isArray(value) && value.length > 0) {
    return value
      .slice(0, MAX_REPEAT_ROWS)
      .filter((row): row is RepeatRow => typeof row === 'object' && row !== null && !Array.isArray(row))
      .map((row) => ({ ...row }));
  }
  return Array.from({ length: Math.max(1, visibleRows) }, () => blankRepeatRow(fields));
}

function localizedLabel(field: FormField, lang: 'ja' | 'en'): string {
  return lang === 'en' && field.label_en ? field.label_en : field.label;
}

function normalizeOptions(
  options: FormField['options'],
  lang: 'ja' | 'en',
): Array<{ value: string; label: string }> {
  return (options ?? []).map((o) => {
    if (typeof o === 'string') return { value: o, label: o };
    const obj = o as { value: string; label?: string; label_ja?: string; label_en?: string };
    return {
      value: obj.value,
      label: lang === 'en'
        ? (obj.label_en || obj.label_ja || obj.label || obj.value)
        : (obj.label_ja || obj.label || obj.label_en || obj.value),
    };
  });
}

// ── MoneyInput ────────────────────────────────────────────────────────────────
// Currency input: shows a ¥ prefix and formats the integer with thousands commas
// LIVE while typing (1234567 → 1,234,567), while storing the raw number in the form.
// Yen is integer-only, so non-digits are stripped. Resyncs when the external value
// changes (copy-from-ringi / reset). Reused by top-level + repeat-group number cells.
export function MoneyInput({
  value, onChange, placeholder, disabled,
}: {
  value: unknown;
  onChange: (v: number | '') => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  const toText = (v: unknown) => {
    if (v === '' || v == null) return '';
    const n = Number(v);
    return Number.isFinite(n) ? n.toLocaleString('en-US') : '';
  };
  const [text, setText] = useState(() => toText(value));
  // Resync when the form pushes a new value (copy/reset) — but not while the user
  // is mid-edit (compare numerically so "1,000" vs 1000 doesn't fight the caret).
  const lastNumRef = useRef<number | ''>(value === '' || value == null ? '' : Number(value));
  useEffect(() => {
    const incoming = value === '' || value == null ? '' : Number(value);
    if (incoming === lastNumRef.current) return;
    lastNumRef.current = incoming;
    setText(toText(value));
  }, [value]);

  const handle = (raw: string) => {
    /* NFKC first — 全角 → 半角. The Windows IME opens these fields in Japanese mode and
       returns to it on its own (the OS owns that state; no browser API can turn it off,
       `ime-mode` is dead in Chrome/Edge/Safari and `inputMode` is a mobile keyboard hint).
       Without this, `１２３` typed with the IME on matched nothing and was DELETED
       character by character — the field just stayed empty while the user typed, which is
       what 「デフォルトは日本語入力（切り替えても戻ってしまう）」 describes. Converting
       instead of fighting for the switch makes the input mode stop mattering.
       Same normalisation in CalendarPicker.parseTyped and TimePicker.parseTypedTime. */
    const digits = raw.normalize('NFKC').replace(/[^0-9]/g, '');
    const num: number | '' = digits === '' ? '' : Number(digits);
    lastNumRef.current = num;
    setText(digits === '' ? '' : num.toLocaleString('en-US'));
    onChange(num);
  };

  /* An <input> cannot wrap, so a figure longer than the box is simply cut off — and
     the box is as wide as its grid column, which on a phone or in a narrow cell is
     not wide enough for a large amount. Measured rather than guessed from digit
     count: the same scrollWidth-vs-clientWidth check TruncateTooltip and the table
     cells use, so it reacts to the real column width at any breakpoint. When it does
     not fit, the full formatted amount is echoed underneath — nothing is hidden. */
  const inputRef = useRef<HTMLInputElement>(null);
  const [clipped, setClipped] = useState(false);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const check = () => setClipped(el.scrollWidth > el.clientWidth + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);

  return (
    <div className="relative">
      <input
        ref={inputRef}
        type="text"
        inputMode={numericInputMode()}
        value={text}
        onChange={(e) => handle(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        title={clipped ? `¥${text}` : undefined}
        className="input pr-8 tabular-nums"
      />
      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-warmgray-400 pointer-events-none text-sm">円</span>
      {clipped && (
        <p className="mt-1 text-[11px] font-semibold text-warmgray-500 tabular-nums break-all leading-snug">
          ¥{text}
        </p>
      )}
    </div>
  );
}

// ── AutoNumberCell ──────────────────────────────────────────────────────────────
// Repeat-group cell that prefills a sequential row number the FIRST time the row
// is empty, then stays fully editable. Two modes:
//   text   (default) → zero-padded string "001, 002…" (editable to letters, e.g. a/b/c)
//   numeric          → plain number 1, 2, 3… (no leading zeros)
function AutoNumberCell({
  value, onChange, rowIndex, placeholder, numeric = false, locked = false, prefixed = false,
}: {
  value: unknown;
  onChange: (v: string | number) => void;
  rowIndex: number;
  placeholder?: string;
  numeric?: boolean;
  /** 変更不可 (migration 143): the server assigns it on 提出 — show, never edit or seed. */
  locked?: boolean;
  /** 申請番号を先頭に: 「申請番号-001」. */
  prefixed?: boolean;
}) {
  const { lang } = useLang();
  const seedText = numeric ? String(rowIndex + 1) : String(rowIndex + 1).padStart(3, '0'); // ponytail: pad width 3 (001)
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current) return;
    seeded.current = true;
    /* Locked / 申請番号 numbers belong to the server; seeding a guess would only be
       overwritten (and would show a number that may not be the one assigned). */
    if (locked || prefixed) return;
    if (value == null || String(value).trim() === '') onChange(numeric ? rowIndex + 1 : seedText);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (locked) {
    const has = value != null && String(value).trim() !== '';
    return (
      <div className="input bg-warmgray-50 text-warmgray-700 tabular-nums cursor-default select-all"
           title={lang === 'en' ? 'Assigned automatically — cannot be changed' : '自動付与（変更できません）'}>
        {has ? String(value) : (
          <span className="text-warmgray-400">
            {prefixed ? `${lang === 'en' ? 'App No.' : '申請番号'}-${String(rowIndex + 1).padStart(3, '0')}` : seedText}
            <span className="text-[10px] ml-1.5">{lang === 'en' ? '(assigned on submit)' : '（提出時に付与）'}</span>
          </span>
        )}
      </div>
    );
  }
  return (
    <input
      type={numeric ? 'number' : 'text'}
      value={String(value ?? '')}
      onChange={(e) => onChange(numeric ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value)}
      placeholder={placeholder ?? seedText}
      className="input"
    />
  );
}

export default function StandardInput({
  field,
  register,
  setValue,
  watch,
  error,
  isDraft,
  initialValue,
}: StandardInputProps) {
  /* A select whose choices come from the DB (options_source) — 変更後の勤務地. */
  const sourceOptions = useOptionsSource(field.options_source);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Track IDs uploaded in this session — only these get DELETE-on-remove.
  // Pre-existing files (from initialValue/watchedValue) are never auto-deleted.
  const newUploadIds = useRef<Set<string>>(new Set());

  // ── Initialise uploaded-file list from existing value ──────────────────────
  // Priority: initialValue prop (explicit) → watch current form value → empty
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFile[]>(() => {
    const raw = initialValue ?? '';
    if (!raw) return [];
    return raw
      .split(',')
      .filter(Boolean)
      .map((url, i) => parseFileUrl(url.trim(), i));
  });

  // If form value changes externally (e.g. defaultValues applied after mount),
  // sync the display list once — but only if our local list is still empty.
  const watchedValue = watch ? String(watch(field.name) ?? '') : '';
  useEffect(() => {
    if (field.type !== 'file') return;
    if (uploadedFiles.length > 0) return;   // already initialised — don't overwrite
    if (!watchedValue) return;
    setUploadedFiles(
      watchedValue
        .split(',')
        .filter(Boolean)
        .map((url, i) => parseFileUrl(url.trim(), i)),
    );
  // Only run when the watched value first arrives (not on every change)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchedValue]);

  const { lang } = useLang();
  const requiredRule = isDraft ? false : (field.required ?? false);

  // Client-side format rules from field.validation. Surfaces "incompatible
  // format" etc. in RHF errors BEFORE submit → DynamicForm.handleInvalid
  // scrolls to + highlights the offending field (no backend roundtrip).
  // Drafts skip format checks (partial data allowed).
  const en = lang === 'en';
  const textRules = (): RegisterOptions => {
    const r: RegisterOptions = { required: requiredRule };
    if (isDraft) return r;
    const v = field.validation;
    if (v?.regex) {
      try {
        r.pattern = { value: new RegExp(v.regex), message: en ? 'Format is invalid.' : '形式が正しくありません。' };
      } catch { /* invalid stored regex — skip client check, backend still guards */ }
    }
    if (v?.maxlength) {
      r.maxLength = { value: v.maxlength, message: en ? `Up to ${v.maxlength} characters.` : `${v.maxlength}文字以内で入力してください。` };
    }
    return r;
  };
  const numberRules = (): RegisterOptions => {
    const r: RegisterOptions = { required: requiredRule, valueAsNumber: true };
    if (isDraft) return r;
    const v = field.validation;
    if (typeof v?.min === 'number') r.min = { value: v.min, message: en ? `Must be ${v.min} or more.` : `${v.min}以上で入力してください。` };
    if (typeof v?.max === 'number') r.max = { value: v.max, message: en ? `Must be ${v.max} or less.` : `${v.max}以下で入力してください。` };
    return r;
  };

  // ── File upload ────────────────────────────────────────────────────────────
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setUploading(true);
    setUploadError(null);

    const formData = new FormData();
    Array.from(files).forEach((f) => formData.append('files', f));
    formData.append('field_name', field.name);

    try {
      const res = await apiClient.post('/uploads', formData);
      const newFiles: UploadedFile[] = (res.data.files as UploadedFile[]).map((f: UploadedFile) => ({
        ...f,
        // Keep URL relative — same-origin in prod / vite proxy in dev means cookie auto-sent
        url: f.url,
      }));
      newFiles.forEach((f) => newUploadIds.current.add(f.id));
      const updated = [...uploadedFiles, ...newFiles];
      setUploadedFiles(updated);
      setValue?.(field.name, updated.map((f) => f.url).join(','));
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setUploadError(msg ?? 'アップロードに失敗しました');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const removeFile = (id: string) => {
    // Fire-and-forget DELETE for files uploaded this session (unlinked = safe to delete).
    if (newUploadIds.current.has(id)) {
      newUploadIds.current.delete(id);
      apiClient.delete(`/files/${id}`).catch(() => {});
    }
    const updated = uploadedFiles.filter((f) => f.id !== id);
    setUploadedFiles(updated);
    setValue?.(field.name, updated.map((f) => f.url).join(','));
  };

  // ── Render ─────────────────────────────────────────────────────────────────
  // Prefer EN label when lang=en AND label_en provided; otherwise fall back
  // to the legacy Japanese `label` field (kept for backward compat).
  const displayLabel = lang === 'en' && field.label_en ? field.label_en : field.label;
  const hasError = !!error && !isDraft;

  // Subtle per-field clear — appears only on hover/focus, and only when a simple
  // field actually has a value. No always-on ✕ cluttering the form.
  const CLEARABLE_TYPES = ['text', 'textarea', 'number', 'date', 'time', 'select'];
  const canClear = CLEARABLE_TYPES.includes(field.type) && !!setValue;
  const liveValue = canClear ? watch?.(field.name) : undefined;
  const hasValue = liveValue != null && liveValue !== '';
  const clearField = () => setValue?.(field.name, '', { shouldDirty: true, shouldValidate: false });
  return (
    <div
      id={`field-${field.name}`}
      data-field-error={hasError ? 'true' : undefined}
      // scroll-mt keeps the field clear of any sticky header when scrolled into view.
      // Ring is an outline (no box-model space) → highlight never shifts layout.
      className={`group flex flex-col gap-1.5 h-full scroll-mt-24 transition-all duration-200 ${
        hasError ? 'ring-1 ring-red-300 rounded-xl p-2 -m-2 bg-red-50/30' : ''
      }`}
    >
      {/* Label + helper grow to fill the grid row, so every control in a row sits on the
          same line however many lines its neighbours' labels / helpers wrap to. */}
      <div className="flex flex-col gap-1.5 flex-1">
      <label className={`label-normal flex items-center justify-between gap-2 ${hasError ? 'text-red-600' : ''}`}>
        <span>
          {displayLabel}
          {/* U+2060 word joiner: the * never wraps onto a line of its own. */}
          {field.required && !isDraft && <span className="text-ringo-500 ml-0.5">{'⁠'}*</span>}
        </span>
        {canClear && hasValue && (
          <button
            type="button"
            tabIndex={-1}
            onClick={clearField}
            title={lang === 'en' ? 'Clear' : 'クリア'}
            className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 shrink-0 inline-flex items-center gap-0.5 text-[10px] font-medium text-warmgray-400 hover:text-red-500"
          >
            <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
            {lang === 'en' ? 'Clear' : 'クリア'}
          </button>
        )}
      </label>
      {field.helper_text && (
        <p className="text-[11px] text-warmgray-400 -mt-0.5"><LinkifiedText text={field.helper_text} /></p>
      )}
      </div>

      {field.type === 'repeat_group' && (
        <RepeatGroupInput
          field={field}
          register={register}
          setValue={setValue}
          watch={watch}
          isDraft={isDraft}
        />
      )}

      {field.type === 'text' && (
        <input
          type="text"
          placeholder={field.placeholder}
          {...register(field.name, textRules())}
          className="input"
        />
      )}

      {field.type === 'select' && (() => {
        const watched = watch ? String(watch(field.name) ?? '') : '';
        // Normalise options — supports string[], {value,label}[], and admin
        // {value, label_ja, label_en}[]. Pick locale-correct label.
        const opts = sourceOptions ?? (field.options ?? []).map((o) => {
          if (typeof o === 'string') return { value: o, label: o };
          const obj = o as { value: string; label?: string; label_ja?: string; label_en?: string };
          const label = lang === 'en'
            ? (obj.label_en || obj.label_ja || obj.label || obj.value)
            : (obj.label_ja || obj.label || obj.label_en || obj.value);
          return { value: obj.value, label };
        });
        /* computed select (入社時申請's エリア, migration 153): the server decides the value
           from data elsewhere on the form — shown, never chosen. */
        if (field.computed) {
          const label = opts.find((o) => o.value === watched)?.label;
          return (
            <>
              <input type="hidden" {...register(field.name)} />
              <div className={`input bg-warmgray-50/80 ${label ? 'font-semibold text-warmgray-800' : 'text-warmgray-400'}`}>
                {label ?? (lang === 'en' ? 'Decided automatically' : '自動で判定されます')}
              </div>
            </>
          );
        }
        return (
          <>
            <input type="hidden" {...register(field.name, { required: requiredRule })} />
            <CustomSelect
              options={opts}
              value={watched}
              onChange={(v) => setValue?.(field.name, v)}
              placeholder={field.placeholder}
            />
          </>
        );
      })()}

      {/* !formula too. A field with a formula but computed:false satisfied BOTH this
          branch and the ComputedNumberDisplay one below, so 変更後の日数 rendered a
          raw input AND the auto box, register()ed the same name twice, and the
          orphan input held a stale value the formula could not clear. */}
      {field.type === 'number' && !field.computed && !field.formula && (
        field.money && setValue ? (
          <>
            <input type="hidden" {...register(field.name, numberRules())} />
            <MoneyInput
              value={watch ? watch(field.name) : ''}
              onChange={(v) => setValue(field.name, v, { shouldValidate: !isDraft, shouldDirty: true })}
              placeholder={field.placeholder}
            />
          </>
        ) : (
          /* Same hidden-register shape as MoneyInput above: the registered input carries
             the value + rules, NumberInput is what the user types into. Decimals are
             opt-in per field (「小数点がダメ」 — a 人数 must stay a whole number); a text
             input has no browser step check, so 12.3 can no longer be blocked by Chrome's
             own tooltip. Negative only when the field's min allows it. */
          <>
            <input type="hidden" {...register(field.name, numberRules())} />
            <NumberInput
              value={watch ? watch(field.name) : ''}
              onChange={(v) => setValue?.(field.name, v === '' ? '' : v, { shouldValidate: !isDraft, shouldDirty: true })}
              placeholder={field.placeholder}
              decimal={!!field.decimal}
              negative={typeof field.validation?.min === 'number' && field.validation.min < 0}
            />
          </>
        )
      )}

      {field.type === 'date' && (() => {
        const watched = watch ? String(watch(field.name) ?? '') : '';
        return (
          <>
            <input type="hidden" {...register(field.name, { required: requiredRule })} />
            <CalendarPicker
              value={watched}
              onChange={(v) => setValue?.(field.name, v)}
              required={field.required}
            />
          </>
        );
      })()}

      {field.type === 'time' && (() => {
        const watched = watch ? String(watch(field.name) ?? '') : '';
        return (
          <>
            <input
              type="hidden"
              {...register(field.name, {
                required: requiredRule,
                validate: (v) => {
                  if (!v) return true;
                  if (!/^\d{2}:\d{2}$/.test(String(v)))
                    return lang === 'en' ? 'Invalid time format' : '時刻の形式が正しくありません';
                  if (field.validation?.min_time && String(v) < field.validation.min_time)
                    return lang === 'en'
                      ? `Must be ${field.validation.min_time} or later`
                      : `${field.validation.min_time} 以降を入力してください`;
                  if (field.validation?.max_time && String(v) > field.validation.max_time)
                    return lang === 'en'
                      ? `Must be ${field.validation.max_time} or earlier`
                      : `${field.validation.max_time} 以前を入力してください`;
                  return true;
                },
              })}
            />
            <TimePicker
              value={watched}
              onChange={(v) => setValue?.(field.name, v)}
              minTime={field.validation?.min_time}
              maxTime={field.validation?.max_time}
              step={field.validation?.step ?? 1}
            />
          </>
        );
      })()}

      {field.type === 'textarea' && (
        <textarea
          placeholder={field.placeholder}
          {...register(field.name, textRules())}
          className="input resize-y"
          rows={3}
        />
      )}

      {/* Checkbox — boolean (single) or multi-choice group with options */}
      {field.type === 'checkbox' && (() => {
        const opts = (field.options ?? []) as Array<{ value: string; label_ja?: string; label_en?: string; label?: string }>;
        // Boolean checkbox when no options configured
        if (!opts || opts.length === 0) {
          return (
            <label className="flex items-center gap-2 cursor-pointer text-sm text-warmgray-700">
              <input
                type="checkbox"
                {...register(field.name)}
                className="w-4 h-4 accent-ringo-500"
              />
              {field.placeholder ?? displayLabel}
            </label>
          );
        }
        // Multi-select group when options exist
        const watched = (watch ? watch(field.name) : []) as string[] | string | undefined;
        const checkedSet = new Set<string>(
          Array.isArray(watched) ? watched : (watched ? [watched] : []),
        );
        return (
          <>
            <input type="hidden" {...register(field.name, { required: requiredRule })} />
            <div className="flex flex-wrap gap-3 px-3 py-2.5 rounded-xl bg-white/50 border border-white/80">
              {opts.map((o) => {
                const id = `${field.name}-${o.value}`;
                const isOn = checkedSet.has(o.value);
                return (
                  <label key={o.value} htmlFor={id} className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg cursor-pointer text-sm font-medium transition-colors ${
                    isOn ? 'bg-ringo-50 text-ringo-700 border border-ringo-200/80' : 'bg-white/60 text-warmgray-600 border border-white/80 hover:bg-white/90'
                  }`}>
                    <input
                      id={id}
                      type="checkbox"
                      checked={isOn}
                      onChange={() => {
                        const next = new Set(checkedSet);
                        if (next.has(o.value)) next.delete(o.value); else next.add(o.value);
                        setValue?.(field.name, Array.from(next));
                      }}
                      className="w-3.5 h-3.5 accent-ringo-500"
                    />
                    {lang === 'en'
                      ? (o.label_en || o.label_ja || o.label || o.value)
                      : (o.label_ja || o.label || o.label_en || o.value)}
                  </label>
                );
              })}
            </div>
          </>
        );
      })()}

      {/* Computed / formula / sum_target — read-only auto-calculated */}
      {field.type === 'number' && (field.computed || field.formula) && (
        <ComputedNumberDisplay field={field} watch={watch} setValue={setValue} register={register} />
      )}

      {/* 証拠添付 — same hidden-input pattern as the file field below, because the
          value is just a string. EvidenceInput is controlled, which is what lets the
          identical component serve this, a repeat-group cell and the 交通費 entry editor. */}
      {field.type === 'evidence' && (
        <div className="space-y-2">
          <input type="hidden" {...register(field.name, { required: requiredRule })} />
          <EvidenceInput
            value={watch ? String(watch(field.name) ?? '') : ''}
            onChange={(next) => setValue?.(field.name, next, { shouldValidate: true, shouldDirty: true })}
            fieldName={field.name}
            fileCategory={field.file_category}
            kinds={field.evidence_kinds}
            maxItems={field.max_items}
          />
        </div>
      )}

      {/* File upload — immediate upload, URL stored in hidden field */}
      {field.type === 'file' && (
        <div className="space-y-2">
          <input type="hidden" {...register(field.name, { required: requiredRule })} />

          {/* Drop zone — `relative` anchors the sr-only input inside this label.
              Without it the 1px absolute input lands at a distant ancestor,
              and Chromium's focus-scroll on picker-open scrolls even
              overflow:hidden containers toward it (page shifts up, bottom blank). */}
          <label
            className={`relative flex items-center justify-center gap-2 w-full py-6 border-2 border-dashed rounded-xl cursor-pointer transition-all duration-150 ${
              uploading
                ? 'border-ringo-300 bg-ringo-50/30 opacity-60'
                : 'border-surface-300 hover:border-ringo-300 hover:bg-ringo-50/20 bg-white/40'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple={field.multiple}
              accept={field.accept}
              className="sr-only"
              onChange={handleFileChange}
              disabled={uploading}
            />
            {uploading ? (
              <>
                <svg className="animate-spin w-4 h-4 text-ringo-500" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                </svg>
                <span className="text-sm text-ringo-500 font-medium">アップロード中...</span>
              </>
            ) : (
              <>
                <svg className="w-5 h-5 text-warmgray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 16.5V9.75m0 0 3 3m-3-3-3 3M6.75 19.5a4.5 4.5 0 01-1.41-8.775 5.25 5.25 0 0110.233-2.33 3 3 0 013.758 3.848A3.752 3.752 0 0118 19.5H6.75z" />
                </svg>
                <div className="text-center">
                  <span className="text-sm font-medium text-warmgray-600">クリックしてファイルを追加</span>
                  <p className="text-[11px] text-warmgray-400 mt-0.5">{ATTACH_HINT.ja}</p>
                </div>
              </>
            )}
          </label>

          {uploadError && (
            <p className="text-xs text-ringo-500 flex items-center gap-1">
              <span>⚠</span> {uploadError}
            </p>
          )}

          {/* Existing + newly uploaded files */}
          {uploadedFiles.length > 0 && (
            <ul className="space-y-1.5">
              {uploadedFiles.map((f) => (
                <li
                  key={f.id}
                  className="flex items-center gap-2 bg-white/60 border border-white/80 rounded-lg px-3 py-2"
                >
                  <FileThumb url={f.url} name={f.original_name} />
                  <a
                    href={f.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 min-w-0 text-xs text-ringo-600 hover:text-ringo-700 break-all line-clamp-2 font-medium"
                  >
                    {f.original_name}
                  </a>
                  <button
                    type="button"
                    onClick={() => removeFile(f.id)}
                    title="削除"
                    className="text-warmgray-400 hover:text-red-500 transition-colors"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {field.type === 'allowance_days' && (
        <AllowanceDaysInput field={field} setValue={setValue} watch={watch} isDraft={isDraft} />
      )}

      {field.type === 'route_entry' && (
        <RouteEntryInput field={field} setValue={setValue} watch={watch} isDraft={isDraft} />
      )}

      {field.type === 'ai_file_reader' && setValue && (
        <>
          <input type="hidden" {...register(field.name, { required: requiredRule })} />
          <AiFileReaderInput
            field={field}
            setValue={setValue}
            currentValue={watch ? String(watch(field.name) ?? '') : ''}
            error={typeof error?.message === 'string' ? error.message : undefined}
            disabled={false}
          />
        </>
      )}

      {/* 通勤距離の取得. Renders a note instead of a button when the Maps key is
          unset — the distance field beside it stays hand-typeable either way. */}
      {field.type === 'distance_lookup' && setValue && (
        <DistanceLookupInput
          field={field}
          setValue={setValue}
          address={field.source_address_field && watch ? String(watch(field.source_address_field) ?? '') : ''}
          mode={field.source_mode_field && watch ? String(watch(field.source_mode_field) ?? '') : ''}
          toll={field.source_toll_field && watch ? String(watch(field.source_toll_field) ?? '') : ''}
          location={field.source_location_field && watch ? String(watch(field.source_location_field) ?? '') : ''}
        />
      )}
      {/* map_link (経路地図): server-built and read-only — nothing to enter on the form; the
          distance lookup above shows the live link. Rendered on detail by FieldValueDisplay. */}

      {field.type === 'user_picker' && setValue && (
        <>
          <input type="hidden" {...register(field.name, { required: requiredRule })} />
          <UserPickerInput
            field={field}
            setValue={setValue}
            currentValue={watch ? String(watch(field.name) ?? '') : ''}
            error={typeof error?.message === 'string' ? error.message : undefined}
          />
        </>
      )}

      {error && !isDraft && (
        <p className="text-xs text-ringo-500 flex items-center gap-1">
          <span>⚠</span> {typeof error.message === 'string' && error.message ? error.message : 'この項目は必須です'}
        </p>
      )}
    </div>
  );
}

// ── ComputedNumberDisplay ─────────────────────────────────────────────────────
// Handles three computed number variants:
//   1. formula  — reactive expression evaluated from sibling field values
//   2. sum_target + sum_field — sums a child field across a repeat_group array
//   3. plain computed — set externally (e.g. by user_picker count_field)
function ComputedNumberDisplay({
  field, watch, setValue, register,
}: {
  field: FormField;
  watch?: UseFormWatch<Record<string, unknown>>;
  setValue?: UseFormSetValue<Record<string, unknown>>;
  register: UseFormRegister<Record<string, unknown>>;
}) {
  const { lang } = useLang();

  // Collect formula deps so we only watch + recompute when they change
  const deps = useMemo(() => formulaDeps(field.formula ?? ''), [field.formula]);

  // Watch ONLY the fields this calculation needs (not the whole form). Subscribing
  // to every field via watch() re-rendered this component on every keystroke
  // anywhere, which raced with typing and made digits appear to drop.
  const watchNames = useMemo(() => {
    const n = new Set<string>();
    deps.forEach((d) => n.add(d));
    if (field.date_diff_from) n.add(field.date_diff_from);
    if (field.date_diff_to)   n.add(field.date_diff_to);
    if (field.half_mode_field) n.add(field.half_mode_field);
    if (field.sum_target)     n.add(field.sum_target);
    n.add(field.name); // own value — needed for injected/plain-computed display
    return Array.from(n);
  }, [deps, field.date_diff_from, field.date_diff_to, field.half_mode_field,
      field.sum_target, field.name]);

  const watchedArr = (watch ? watch(watchNames) : []) as unknown[];
  const valMap: Record<string, unknown> = {};
  watchNames.forEach((nm, i) => { valMap[nm] = watchedArr[i]; });

  /* 暦日 (no exclusions) is pure arithmetic and fetches nothing — the four
     templates that predate this prop make no request at all. Only a field that
     actually excludes something needs to know which days are holidays. */
  const excludes = field.date_diff_excludes;
  const rawFrom = field.date_diff_from ? valMap[field.date_diff_from] : undefined;
  const rawTo   = field.date_diff_to   ? valMap[field.date_diff_to]   : undefined;
  const span = (excludes?.length
    && typeof rawFrom === 'string' && typeof rawTo === 'string'
    && rawFrom && rawTo && rawTo >= rawFrom)
    ? { from: rawFrom, to: rawTo }
    : null;

  /* Widened to whole months so nudging an end date by a day reuses the cached
     answer instead of asking again. The extra rows are free — countDays only looks
     up the dates it walks.

     The far end is the 1st of the FOLLOWING month, not "the 31st" — `2026-02-31`
     satisfies the endpoint's YYYY-MM-DD check and then makes Postgres throw on the
     ::date cast. One extra day costs nothing and cannot be an invalid date. */
  const range = span
    ? {
      from: `${span.from.slice(0, 7)}-01`,
      to: new Date(Date.UTC(
        Number(span.to.slice(0, 4)), Number(span.to.slice(5, 7)), 1,
      )).toISOString().slice(0, 10),
    }
    : null;

  const { data: calRaw } = useQuery({
    queryKey: ['commute', 'calendar', range?.from, range?.to],
    queryFn:  async () =>
      (await apiClient.get(`/commute/calendar?from=${range!.from}&to=${range!.to}`)).data,
    enabled:  !!range,
    staleTime: 5 * 60 * 1000,
  });
  const calendar = useMemo(() => toCalendar(calRaw), [calRaw]);

  // Compute the value DURING render so the display is always fresh (no 1-frame lag).
  const computeValue = (): number => {
    if (field.date_diff_from && field.date_diff_to) {
      const from = valMap[field.date_diff_from];
      const to   = valMap[field.date_diff_to];
      if (typeof from === 'string' && typeof to === 'string' && from && to) {
        /* Mirrors the server (formValidation.ts applyComputedFormData). While the
           calendar is still loading this counts against an empty one — weekends
           drop, holidays do not — so the number lands slightly high for a moment
           rather than flashing 0. The server recomputes on submit either way. */
        let diff = excludes?.length
          ? countDays(from, to, calRaw ? calendar : EMPTY_CALENDAR, excludes)
          : Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1);
        /* Mirrors the server (formValidation.ts applyComputedFormData) — the server value
           is the authoritative one; this exists so the number moves as the user types.
           A one-day span names the same date either way, so any half mode gives 0.5. */
        if (diff > 0 && field.half_mode_field) {
          const mode = String(valMap[field.half_mode_field] ?? '');
          const halves = mode === 'start' || mode === 'end' ? 1 : mode === 'both' ? 2 : 0;
          if (halves > 0) diff = diff === 1 ? 0.5 : diff - 0.5 * halves;
        }
        return diff;
      }
      return 0;
    }
    if (field.formula && deps.length > 0) {
      const numValues: Record<string, number> = {};
      for (const dep of deps) {
        const v = valMap[dep];
        numValues[dep] = typeof v === 'number' ? v : parseFloat(String(v ?? '0')) || 0;
      }
      return evalFormula(field.formula, numValues);
    }
    if (field.sum_target && field.sum_field) {
      const rows = valMap[field.sum_target];
      if (Array.isArray(rows)) {
        return rows.reduce((acc: number, row: unknown) => {
          const r = row as Record<string, unknown>;
          const v = parseFloat(String(r[field.sum_field!] ?? '0'));
          return acc + (isFinite(v) ? v : 0);
        }, 0);
      }
      return 0;
    }
    // Injected / plain computed (e.g. set by SumWatcher or user_picker) — just read it.
    return Number(valMap[field.name]) || 0;
  };

  const isAutoComputed = !!(field.formula || (field.sum_target && field.sum_field) || field.date_diff_from);
  const current = computeValue();

  // Persist the computed value into the form (for submission). Display already
  // shows `current`, so this effect never affects what the user sees.
  useEffect(() => {
    if (!setValue || !isAutoComputed) return;
    setValue(field.name as never, current as never, { shouldDirty: false, shouldValidate: false, shouldTouch: false });
  }, [current, isAutoComputed, setValue, field.name]);

  const fmtCurrent = field.thousands_sep === false ? String(current) : current.toLocaleString('ja-JP');
  // money → 40,000円 (suffix); unit → "40,000 人"; else ¥ prefix (legacy default).
  const display = field.money ? `${fmtCurrent}円` : field.unit ? `${fmtCurrent} ${field.unit}` : `¥${fmtCurrent}`;
  return (
    /* Same height as an .input, one line: the value never wraps ("0 / 日"), and the tag
       truncates instead of stacking when the column is narrow. */
    <div className="flex items-center justify-between gap-2 min-w-0 px-3.5 py-2.5 rounded-xl bg-teal-50/60 border border-teal-200/60">
      <input type="hidden" {...register(field.name, { valueAsNumber: true })} />
      <span className="text-base leading-5 font-bold text-teal-700 whitespace-nowrap tabular-nums">
        {display}
      </span>
      <span className="text-[10px] text-teal-500 font-medium whitespace-nowrap truncate min-w-0">{lang === 'en' ? 'auto' : '自動計算'}</span>
    </div>
  );
}

// ── AllowanceDaysInput ────────────────────────────────────────────────────────
// Reusable 0 / 半日 / 1日 picker. Syncs value (0 | 0.5 | 1) to react-hook-form.
// Add to any form schema with type: 'allowance_days'.
function AllowanceDaysInput({
  field,
  setValue,
  watch,
}: {
  field: FormField;
  setValue?: UseFormSetValue<Record<string, unknown>>;
  watch?: UseFormWatch<Record<string, unknown>>;
  isDraft?: boolean;
}) {
  const { lang } = useLang();
  const rawVal = watch?.(field.name);
  const current = rawVal !== undefined && rawVal !== null ? Number(rawVal) : 0;

  const set = (v: 0 | 0.5 | 1) => {
    setValue?.(field.name, v, { shouldDirty: true, shouldTouch: false, shouldValidate: false });
  };

  const OPTIONS: { value: 0 | 0.5 | 1; label_ja: string; label_en: string }[] = [
    { value: 0,   label_ja: '0日',  label_en: '0 days' },
    { value: 0.5, label_ja: '半日', label_en: 'Half day' },
    { value: 1,   label_ja: '1日',  label_en: '1 day' },
  ];

  return (
    <div className="flex gap-2">
      {OPTIONS.map(({ value, label_ja, label_en }) => (
        <button
          key={value}
          type="button"
          onClick={() => set(value)}
          className={`flex-1 py-2.5 rounded-xl text-sm font-semibold border transition-all ${
            current === value
              ? 'bg-ringo-600 text-white border-ringo-600 shadow-sm'
              : 'bg-white border-warmgray-200 text-warmgray-700 hover:border-ringo-300 hover:bg-ringo-50'
          }`}
        >
          {lang === 'en' ? label_en : label_ja}
        </button>
      ))}
    </div>
  );
}

// Render helper text with any http(s) URL turned into a clickable link.
function LinkifiedText({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s]+)/g);
  return (
    <>
      {parts.map((part, i) =>
        /^https?:\/\//.test(part) ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer"
            className="text-ringo-500 hover:text-ringo-600 underline underline-offset-2 break-all">
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </>
  );
}

// ── RouteEntryInput ────────────────────────────────────────────────────────────
interface RouteRow {
  id: string;
  mode?: string;
  mode_custom?: string;
  from_station: string;
  to_station: string;
  fare: number;
  travel_date?: string;
  round_trip?: boolean; // 往復 → this leg's fare counts twice
  /** 証拠添付 for THIS leg — newline-joined, same format as the evidence field.
   *  See utils/evidenceValue.ts. */
  proof?: string;
  /** Client-only date-group id — lets two groups keep separate even with the
   *  same/blank travel_date. Ignored by the backend (only fare/date are read). */
  _gid?: string;
}

// A leg's contribution to the total — 往復 (round trip) counts the fare twice.
function routeRowFare(r: RouteRow): number {
  return (Number(r.fare) || 0) * (r.round_trip ? 2 : 1);
}

// A single travel leg (within a date group). Flat storage rows (RouteRow) are
// derived from these on save so the backend keeps seeing a plain array.
interface Leg {
  id: string;
  mode?: string;
  mode_custom?: string;
  from_station: string;
  to_station: string;
  fare: number;
  round_trip?: boolean;
  proof?: string;
}
// One travel date holding one or more legs. The date is shown once per group.
interface DateGroup {
  id: string;
  travel_date?: string;
  legs: Leg[];
}

const newLeg = (): Leg => ({ id: crypto.randomUUID(), from_station: '', to_station: '', fare: 0 });
const newGroup = (): DateGroup => ({ id: crypto.randomUUID(), travel_date: undefined, legs: [newLeg()] });

// Group flat rows into date groups. Prefer the stored group id (_gid) so groups
// stay separate even with a blank/duplicate travel_date; fall back to grouping
// consecutive rows by travel_date for legacy data written before _gid existed.
function toGroups(val: unknown): DateGroup[] {
  if (!Array.isArray(val) || val.length === 0) return [newGroup()];
  const rows = val as RouteRow[];
  const legOf = (r: RouteRow): Leg => ({
    id: r.id ?? crypto.randomUUID(),
    mode: r.mode, mode_custom: r.mode_custom,
    from_station: r.from_station ?? '', to_station: r.to_station ?? '',
    fare: Number(r.fare) || 0, round_trip: r.round_trip, proof: r.proof,
  });

  if (rows.every((r) => r._gid)) {
    const byGid = new Map<string, DateGroup>();
    const order: string[] = [];
    for (const r of rows) {
      const gid = r._gid!;
      if (!byGid.has(gid)) { byGid.set(gid, { id: gid, travel_date: r.travel_date, legs: [] }); order.push(gid); }
      byGid.get(gid)!.legs.push(legOf(r));
    }
    return order.map((g) => byGid.get(g)!);
  }

  // Legacy fallback — consecutive rows sharing a travel_date.
  const groups: DateGroup[] = [];
  for (const r of rows) {
    const last = groups[groups.length - 1];
    if (last && (last.travel_date ?? '') === (r.travel_date ?? '')) last.legs.push(legOf(r));
    else groups.push({ id: crypto.randomUUID(), travel_date: r.travel_date, legs: [legOf(r)] });
  }
  return groups.length ? groups : [newGroup()];
}

// Flatten groups back to the stored array shape (one row per leg, date copied
// onto each row — the backend/rowPreview only ever reads a flat routes array).
function toFlat(groups: DateGroup[], showDate: boolean, showProof: boolean): RouteRow[] {
  return groups.flatMap((g) =>
    g.legs.map((l) => ({
      id: l.id, mode: l.mode, mode_custom: l.mode_custom,
      from_station: l.from_station, to_station: l.to_station,
      fare: l.fare, round_trip: l.round_trip,
      /* Only written when the admin asked for it, so a form with the option off never
         grows a key — and turning it off later leaves no orphan data behind. */
      proof: showProof ? l.proof : undefined,
      travel_date: showDate ? g.travel_date : undefined,
      _gid: g.id,
    })),
  );
}

function RouteEntryInput({
  field,
  setValue,
  watch,
}: {
  field: FormField;
  setValue?: UseFormSetValue<Record<string, unknown>>;
  watch?: UseFormWatch<Record<string, unknown>>;
  isDraft?: boolean;
}) {
  const { lang } = useLang();
  const showDate  = !!field.show_date;
  const showProof = !!field.show_proof;
  /* Which legs have the chooser open. Keyed on the leg id, so adding or removing a
     leg above does not shift someone else's panel open. */
  const [openProof, setOpenProof] = useState<Set<string>>(() => new Set());

  // STATELESS: react-hook-form is the single source of truth. We derive the
  // grouped view from the current form value on every render and write mutations
  // straight back with setValue. No local state / sync effects → the mid-typing
  // "value clears & reappears" feedback loop (stale watch echo overwriting the
  // just-typed char) is structurally impossible.
  const rawVal = watch?.(field.name);
  // Stable empty seed so an untouched field keeps consistent leg ids across
  // renders (no remount/flicker). Regenerated only if showDate changes.
  const emptyFlat = useMemo(() => toFlat([newGroup()], showDate, showProof), [showDate, showProof]);
  const value: RouteRow[] = Array.isArray(rawVal) && rawVal.length > 0 ? (rawVal as RouteRow[]) : emptyFlat;
  const groups = useMemo(() => toGroups(value), [value]);

  // Persist the seed once so submit/validation see a value even if untouched.
  const seededRef = useRef(false);
  useEffect(() => {
    if (seededRef.current) return;
    seededRef.current = true;
    if (!Array.isArray(rawVal) || rawVal.length === 0) {
      setValue?.(field.name, emptyFlat, { shouldDirty: false, shouldTouch: false, shouldValidate: false });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commit = (next: DateGroup[]) =>
    setValue?.(field.name, toFlat(next, showDate, showProof), { shouldDirty: true, shouldTouch: false, shouldValidate: false });

  const setDate   = (gi: number, val: string) => commit(groups.map((g, i) => i === gi ? { ...g, travel_date: val || undefined } : g));
  const updateLeg = (gi: number, li: number, patch: Partial<Leg>) => commit(groups.map((g, i) => i === gi ? { ...g, legs: g.legs.map((l, j) => j === li ? { ...l, ...patch } : l) } : g));
  const addLeg    = (gi: number) => commit(groups.map((g, i) => i === gi ? { ...g, legs: [...g.legs, newLeg()] } : g));
  const addDate   = () => commit([...groups, newGroup()]);
  const swapLeg   = (gi: number, li: number) => commit(groups.map((g, i) => i === gi ? { ...g, legs: g.legs.map((l, j) => j === li ? { ...l, from_station: l.to_station, to_station: l.from_station } : l) } : g));
  const removeLeg = (gi: number, li: number) => {
    const next = groups.map((g, i) => i === gi ? { ...g, legs: g.legs.filter((_, j) => j !== li) } : g).filter((g) => g.legs.length > 0);
    commit(next.length ? next : [newGroup()]);
  };
  const removeDate = (gi: number) => { const n = groups.filter((_, i) => i !== gi); commit(n.length ? n : [newGroup()]); };
  // Copy the return trip, preserving day structure: reverse the ORDER of days,
  // and within each day reverse the legs and swap from/to. Each reversed day is
  // appended as its own new group with a blank date for the user to fill.
  // e.g. [Day1: a→b, b→c] [Day2: c→d]  ⇒  [__: d→c] [__: c→b, b→a]
  const copyReturn = () => {
    if (groups.every((g) => g.legs.length === 0)) return;
    const revGroups: DateGroup[] = [...groups].reverse().map((g) => ({
      id: crypto.randomUUID(),
      travel_date: undefined,
      legs: [...g.legs].reverse().map((l) => ({
        id: crypto.randomUUID(), mode: l.mode, mode_custom: l.mode_custom,
        from_station: l.to_station, to_station: l.from_station, fare: l.fare, round_trip: l.round_trip,
      })),
    }));
    commit([...groups, ...revGroups]);
  };

  const total     = groups.reduce((s, g) => s + g.legs.reduce((t, l) => t + routeRowFare(l), 0), 0);
  const totalLegs = groups.reduce((n, g) => n + g.legs.length, 0);

  const normalizedOptions = useMemo(() => {
    const opts = field.options && Array.isArray(field.options) && field.options.length > 0
      ? field.options as Array<{ value: string; label_ja?: string; label_en?: string; label?: string }>
      : TRANSPORT_MODE_OPTIONS;
    return opts.map((o) => ({
      value: o.value,
      label: (lang === 'en' ? (o.label_en || o.label_ja) : (o.label_ja || o.label_en)) || (o as { label?: string }).label || o.value,
    }));
  }, [field.options, lang]);

  const renderLeg = (gi: number, l: Leg, li: number) => (
    <div key={l.id} className="flex flex-col gap-1.5">
      {field.show_mode && (
        /* flex-wrap: the select is w-full on a phone, so with 「その他」 selected its
           sibling text input was squeezed into whatever was left of the row — a few
           pixels. Wrapped, each takes a full line on a phone and they sit side by side
           from `sm` up. */
        <div className="flex flex-wrap items-center gap-2">
          <CustomSelect
            value={l.mode ?? ''}
            onChange={(val) => updateLeg(gi, li, { mode: val, mode_custom: val !== 'other' ? undefined : l.mode_custom })}
            placeholder={lang === 'en' ? 'Mode' : '交通手段'}
            options={normalizedOptions}
            className="text-xs w-full sm:w-auto"
          />
          {l.mode === 'other' && (
            <input type="text" value={l.mode_custom ?? ''} onChange={(e) => updateLeg(gi, li, { mode_custom: e.target.value })}
              placeholder={lang === 'en' ? 'Specify transport' : '交通手段を入力'} className="input w-full sm:flex-1 min-w-0 text-xs" />
          )}
        </div>
      )}
        {/* Two lines on a phone, one on a desktop.

            This was a single non-wrapping row: [from flex-1][swap 32px][to flex-1]
            [fare w-20][x]. At 320px the fixed parts take ~150px of it, so the two
            station inputs were left about 42px each — wide enough for one character.
            Wrapping puts the stations on their own full-width line and the fare on
            the next, which is also what makes a long fare readable: it gets the whole
            width instead of 80px. */}
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="flex w-full items-center gap-1.5 min-w-0 sm:w-auto sm:flex-1">
          <input type="text" value={l.from_station} onChange={(e) => updateLeg(gi, li, { from_station: e.target.value })}
            placeholder={lang === 'ja' ? '出発地' : 'From'} className="input flex-1 min-w-0 text-sm" />
          <button type="button" onClick={() => swapLeg(gi, li)} title={lang === 'ja' ? '乗降駅を入替' : 'Swap stations'}
            className="shrink-0 w-8 h-8 flex items-center justify-center rounded-lg border border-warmgray-200 bg-white text-warmgray-400 hover:text-ringo-600 hover:border-ringo-300 transition-colors">
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
            </svg>
          </button>
          <input type="text" value={l.to_station} onChange={(e) => updateLeg(gi, li, { to_station: e.target.value })}
            placeholder={lang === 'ja' ? '到着地' : 'To'} className="input flex-1 min-w-0 text-sm" />
        </div>
        <div className="flex w-full items-center gap-1.5 sm:w-auto">
          <div className="relative flex-1 min-w-0 sm:flex-none sm:w-24 md:w-28">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-warmgray-400 pointer-events-none">¥</span>
            {/* type="text", not type="number": `number` forces the Windows IME to 半角英数
                and leaves it there for the next field (see utils/numericInputMode), and it
                brings spinners plus scroll-wheel value changes. NFKC first so 全角 digits
                typed with the IME on parse instead of being dropped — same rule as
                MoneyInput and the date/time parsers. */}
            <input type="text" inputMode={numericInputMode()} value={l.fare || ''}
              onChange={(e) => updateLeg(gi, li, {
                fare: Number(e.target.value.normalize('NFKC').replace(/[^0-9]/g, '')) || 0,
              })}
              className="input w-full pl-5 text-sm tabular-nums" />
          </div>
          {totalLegs > 1 && (
            <button type="button" onClick={() => removeLeg(gi, li)} className="shrink-0 text-warmgray-300 hover:text-red-400 transition-colors">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
      </div>
      {field.show_round_trip && (
        <div className="flex items-center gap-2">
          <TripToggle roundTrip={!!l.round_trip} onChange={(v) => updateLeg(gi, li, { round_trip: v })} />
          {l.round_trip && l.fare > 0 && (
            <span className="text-[11px] text-ringo-600 font-semibold tabular-nums">= ¥{routeRowFare(l).toLocaleString('ja-JP')}</span>
          )}
        </div>
      )}
      {/* 証拠 per leg, collapsed behind one small button. A five-leg day would be a
          wall of controls if the three attach buttons were always on show, so the
          chooser only appears once asked for — and stays open while anything is
          attached, since that is when 追加 and 削除 are wanted. */}
      {showProof && (
        openProof.has(l.id) || (l.proof ?? '') !== '' ? (
          <div className="pl-1 border-l-2 border-ringo-200">
            <EvidenceInput
              value={l.proof ?? ''}
              onChange={(v) => updateLeg(gi, li, { proof: v })}
              fieldName={`${field.name}.${l.id}.proof`}
              fileCategory={field.file_category ?? 'transportation'}
              compact
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setOpenProof((s) => new Set(s).add(l.id))}
            className="self-start inline-flex items-center gap-1 text-[11px] font-semibold text-warmgray-500 hover:text-ringo-600 transition-colors"
          >
            <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M18.375 12.739l-7.693 7.693a4.5 4.5 0 01-6.364-6.364l10.94-10.94A3 3 0 1119.5 7.372L8.552 18.32m.009-.01l-.01.01m5.699-9.941l-7.81 7.81a1.5 1.5 0 002.112 2.13" />
            </svg>
            {lang === 'ja' ? '証拠を追加' : 'Add evidence'}
          </button>
        )
      )}
    </div>
  );

  return (
    <div className="space-y-3 rounded-xl border border-ringo-100 bg-ringo-50/40 p-3">
      {groups.map((g, gi) => (
        // key on the stable group id (persisted via _gid) so blank-date groups
        // stay distinct and rows don't remount while typing
        <div key={g.id} className={showDate ? 'space-y-2 rounded-lg border border-ringo-100/70 bg-white/50 p-2.5' : 'space-y-2'}>
          {/* Date once per group */}
          {showDate && (
            <div className="flex items-center gap-2">
              <div className="flex-1 sm:max-w-56">
                <CalendarPicker value={g.travel_date ?? ''} onChange={(val) => setDate(gi, val)} />
              </div>
              {groups.length > 1 && (
                <button type="button" onClick={() => removeDate(gi)} title={lang === 'ja' ? 'この日付を削除' : 'Remove date'}
                  className="shrink-0 text-warmgray-300 hover:text-red-400 transition-colors">
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>
          )}

          {g.legs.map((l, li) => renderLeg(gi, l, li))}

          {/* Add another leg to THIS date */}
          <button type="button" onClick={() => addLeg(gi)} className="text-xs text-ringo-600 hover:text-ringo-700 font-medium">
            + {lang === 'ja' ? '経路追加' : 'Add route'}
          </button>
        </div>
      ))}

      <div className="flex items-center gap-2 pt-1 flex-wrap">
        {showDate && (
          <button type="button" onClick={addDate} className="text-xs font-semibold text-ringo-600 hover:text-ringo-700">
            + {lang === 'ja' ? '日付追加' : 'Add date'}
          </button>
        )}
        {field.show_copy_return !== false && (
          <button type="button" onClick={copyReturn} disabled={totalLegs === 0}
            className="inline-flex items-center gap-1 rounded-lg border border-dashed border-ringo-300/70 bg-ringo-50/60 px-2.5 py-1 text-xs font-semibold text-ringo-600 hover:bg-ringo-50 disabled:opacity-40 transition-colors">
            <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
            </svg>
            {lang === 'ja' ? '復路コピー' : 'Copy return'}
          </button>
        )}
        {/* min-w-0 + break-all: a long figure WRAPS instead of pushing past the card.
            Without min-w-0 a flex item refuses to shrink below its content, so
            ¥3,434,234,324,234 simply overflowed the container — on desktop as well as
            on a phone. The whole number stays readable; only the line breaks. */}
        <span className="ml-auto min-w-0 text-xs font-semibold text-warmgray-600 tabular-nums text-right break-all">
          {lang === 'ja' ? '合計' : 'Total'}: ¥{total.toLocaleString('ja-JP')}
        </span>
      </div>
    </div>
  );
}

function RepeatGroupInput({
  field,
  register,
  setValue,
  watch,
  isDraft,
}: {
  field: FormField;
  register: UseFormRegister<Record<string, unknown>>;
  setValue?: UseFormSetValue<Record<string, unknown>>;
  watch?: UseFormWatch<Record<string, unknown>>;
  isDraft?: boolean;
}) {
  const { lang } = useLang();
  const childFields = useMemo(
    () => (field.fields ?? []).filter((f) => !LAYOUT_TYPES.has(f.type)),
    [field.fields],
  );
  const minRows = Math.max(0, Number(field.min_rows ?? ((field.required && !isDraft) ? 1 : 0)) || 0);
  const maxRows = Math.max(1, Math.min(MAX_REPEAT_ROWS, Number(field.max_rows ?? MAX_REPEAT_ROWS) || MAX_REPEAT_ROWS));
  const initialVisibleRows = Math.min(maxRows, Math.max(1, minRows));

  const [rows, setRows] = useState<RepeatRow[]>(() =>
    normalizeRepeatRows(watch?.(field.name), childFields, initialVisibleRows),
  );

  const storedRows = useMemo(() => cleanRepeatRows(rows, childFields), [rows, childFields]);

  // Sync ref so the resync effect can compare without a stale closure.
  const storedRowsRef = useRef(storedRows);
  storedRowsRef.current = storedRows;

  // Counter incremented by Effect A; Effect B decrements and skips if > 0.
  // Using a counter (not boolean) handles batched state updates where multiple
  // storedRows changes flush together — each write gets its own skip token.
  const pendingWritesRef = useRef(0);

  useEffect(() => {
    pendingWritesRef.current += 1;
    setValue?.(field.name, storedRows, {
      shouldDirty: true,
      shouldTouch: false,
      shouldValidate: false,
    });
  }, [field.name, setValue, storedRows]);

  // Resync local rows when an external reset pushes new data into RHF
  // (e.g. copy-from-ringi). Skipped for cycles where we just wrote to RHF.
  const watchedExternal = watch?.(field.name);
  useEffect(() => {
    if (pendingWritesRef.current > 0) { pendingWritesRef.current -= 1; return; }
    if (!Array.isArray(watchedExternal) || watchedExternal.length === 0) return;
    if (JSON.stringify(watchedExternal) === JSON.stringify(storedRowsRef.current)) return;
    setRows(normalizeRepeatRows(watchedExternal, childFields, initialVisibleRows));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchedExternal]);

  const updateCell = (rowIndex: number, childName: string, value: unknown) => {
    setRows((prev) => {
      const next = prev.map((row, i) => {
        if (i !== rowIndex) return row;
        const r = { ...row, [childName]: value };
        /* 初期値を他の項目から, within the row: columns whose default_from is this one
           follow it while untouched (seedFrom — same rule as top-level fields). */
        for (const c of childFields) {
          if (c.default_from !== childName) continue;
          const v = seedFrom(row[childName], value, row[c.name], c.type);
          if (v !== undefined) r[c.name] = v;
        }
        return r;
      });
      // Auto-calc nights when check-in or check-out date changes
      const nightsField = childFields.find((f) => f.validation?.validate_nights_from);
      if (nightsField) {
        const { check_in: ciKey, check_out: coKey } = nightsField.validation!.validate_nights_from as { check_in: string; check_out: string };
        if (childName === ciKey || childName === coKey) {
          const row = next[rowIndex];
          const ci = String(childName === ciKey ? value : (row[ciKey] ?? ''));
          const co = String(childName === coKey ? value : (row[coKey] ?? ''));
          if (ci && co) {
            const diff = Math.round((new Date(co).getTime() - new Date(ci).getTime()) / 86_400_000);
            if (diff >= 0) {
              return next.map((r, i) => i === rowIndex ? { ...r, [nightsField.name]: diff } : r);
            }
          }
        }
      }
      return next;
    });
  };

  const addRow = () => {
    setRows((prev) => prev.length >= maxRows ? prev : [...prev, blankRepeatRow(childFields)]);
  };

  const removeRow = (rowIndex: number) => {
    setRows((prev) => {
      if (prev.length <= Math.max(1, minRows)) return prev;
      return prev.filter((_, i) => i !== rowIndex);
    });
  };

  /* 複製 — copy THIS row directly below it. 事務所閉鎖時の申請 needs it because each
     row holds one 代休 answer for one person, so adding the next person means
     retyping the same date, times and 業務. `duplicate_clears` names the fields the
     copy must not inherit (担当者), or two rows would claim the same person. */
  const duplicateRow = (rowIndex: number) => {
    setRows((prev) => duplicateRowAt(prev, rowIndex, field.duplicate_clears ?? [], maxRows));
  };

  /* Server errors for individual 明細 cells (DynamicForm provides; absent elsewhere). */
  const cellErrors = useContext(CellErrorContext);

  const validateRows = () => {
    if (minRows > 0 && storedRows.length < minRows) {
      return lang === 'en' ? `Add at least ${minRows} row(s).` : `${minRows}行以上追加してください。`;
    }
    for (const [rowIndex, row] of storedRows.entries()) {
      /* Only the children this row actually SHOWS. A child hidden by an unmet condition cannot
         be filled in, so requiring it is a submit the applicant can never satisfy: a 代休=無 row
         demanded 代休取得予定日, which is not on screen for that row. The render filter alone was
         not enough — this validator is the second place that has to agree with the condition. */
      for (const child of rowVisibleChildren(childFields, row)) {
        /* 変更不可 自動採番: the server fills it at submit (migration 143) — empty here is
           correct, same skip as backend formValidation. */
        if (!child.required || child.auto_number_locked) continue;
        if (isEmptyValue(row[child.name])) {
          return `${localizedLabel(child, lang)} ${lang === 'en' ? `is required in row ${rowIndex + 1}.` : `は${rowIndex + 1}行目で必須です。`}`;
        }
      }
    }
    return true;
  };

  const addLabel = lang === 'en'
    ? (field.add_label_en || field.add_label || 'Add row')
    : (field.add_label || field.add_label_en || '行を追加');

  if (childFields.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-warmgray-200 bg-white/50 px-4 py-6 text-center text-sm text-warmgray-400">
        {lang === 'en' ? 'No row fields are configured yet.' : '行項目が設定されていません。'}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <input type="hidden" {...register(field.name, { validate: validateRows })} />
      <div className="rounded-2xl border border-white/80 bg-white/40 p-3 space-y-3">
        {rows.map((row, rowIndex) => (
          <div key={rowIndex} className="rounded-xl border border-surface-200/80 bg-white/80 p-3 shadow-sm space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-widest text-warmgray-400">
                {lang === 'en' ? `Row ${rowIndex + 1}` : `${rowIndex + 1}行目`}
              </span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => duplicateRow(rowIndex)}
                  disabled={rows.length >= maxRows}
                  title={lang === 'en' ? 'Copy this row below' : 'この行を下にコピー'}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-warmgray-400 hover:text-ringo-600 disabled:opacity-30 disabled:hover:text-warmgray-400"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 17.25v3.375c0 .621-.504 1.125-1.125 1.125h-9.75a1.125 1.125 0 0 1-1.125-1.125V7.875c0-.621.504-1.125 1.125-1.125H6.75a9.06 9.06 0 0 1 1.5.124m7.5 10.376h3.375c.621 0 1.125-.504 1.125-1.125V11.25c0-4.46-3.243-8.161-7.5-8.876a9.06 9.06 0 0 0-1.5-.124H9.375c-.621 0-1.125.504-1.125 1.125v3.5m7.5 10.375H9.375a1.125 1.125 0 0 1-1.125-1.125v-9.25m12 6.625v-1.875a3.375 3.375 0 0 0-3.375-3.375h-1.5a1.125 1.125 0 0 1-1.125-1.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H9.75" />
                  </svg>
                  {lang === 'en' ? 'Duplicate' : '複製'}
                </button>
                <button
                  type="button"
                  onClick={() => removeRow(rowIndex)}
                  disabled={rows.length <= Math.max(1, minRows)}
                  className="text-xs font-semibold text-warmgray-400 hover:text-red-500 disabled:opacity-30 disabled:hover:text-warmgray-400"
                >
                  {lang === 'en' ? 'Remove' : '削除'}
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-12 gap-x-4 gap-y-3">
              {/* Conditions inside a repeat group are evaluated against THIS ROW. DynamicForm's
                  conditional machinery only watches top-level fields, so a child's conditional_on
                  was never consulted here and 代休取得予定日 showed on every row regardless of
                  代休 — the row is the only place its own 代休 value exists. */}
              {rowVisibleChildren(childFields, row).map((child) => (
                <div
                  key={child.name}
                  className={`min-w-0 ${fieldColSpanClass(child)}`}
                >
                  <RepeatCell
                    groupName={field.name}
                    rowIndex={rowIndex}
                    field={child}
                    value={row[child.name]}
                    error={cellErrors?.get(cellPath(field.name, rowIndex, child.name))}
                    onChange={(value) => { cellErrors?.clear(cellPath(field.name, rowIndex, child.name)); updateCell(rowIndex, child.name, value); }}
                    onFillSibling={(name, value) => updateCell(rowIndex, name, value)}
                  />
                </div>
              ))}
            </div>
          </div>
        ))}

        <button
          type="button"
          onClick={addRow}
          disabled={rows.length >= maxRows}
          className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-dashed border-ringo-200 bg-ringo-50/30 px-4 py-3 text-sm font-semibold text-ringo-600 hover:bg-ringo-50 disabled:opacity-40 disabled:hover:bg-ringo-50/30 transition-colors"
        >
          <span className="text-base leading-none">+</span>
          {addLabel}
          <span className="text-[11px] text-ringo-400">({rows.length}/{maxRows})</span>
        </button>
        {/* 日付ごとの小計 — live while typing (the same table the read views show). */}
        <RepeatSubtotals field={field as never} rows={storedRows as Array<Record<string, unknown>>} />
      </div>
    </div>
  );
}

// Inline 1-level nested repeat group — no react-hook-form registration, just value/onChange
function NestedRepeatGroupInput({
  parentGroupName,
  parentRowIndex,
  field,
  value,
  onChange,
}: {
  parentGroupName: string;
  parentRowIndex: number;
  field: FormField;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const { lang } = useLang();
  const childFields = field.fields ?? [];
  const rows: Record<string, unknown>[] = Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
  const addLabel = (lang === 'en' ? (field.add_label_en ?? 'Add row') : (field.add_label ?? '行を追加'));
  const maxRows = field.max_rows ?? 50;

  const addRow = () => {
    const blank: Record<string, unknown> = { id: crypto.randomUUID() };
    childFields.forEach((cf) => { blank[cf.name] = cf.type === 'number' ? 0 : ''; });
    onChange([...rows, blank]);
  };

  const removeRow = (ri: number) => onChange(rows.filter((_, i) => i !== ri));

  const updateCell = (ri: number, name: string, val: unknown) => {
    onChange(rows.map((r, i) => i === ri ? { ...r, [name]: val } : r));
  };

  return (
    <div className="rounded-xl border border-warmgray-200 bg-warmgray-50/50 p-2 space-y-2">
      {rows.length === 0 ? (
        <p className="text-xs text-warmgray-400 text-center py-2">
          {lang === 'en' ? 'No rows yet' : '行がありません'}
        </p>
      ) : (
        <div className="space-y-2">
          {rows.map((row, ri) => (
            <div key={ri} className="rounded-lg border border-white/80 bg-white/70 p-2 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold text-warmgray-400">#{ri + 1}</span>
                <button type="button" onClick={() => removeRow(ri)} className="text-red-400 hover:text-red-600 text-xs">×</button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {rowVisibleChildren(childFields, row).map((cf) => (
                  <RepeatCell
                    key={cf.name}
                    groupName={`${parentGroupName}_${parentRowIndex}_${field.name}`}
                    rowIndex={ri}
                    field={cf}
                    value={row[cf.name]}
                    onChange={(val) => updateCell(ri, cf.name, val)}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      {rows.length < maxRows && (
        <button
          type="button"
          onClick={addRow}
          className="w-full flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-warmgray-300 bg-white/60 py-1.5 text-xs font-semibold text-warmgray-500 hover:border-ringo-300 hover:text-ringo-600 transition-colors"
        >
          <span className="text-base leading-none">+</span>
          {addLabel}
        </button>
      )}
    </div>
  );
}

function RepeatCell({
  groupName,
  rowIndex,
  field,
  value,
  onChange,
  onFillSibling,
  error,
}: {
  groupName: string;
  rowIndex: number;
  field: FormField;
  value: unknown;
  onChange: (value: unknown) => void;
  onFillSibling?: (name: string, value: unknown) => void;
  error?: string;
}) {
  const { lang } = useLang();
  const label = localizedLabel(field, lang);
  const requiredMark = field.required ? <span className="text-ringo-500 ml-0.5">*</span> : null;

  return (
    <div
      data-field-error={error ? 'true' : undefined}
      className={`flex flex-col gap-1.5 min-w-0 scroll-mt-24 ${error ? 'ring-1 ring-red-300 rounded-lg p-1.5 -m-1.5 bg-red-50/30' : ''}`}
    >
      <label className="text-xs font-bold text-warmgray-500 break-words [overflow-wrap:anywhere]">
        {label}{requiredMark}
      </label>
      {/* 補足説明 for a row column — row cells drew the label only, so a helper text set
          in the builder silently never appeared (事務所閉鎖時 出勤場所's 大阪本部 note). Same
          look as a top-level field; break-all so a long URL cannot stretch the row. */}
      {field.helper_text && (
        <p className="text-[11px] text-warmgray-400 -mt-0.5 break-all"><LinkifiedText text={field.helper_text} /></p>
      )}

      {field.type === 'text' && (
        field.auto_number ? (
          <AutoNumberCell value={value} onChange={onChange} rowIndex={rowIndex} placeholder={field.placeholder}
            locked={field.auto_number_locked} prefixed={field.auto_number_prefix === 'application'} />
        ) : (
          <input
            type="text"
            value={String(value ?? '')}
            onChange={(e) => onChange(e.target.value)}
            placeholder={field.placeholder}
            className="input"
          />
        )
      )}

      {/* The same UserPickerInput the top-level fields use, unchanged — it was
          simply never wired into repeat-group cells. Its 外部追加 box already
          covers naming someone with no account. */}
      {field.type === 'user_picker' && (
        <UserPickerInput
          field={field}
          setValue={((_n: unknown, v: unknown) => onChange(v)) as never}
          currentValue={String(value ?? '')}
        />
      )}

      {field.type === 'textarea' && (
        <textarea
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value)}
          placeholder={field.placeholder}
          className="input min-h-[90px] resize-y whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
          rows={3}
        />
      )}

      {field.type === 'number' && (
        field.auto_number ? (
          <AutoNumberCell value={value} onChange={onChange} rowIndex={rowIndex} placeholder={field.placeholder} numeric
            locked={field.auto_number_locked} prefixed={field.auto_number_prefix === 'application'} />
        ) : field.money ? (
          <MoneyInput value={value} onChange={onChange} placeholder={field.placeholder} />
        ) : (
          <NumberInput value={value} onChange={onChange} placeholder={field.placeholder} decimal={!!field.decimal} />
        )
      )}

      {field.type === 'date' && (
        <CalendarPicker
          value={String(value ?? '') || undefined}
          onChange={(val) => onChange(val)}
          required={field.required}
        />
      )}

      {field.type === 'time' && (
        <TimePicker
          value={String(value ?? '')}
          onChange={onChange}
          minTime={field.validation?.min_time}
          maxTime={field.validation?.max_time}
          step={field.validation?.step ?? 1}
        />
      )}

      {field.type === 'select' && (
        <CustomSelect
          value={String(value ?? '')}
          onChange={(val) => onChange(val)}
          options={normalizeOptions(field.options, lang)}
        />
      )}

      {field.type === 'checkbox' && (() => {
        const opts = normalizeOptions(field.options, lang);
        if (opts.length === 0) {
          return (
            <label className="inline-flex items-center gap-2 text-sm text-warmgray-700">
              <input
                type="checkbox"
                checked={Boolean(value)}
                onChange={(e) => onChange(e.target.checked)}
                className="w-4 h-4 accent-ringo-500"
              />
              {field.placeholder ?? label}
            </label>
          );
        }
        const current = new Set(Array.isArray(value) ? value.map(String) : (value ? [String(value)] : []));
        return (
          <div className="flex flex-wrap gap-2 rounded-xl bg-white/50 border border-white/80 px-3 py-2">
            {opts.map((o) => {
              const checked = current.has(o.value);
              return (
                <label key={o.value} className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                  checked ? 'border-ringo-200 bg-ringo-50 text-ringo-700' : 'border-surface-200 bg-white/70 text-warmgray-600'
                }`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => {
                      const next = new Set(current);
                      if (next.has(o.value)) next.delete(o.value); else next.add(o.value);
                      onChange(Array.from(next));
                    }}
                    className="w-3.5 h-3.5 accent-ringo-500"
                  />
                  {o.label}
                </label>
              );
            })}
          </div>
        );
      })()}

      {field.type === 'allowance_days' && (
        <div className="flex gap-1.5">
          {([{v:0,ja:'0日',en:'0 days'},{v:0.5,ja:'半日',en:'Half'},{v:1,ja:'1日',en:'1 day'}] as {v:0|0.5|1;ja:string;en:string}[]).map(({v,ja,en}) => (
            <button
              key={v}
              type="button"
              onClick={() => onChange(v)}
              className={`flex-1 py-2 rounded-xl text-xs font-semibold border transition-all ${
                Number(value) === v
                  ? 'bg-ringo-600 text-white border-ringo-600 shadow-sm'
                  : 'bg-white border-warmgray-200 text-warmgray-700 hover:border-ringo-300 hover:bg-ringo-50'
              }`}
            >
              {lang === 'en' ? en : ja}
            </button>
          ))}
        </div>
      )}

      {field.type === 'file' && (
        <RepeatFileInput
          groupName={groupName}
          rowIndex={rowIndex}
          field={field}
          value={String(value ?? '')}
          onChange={onChange}
        />
      )}

      {/* 証拠添付 per row — the evidence sits beside the fare it proves, which is what
          makes it checkable at a glance. No RepeatEvidenceInput wrapper is needed:
          EvidenceInput is already controlled, so the row's value and setter go straight
          in. field_name carries the row so uploads stay attributable. */}
      {field.type === 'evidence' && (
        <EvidenceInput
          value={String(value ?? '')}
          onChange={onChange}
          fieldName={`${groupName}.${rowIndex}.${field.name}`}
          fileCategory={field.file_category}
          kinds={field.evidence_kinds}
          maxItems={field.max_items}
          compact
        />
      )}

      {field.type === 'ai_file_reader' && (
        <RepeatAiFileInput
          groupName={groupName}
          rowIndex={rowIndex}
          field={field}
          value={String(value ?? '')}
          onChange={(v) => onChange(v)}
          onFillSibling={onFillSibling}
        />
      )}

      {field.type === 'repeat_group' && (
        <NestedRepeatGroupInput
          parentGroupName={groupName}
          parentRowIndex={rowIndex}
          field={field}
          value={value}
          onChange={onChange}
        />
      )}
      {error && <p className="text-xs text-ringo-500 flex items-start gap-1"><span>⚠</span><span>{error}</span></p>}
    </div>
  );
}

function RepeatFileInput({
  groupName,
  rowIndex,
  field,
  value,
  onChange,
}: {
  groupName: string;
  rowIndex: number;
  field: FormField;
  value: string;
  onChange: (value: string) => void;
}) {
  const { lang } = useLang();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [files, setFiles] = useState<UploadedFile[]>(() =>
    value
      .split(',')
      .filter(Boolean)
      .map((url, i) => parseFileUrl(url.trim(), i)),
  );
  const newUploadIds = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (files.length > 0 || !value) return;
    setFiles(value.split(',').filter(Boolean).map((url, i) => parseFileUrl(url.trim(), i)));
  }, [value, files.length]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files;
    if (!selected || selected.length === 0) return;

    setUploading(true);
    setUploadError(null);
    const formData = new FormData();
    Array.from(selected).forEach((f) => formData.append('files', f));
    formData.append('field_name', `${groupName}.${rowIndex}.${field.name}`);
    formData.append('folder', 'receipts');

    try {
      const res = await apiClient.post('/uploads', formData);
      const uploaded = (res.data.files as UploadedFile[]).map((f) => ({ ...f, url: f.url }));
      uploaded.forEach((f) => newUploadIds.current.add(f.id));
      const next = field.multiple ? [...files, ...uploaded] : uploaded.slice(-1);
      setFiles(next);
      onChange(next.map((f) => f.url).join(','));
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setUploadError(msg ?? (lang === 'en' ? 'Upload failed' : 'アップロードに失敗しました'));
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const removeFile = (id: string) => {
    if (newUploadIds.current.has(id)) {
      newUploadIds.current.delete(id);
      apiClient.delete(`/files/${id}`).catch(() => {});
    }
    const next = files.filter((f) => f.id !== id);
    setFiles(next);
    onChange(next.map((f) => f.url).join(','));
  };

  return (
    <div className="space-y-2">
      <label className={`relative flex items-center justify-center gap-2 rounded-xl border border-dashed px-3 py-4 cursor-pointer transition-colors ${
        uploading ? 'border-ringo-300 bg-ringo-50/40 opacity-70' : 'border-surface-300 bg-white/50 hover:border-ringo-300 hover:bg-ringo-50/20'
      }`}>
        <input
          ref={fileInputRef}
          type="file"
          multiple={field.multiple}
          accept={field.accept}
          className="sr-only"
          onChange={handleFileChange}
          disabled={uploading}
        />
        <span className="text-sm font-semibold text-warmgray-600">
          {uploading ? (lang === 'en' ? 'Uploading...' : 'アップロード中...') : (lang === 'en' ? 'Upload file' : 'ファイルを追加')}
        </span>
      </label>

      {uploadError && <p className="text-xs text-ringo-500">{uploadError}</p>}

      {files.length > 0 && (
        <ul className="space-y-1.5">
          {files.map((file) => (
            <li key={file.id} className="flex items-center gap-2 rounded-lg border border-white/80 bg-white/70 px-3 py-2 min-w-0">
              <FileThumb url={file.url} name={file.original_name} />
              <a href={file.url} target="_blank" rel="noopener noreferrer" title={file.original_name} className="flex-1 min-w-0 break-all line-clamp-2 text-xs font-semibold text-ringo-600 hover:text-ringo-700">
                {file.original_name}
              </a>
              <button type="button" onClick={() => removeFile(file.id)} className="text-warmgray-400 hover:text-red-500 text-sm">×</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── RepeatAiFileInput ─────────────────────────────────────────────────────────
// AI file reader variant for inside repeat_group rows. Unlike top-level
// AiFileReaderInput (which uses UseFormSetValue), this works with value/onChange
// callback pattern. OCR fills sibling row fields via onFillSibling.
function RepeatAiFileInput({
  groupName,
  rowIndex,
  field,
  value,
  onChange,
  onFillSibling,
}: {
  groupName: string;
  rowIndex: number;
  field: FormField;
  value: string;
  onChange: (value: string) => void;
  onFillSibling?: (name: string, value: unknown) => void;
}) {
  const { lang } = useLang();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const [ocrFileId, setOcrFileId] = useState<string | null>(null);
  const [ocring, setOcring] = useState(false);
  const [ocrErr, setOcrErr] = useState<string | null>(null);
  const [ocrPreview, setOcrPreview] = useState<Array<{key:string;label:string;value:string;type:'date'|'amount'|'custom';enabled:boolean}> | null>(null);
  const newUploadIds = useRef<Set<string>>(new Set());

  const [files, setFiles] = useState<UploadedFile[]>(() =>
    value.split(',').filter(Boolean).map((url, i) => parseFileUrl(url.trim(), i)),
  );

  const syncFiles = (next: UploadedFile[]) => {
    setFiles(next);
    onChange(next.map((f) => f.url).join(','));
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files;
    if (!selected || selected.length === 0) return;
    setUploading(true);
    setUploadErr(null);
    setOcrPreview(null);
    setOcrErr(null);

    const fd = new FormData();
    Array.from(selected).forEach((f) => fd.append('files', f));
    fd.append('field_name', `${groupName}.${rowIndex}.${field.name}`);
    if (field.file_category) fd.append('folder', field.file_category);

    try {
      const res = await apiClient.post('/uploads', fd);
      const uploaded = (res.data.files as UploadedFile[]);
      uploaded.forEach((f) => newUploadIds.current.add(f.id));
      const next = field.multiple ? [...files, ...uploaded] : uploaded.slice(-1);
      syncFiles(next);
      // AI reads the first image/PDF of this upload; other types are attached only.
      setOcrFileId(uploaded.find((f) => isAiReadable(f.mime))?.id ?? null);
      setOcrPreview(null);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setUploadErr(msg ?? (lang === 'en' ? 'Upload failed' : 'アップロードに失敗しました'));
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const removeFile = (id: string) => {
    if (newUploadIds.current.has(id)) {
      newUploadIds.current.delete(id);
      apiClient.delete(`/files/${id}`).catch(() => {});
    }
    const next = files.filter((f) => f.id !== id);
    syncFiles(next);
    if (ocrFileId === id) { setOcrFileId(null); setOcrPreview(null); }
  };

  const runOcr = async () => {
    if (!ocrFileId) return;
    setOcring(true);
    setOcrErr(null);
    setOcrPreview(null);
    try {
      const res = await apiClient.post(`/files/${ocrFileId}/ocr`, {
        extract_fields: (field.extract_fields ?? []).map((ef) => ({ name: ef.target, hint: ef.hint })),
      });
      const { date, amount, custom } = res.data as { date: string | null; amount: number | null; custom: Record<string, string | null> };
      const items: typeof ocrPreview = [];
      if (field.target_date_field) items.push({ key: field.target_date_field, label: lang === 'en' ? 'Date' : '日付', value: date ?? '', type: 'date', enabled: !!date });
      if (field.target_amount_field) items.push({ key: field.target_amount_field, label: lang === 'en' ? 'Amount' : '金額', value: amount !== null ? String(amount) : '', type: 'amount', enabled: amount !== null });
      for (const ef of (field.extract_fields ?? [])) {
        const found = custom?.[ef.target] ?? null;
        items.push({ key: ef.target, label: ef.hint, value: found ?? '', type: 'custom', enabled: !!found });
      }
      setOcrPreview(items);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setOcrErr(msg ?? (lang === 'en' ? 'OCR failed' : 'OCR処理に失敗しました'));
    } finally {
      setOcring(false);
    }
  };

  const applyOcrPreview = () => {
    if (!ocrPreview) return;
    for (const item of ocrPreview) {
      if (!item.enabled || !item.value) continue;
      if (item.type === 'amount') {
        const n = parseInt(item.value.replace(/[^0-9]/g, ''), 10);
        if (!isNaN(n)) onFillSibling?.(item.key, n);
      } else {
        onFillSibling?.(item.key, item.value);
      }
    }
    setOcrPreview(null);
  };

  const canOcr = !!ocrFileId && !!(field.target_date_field || field.target_amount_field || (field.extract_fields?.length ?? 0) > 0);

  return (
    <div className="space-y-2">
      <div
        onClick={() => fileInputRef.current?.click()}
        className={`flex items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-4 cursor-pointer transition-colors
          ${uploadErr ? 'border-red-300 bg-red-50/40' : 'border-violet-300/70 bg-violet-50/40 hover:bg-violet-50/80'}`}
      >
        <svg className="w-5 h-5 text-violet-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
        </svg>
        <span className="text-xs font-semibold text-violet-700">
          {uploading
            ? (lang === 'en' ? 'Uploading…' : 'アップロード中…')
            : (lang === 'en' ? 'Upload receipt' : '領収書をアップロード')}
        </span>
      </div>
      {/* hidden (not sr-only): opened via ref.click(), never needs focus.
          sr-only's 1px absolute box can trigger Chromium focus-scroll on
          picker-open, scrolling overflow:hidden containers off-screen. */}
      <input
        ref={fileInputRef}
        type="file"
        multiple={field.multiple}
        className="hidden"
        onChange={handleFileChange}
        disabled={uploading}
      />
      {uploadErr && <p className="text-xs text-red-500">⚠ {uploadErr}</p>}

      {files.length > 0 && (
        <ul className="space-y-1.5">
          {files.map((f) => (
            <li key={f.id} className="flex items-center gap-2 bg-white/70 border border-white/80 rounded-lg px-3 py-2">
              <FileThumb url={f.url} name={f.original_name} />
              <a href={f.url} target="_blank" rel="noopener noreferrer" title={f.original_name} className="flex-1 min-w-0 break-all line-clamp-2 text-xs font-semibold text-violet-700 hover:text-violet-900">
                {f.original_name}
              </a>
              <button type="button" onClick={() => removeFile(f.id)} className="text-warmgray-400 hover:text-red-500 text-sm leading-none">×</button>
            </li>
          ))}
        </ul>
      )}

      {canOcr && !ocrPreview && (
        <button
          type="button"
          onClick={runOcr}
          disabled={ocring}
          /* Same cues as the standalone reader (AiFileReaderInput): border, real
             elevation, hover lift, focus ring. This one had NO shadow and no border
             at all, which is what made it read as a coloured label rather than a
             control. Kept one size down because it lives inside a repeat-group row. */
          className="inline-flex items-center gap-1.5 rounded-xl border border-violet-700/30 bg-violet-600 px-4 py-2 text-xs font-bold text-white shadow-md
                     hover:bg-violet-700 hover:shadow-lg hover:-translate-y-px
                     active:translate-y-0 active:shadow-md
                     focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 focus-visible:ring-offset-2
                     disabled:opacity-50 disabled:shadow-md disabled:hover:translate-y-0 disabled:cursor-not-allowed
                     transition-all duration-150"
        >
          {ocring ? (
            <>
              <svg className="w-3 h-3 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
              </svg>
              {lang === 'en' ? 'Reading…' : '読み取り中…'}
            </>
          ) : (
            <>
              {/* Same wording and icon as the standalone reader — one control, one name. */}
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round"
                  d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" />
              </svg>
              {lang === 'en' ? 'Read amount with AI' : 'AIで金額を読み込む'}
            </>
          )}
        </button>
      )}

      {ocrPreview && (
        <div className="rounded-xl border border-violet-200/70 bg-violet-50/60 p-2.5 space-y-1.5">
          <p className="text-[10px] font-bold uppercase tracking-widest text-violet-700">
            {lang === 'en' ? 'AI found' : 'AI読み取り結果'}
          </p>
          {ocrPreview.map((item) => (
            <div key={item.key} className={`flex items-center gap-1.5 rounded-lg px-2 py-1 ${item.enabled ? 'bg-white/80 border border-violet-100' : 'opacity-40'}`}>
              <input type="checkbox" checked={item.enabled} onChange={(e) => setOcrPreview((p) => p?.map((x) => x.key === item.key ? { ...x, enabled: e.target.checked } : x) ?? null)} className="w-3 h-3 accent-violet-500 shrink-0" />
              <span className="text-[10px] text-warmgray-500 shrink-0 max-w-[40%] break-words leading-tight">{item.label}</span>
              <input
                type={item.type === 'date' ? 'date' : 'text'}
                value={item.value}
                onChange={(e) => setOcrPreview((p) => p?.map((x) => x.key === item.key ? { ...x, value: e.target.value, enabled: true } : x) ?? null)}
                className="input text-xs flex-1 min-w-0 py-0.5"
              />
            </div>
          ))}
          <div className="flex gap-1.5 pt-0.5">
            <button type="button" onClick={applyOcrPreview} className="flex-1 rounded-lg bg-violet-600 py-1 text-xs font-bold text-white hover:bg-violet-700">
              {lang === 'en' ? 'Fill' : '入力'}
            </button>
            <button type="button" onClick={() => setOcrPreview(null)} className="rounded-lg border border-warmgray-200 px-2 py-1 text-xs text-warmgray-500 hover:bg-warmgray-50">
              {lang === 'en' ? '×' : '×'}
            </button>
          </div>
        </div>
      )}

      {ocrErr && <p className="text-xs text-red-500">⚠ {ocrErr}</p>}
    </div>
  );
}
