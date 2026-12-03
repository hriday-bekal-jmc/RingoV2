// Shared types, constants, and pure helpers for the form builder.
//
// Single source of truth imported by BOTH the legacy FormsTab editor and the
// new 3-panel FormBuilderV2. Keep this a leaf module (no imports from FormsTab
// or builder components) so there is never a circular-import hazard.
// utils/ is a leaf too, so importing the day-counting types from there is safe.
import type { DayExclusion } from '../../../utils/workingDays';

// ── Field option ──────────────────────────────────────────────────────────────
export interface FieldOption {
  value:    string;
  label_ja: string;
  label_en: string;
}

// ── Form field (full property surface — every feature the renderer supports) ────
export interface FormField {
  name:          string;
  label:         string;           // label_ja kept for backward compat
  label_en?:     string;
  type:          string;
  required?:     boolean;
  placeholder?:  string;
  helper_text?:  string;
  default_value?: string | number | boolean | null;
  options?:      FieldOption[];
  // Auto-sum: this field's numeric value contributes to `sum_target` field
  sum_target?:   string;
  // Auto-sum target: receives the sum, read-only in UI
  computed?:     boolean;
  // Multiple values (repeating row group)
  multiple?:     boolean;
  // Repeatable group fields. Stored as one JSON array under this field name.
  fields?:       FormField[];
  min_rows?:     number;
  max_rows?:     number;
  add_label?:    string;
  add_label_en?: string;
  /** repeat_group: child field names a duplicated row must NOT inherit (担当者). */
  duplicate_clears?: string[];
  /** repeat_group: 日付ごとの小計 — child column whose values group the number subtotals. */
  subtotal_by?:  string;
  validation?: {
    /** Shown verbatim instead of the generated min/max wording, which is English. */
    message?:   string;
    regex?:     string;
    min?:       number;
    max?:       number;
    maxlength?: number;
    min_time?:  string;
    max_time?:  string;
    step?:      number;
    /** date: must be ≥ the named sibling field value */
    date_after_or_equal?: string;
    /** date: must be ≤ the named sibling field value */
    date_before_or_equal?: string;
    /** time: must be ≥ the named sibling time field value (e.g. end_time ≥ start_time) */
    min_time_field?: string;
    /** number: must be ≤ the named sibling field value */
    max_from_field?: string;
    /** number (repeat_group row, e.g. nights): must equal the date diff between two sibling row fields */
    validate_nights_from?: { check_in: string; check_out: string };
  };
  /** number computed: days between two date fields */
  date_diff_from?: string;
  /** date_diff: sibling select naming which end(s) are half days (`start`|`end`|`both`),
   *  each half costing 0.5. Opt-in — only 休暇申請's 合計日数 sets it. */
  half_mode_field?: string;
  /** date_diff: which kinds of day do NOT count. Absent or empty = 暦日 — every day,
   *  which is what every schema without this prop already computes.
   *  `['WEEKEND','PUBLIC','COMPANY']` = 所定労働日数. Any subset is legal: a form that
   *  counts 祝日 but not 会社休日 is a combination, not a fourth mode. */
  date_diff_excludes?: DayExclusion[];
  /** date field: sibling date to seed this field from when empty or earlier (終了日 ← 開始日). */
  default_from?: string;
  date_diff_to?:   string;
  conditional_on?: {
    field:  string;
    equals: string | number | boolean | Array<string | number | boolean>;  // list = any of them
  };
  /** Layout width override. undefined = auto (type-based default).
   *  quarter|third|half|twothirds|threequarters|full (legacy: half|full). */
  col_span?: string;
  /** Show this field's value in the application list row (Approvals + History). */
  show_in_row?: boolean;
  /** Which list column this field feeds. Supersedes the raw show_in_row boolean;
   *  when unset, the backend infers from show_in_row + type (text→subject,
   *  number→amount, else→note). 'note' fields render as extra "label: value" chips. */
  row_role?: 'subject' | 'amount' | 'note';
  /**
   * For custom-renderer forms (e.g. transportation): field renders inside the
   * per-entry section instead of the top-level header section.
   */
  entry_field?: boolean;
  /**
   * allowance_days type: where to pull the per-day rate.
   * 'user_role' (default) = user's daily_allowance_rate from allowance_rates table.
   * 'custom' = flat custom_rate defined on this field (¥/day).
   */
  rate_source?: 'user_role' | 'custom';
  custom_rate?: number;
  /**
   * route_entry type: whether to show the "copy return route" button.
   * Legacy — superseded by show_round_trip. Default true when undefined.
   */
  show_copy_return?: boolean;
  /** route_entry: per-route 片道/往復 toggle (往復 doubles the fare). */
  show_round_trip?: boolean;
  /** route_entry: show a per-route travel date picker. */
  show_date?: boolean;
  /**
   * 重複チェックの対象日 — marks THIS date as a 利用日 the duplicate check compares
   * across forms. Opt-in: an unmarked form never takes part, which is also what keeps
   * 申請日 / 精算申請日 / 変更予定日 from producing a false duplicate on every repeat
   * filing. 'start' + 'end' on the same level form one range; ranges are the normal
   * case (every 出張伺い in the data is multi-day), so this is a 3-value select rather
   * than a boolean.
   */
  claim_date?: 'single' | 'start' | 'end' | 'none';
  /** route_entry: a 証拠 slot on EACH leg — the 乗換案内 URL / screenshot proving its fare. */
  show_proof?: boolean;
  /** route_entry: show transport-mode selector per route row. Options = selectable modes */
  show_mode?: boolean;
  /**
   * For number fields with show_in_row: name of the counterpart field in the
   * OTHER schema (ringi↔settlement) to compare against. When both values
   * exist and differ, the row is highlighted amber.
   */
  row_compare_with?: string;
  /** ai_file_reader: form field name to auto-fill with extracted date (YYYY-MM-DD) */
  target_date_field?: string;
  /** ai_file_reader: form field name to auto-fill with extracted amount (integer ¥) */
  target_amount_field?: string;
  /** ai_file_reader: custom semantic fields — [{target: fieldName, hint: "plain language description"}] */
  extract_fields?: Array<{ target: string; hint: string }>;
  /** ai_file_reader / file: Drive folder category for uploaded files */
  /** evidence: which attach buttons to offer. Unset = all three. */
  evidence_kinds?: ('image' | 'file' | 'url')[];
  /** evidence: cap on how many items one field may hold. Unset = unlimited. */
  max_items?: number;
  file_category?: 'receipts' | 'invoices' | 'transportation' | 'other';
  /** ai_file_reader / file: accepted file extensions, comma-separated (e.g. ".pdf,.jpg,.jpeg,.png"). Unset = no restriction. */
  accept?: string;
  /** repeat_group: child field name whose value must be unique across all rows (e.g. no two rows on the same date) */
  unique_rows_by?: string;
  /**
   * Application DETAIL page visibility (History / Approvals read view):
   * 'auto' (default) = show only when it has a value and its conditional_on is met;
   * 'always' = always show (renders — when empty); 'hidden' = never show.
   */
  detail_visibility?: 'auto' | 'always' | 'hidden';
  /** user_picker: sibling field name to auto-set with selected user count */
  count_field?: string;
  /** distance_lookup: sibling fields it reads from, and the number field it fills. */
  source_address_field?:  string;
  source_mode_field?:     string;
  /** 有料道路 select (USE / AVOID) — 'AVOID' asks Google for a toll-free route. */
  source_toll_field?:     string;
  /** 変更後の勤務地 select — distance lookup measures to that office (migration 142). */
  source_location_field?: string;
  /** select whose choices come from the DB ('work_locations'), not `options`. */
  options_source?:        string;
  target_distance_field?: string;
  /** user_picker: most people this field accepts. Absent = unlimited; 1 makes it a
   *  single-person picker. Enforced server-side too (formValidation.ts). */
  max_users?: number;
  /** user_picker: siblings auto-set with the 社内 / 社外 split of the picked people. */
  count_internal_field?: string;
  count_external_field?: string;
  /** date: sibling TEXT field to auto-fill with this date's 給与月度 (前月21日〜当月20日). */
  pay_period_field?: string;
  /** text: 件名の自動作成 — built by the server from `{field}` placeholders; hidden from the input form. */
  subject_template?: string;
  /** 入力欄を表示しない（自動作成のみ） — the input is not rendered; only the generated 件名 is used. */
  subject_auto_only?: boolean;
  /** number: safe math formula using sibling field names; implies computed=true */
  formula?: string;
  /** repeat_group sum target: child field name whose values are summed */
  sum_field?: string;
  /** number: display unit appended after value (e.g. '人', 'km') */
  unit?: string;
  /** number: show thousands separators (1234567 → 1,234,567) in read views. Default on; set false to disable. */
  thousands_sep?: boolean;
  /** number: currency — ¥ prefix + live comma formatting while typing + ¥ in read views. */
  money?: boolean;
  /** number: accept decimals (e.g. 12.3 km). Without it the input is whole numbers only —
   *  the browser's default `step` of 1, which is right for 人数/日数 and wrong for a
   *  distance. Set by migration (135/136), not yet exposed in the builder. */
  decimal?: boolean;
  /** text (in a repeat_group): prefill a zero-padded sequential row number (001, 002…). */
  auto_number?: boolean;
  /** 自動採番: server-assigned on submit, read-only to the applicant (migration 143). */
  auto_number_locked?: boolean;
  /** 自動採番: 'application' = 「申請番号-001」. */
  auto_number_prefix?: 'application';
  /** file / ai_file_reader: each uploaded receipt gets 「申請番号-001」 (migration 143). */
  receipt_number?: boolean;
  /** number: designates this field as the headline amount for accounting/settlements page */
  amount_field?: boolean;
  /**
   * Settlement copy: name of the ringi field to copy the value FROM when the user
   * clicks "申請内容をコピー". Defaults to this field's own name when unset.
   * Set on settlement fields whose name differs from the matching ringi field.
   */
  copy_from?: string;
  /**
   * "Copy as new application" — whether this field's value carries over.
   * undefined = type default (see `defaultKeepOnCopy`); explicit true/false overrides it.
   */
  copy_keep?: boolean;
}

export interface FormSchema {
  fields: FormField[];
}

export interface TemplateListItem {
  id:                          string;
  code:                        string;
  title:                       string;
  title_ja:                    string;
  pattern_id:                  number;
  is_active:                   boolean;
  is_protected?:               boolean;
  component_type?:             string | null;
  icon:                        string | null;
  icon_tone:                   string | null;
  gradient:                    string | null;
  description_ja:              string | null;
  description_en:              string | null;
  app_number_prefix:           string;
  app_number_digits:           number;
  active_version_id:           string | null;
  active_version_number:       number | null;
  active_version_created_at:   string | null;
  version_count:               number;
  application_count:           number;
}

export interface TemplateVersion {
  id:                 string;
  version_number:     number;
  schema_definition:  FormSchema;
  settlement_schema:  FormSchema | null;
  is_active:          boolean;
  notes:              string | null;
  created_at:         string;
  application_count:  number;
  created_by_name:    string | null;
}

export interface TemplateDetail {
  template: {
    id:                 string;
    code:               string;
    title:              string;
    title_ja:           string;
    pattern_id:         number;
    is_active:          boolean;
    is_protected?:      boolean;
    component_type?:    string | null;
    icon:               string | null;
    icon_tone:          string | null;
    gradient:           string | null;
    description_ja:     string | null;
    description_en:     string | null;
    app_number_prefix:  string;
    app_number_digits:  number;
  };
  versions: TemplateVersion[];
  allowed_dept_ids: string[];
}

export interface Department {
  id:   string;
  name: string;
}

// ── Curated gradient palette — admin picks via swatch grid (not free-text) ──────
export const GRADIENT_OPTIONS = [
  { val: 'from-sky-400 to-blue-500',         label: 'Sky' },
  { val: 'from-mustard-400 to-mustard-600',  label: 'Mustard' },
  { val: 'from-rose-400 to-pink-500',        label: 'Rose' },
  { val: 'from-violet-400 to-purple-500',    label: 'Violet' },
  { val: 'from-emerald-400 to-teal-500',     label: 'Emerald' },
  { val: 'from-amber-400 to-mustard-600',    label: 'Amber' },
  { val: 'from-ringo-400 to-ringo-600',      label: 'Ringo' },
  { val: 'from-teal-400 to-cyan-500',        label: 'Teal' },
  { val: 'from-slate-400 to-zinc-500',       label: 'Slate' },
  { val: 'from-indigo-400 to-violet-600',    label: 'Indigo' },
];

// ── Field type registry ─────────────────────────────────────────────────────────
/** evidence: which attach buttons the applicant is offered. Unset = all three. */
export type EvidenceKindProp = 'image' | 'file' | 'url';

export const FIELD_TYPES = [
  { value: 'text',           label_ja: 'テキスト',             label_en: 'Text' },
  { value: 'textarea',       label_ja: 'テキスト（複数行）',   label_en: 'Textarea' },
  { value: 'number',         label_ja: '数値',                label_en: 'Number' },
  { value: 'date',           label_ja: '日付',                label_en: 'Date' },
  { value: 'time',           label_ja: '時刻',                label_en: 'Time' },
  { value: 'select',         label_ja: 'プルダウン',           label_en: 'Select' },
  { value: 'checkbox',       label_ja: 'チェックボックス',     label_en: 'Checkbox' },
  { value: 'file',           label_ja: 'ファイル',             label_en: 'File upload' },
  { value: 'repeat_group',   label_ja: '繰り返しグループ',     label_en: 'Repeatable group' },
  { value: 'header',         label_ja: 'セクション見出し',     label_en: 'Section header' },
  // Reusable transport types — usable in any form via DynamicForm
  { value: 'allowance_days',  label_ja: '日当支給日数（0/半日/1日）',         label_en: 'Allowance days (0/half/1)' },
  { value: 'route_entry',     label_ja: '交通経路（乗車駅→降車駅・運賃）',   label_en: 'Transport route (from/to/fare)' },
  // AI-assisted file upload — uploads receipt/bill image, runs Gemini OCR, auto-fills target fields
  { value: 'ai_file_reader',  label_ja: 'AI領収書読み取り',                  label_en: 'AI receipt reader' },
  // Multi-select employees + free-add external names; auto-sets a count sibling field
  { value: 'user_picker',     label_ja: '参加者選択',                        label_en: 'User picker' },
  // Fetches a route distance from Google Maps into a sibling number field. Degrades
  // to a note when GOOGLE_MAPS_API_KEY is unset; the distance stays hand-typeable.
  { value: 'distance_lookup', label_ja: '通勤距離の取得',                     label_en: 'Distance lookup' },
  // 経路地図 — a Google Maps link built by the SERVER (通勤変更届 old_/new_route_map,
  // migration 139). Shown on detail only; on any other form it simply stays empty.
  { value: 'map_link',        label_ja: '経路地図リンク（通勤変更届・自動）',  label_en: 'Route map link (auto)' },
  // 証拠添付 — the applicant picks WHAT they are attaching (画像 / ファイル / URL) and
  // then attaches it. Several per field, kinds mixable. Exists because a fare is proved
  // either by a screenshot or by a 乗換案内 link, and a paid transit API was ruled out.
  { value: 'evidence',        label_ja: '証拠添付（画像・ファイル・URL）',    label_en: 'Evidence (image / file / URL)' },
];

export const REPEAT_CHILD_FIELD_TYPES = FIELD_TYPES.filter((ft) => ft.value !== 'header');
export const DEFAULT_REPEAT_MAX_ROWS = 50;

// ── Pure helpers ────────────────────────────────────────────────────────────────
// Normalize options: plain strings ["交通費", ...] → {value, label_ja, label_en} objects.
// Migrations often store options as plain strings; the builder always needs objects.
export function normalizeOptions(opts: unknown): FieldOption[] {
  if (!Array.isArray(opts)) return [];
  return opts.map((o) => {
    if (typeof o === 'string') return { value: o, label_ja: o, label_en: o };
    const obj = o as Record<string, string>;
    return {
      value:    obj.value    ?? obj.label_ja ?? obj.label ?? '',
      label_ja: obj.label_ja ?? obj.label    ?? obj.value ?? '',
      label_en: obj.label_en ?? obj.label_ja ?? obj.value ?? '',
    };
  });
}

// "Copy as new application" — type-based default for whether a field's value
// carries over. Dates/files are instance-specific and clear by default; every
// other type carries over unless the admin overrides it per-field.
export const COPY_CLEAR_BY_DEFAULT_TYPES = new Set(['date', 'file', 'ai_file_reader']);
export function defaultKeepOnCopy(type: string): boolean {
  return !COPY_CLEAR_BY_DEFAULT_TYPES.has(type);
}

export function normalizeFields(fields: FormField[]): FormField[] {
  return fields.map((f) => ({
    ...f,
    options: f.options ? normalizeOptions(f.options) : undefined,
    fields:  f.fields  ? normalizeFields(f.fields)   : undefined,
  }));
}

// EN inputs hidden in builder; EN stays blank until dev fills it via /dev/i18n.
export function mirrorFields(fields: FormField[]): FormField[] {
  return fields;
}

// Auto-generated unique template code (admin never sees/types it).
// Format: TMPL_<8 uppercase hex> (URL-safe, fits VARCHAR(50)).
export function genCode(): string {
  const rand = (crypto?.randomUUID?.() ?? Math.random().toString(16).slice(2)).replace(/-/g, '');
  return `TMPL_${rand.slice(0, 8).toUpperCase()}`;
}
