// Server-side form validation against admin-configured schema.
// RE2 is used for user-supplied regex patterns — it runs in linear time and
// cannot catastrophically backtrack (no ReDoS risk).
import RE2 from 're2';
import { evalFormula, formulaDeps } from './formulaEval';
import { payPeriodLabel } from './payPeriod';
import { countDays, EMPTY_CALENDAR, type Calendar, type DayExclusion } from './workingDays';
import { type RateRow } from './dailyRates';
import { customFormFor, type CustomFormModule, type CustomPhase } from './customForms';
import { applySubjectTemplates, SUBJECT_AUTO_KEY } from './subjectTemplate';
//
// Honours:
//   - required (skipped when field is hidden via conditional_on)
//   - validation.regex / min / max / maxlength
//   - conditional_on (hidden fields are exempt from required + validation)
//   - repeat_group (bounded JSON array of row objects)
//
// Returns array of { field, message }. Empty array = valid.
// Caller decides HTTP response (typically 400 with the array).

export interface FormField {
  name: string;
  label?: string;
  label_en?: string;
  type: string;
  required?: boolean;
  computed?: boolean;
  hidden?: boolean;
  /** 件名の自動作成 — when left empty, built from the entered data
   *  (services/subjectTemplate.ts). A typed value is kept. */
  subject_template?: string;
  /** 入力欄を表示しない — only the generated 件名 is used (needs subject_template). */
  subject_auto_only?: boolean;
  /** 自動採番 column — and whether the SERVER owns it (receipt numbers, migration 143). */
  auto_number?: boolean;
  auto_number_locked?: boolean;
  /** 'application' = prefix with the 申請番号 (RC-2026-000041-001). */
  auto_number_prefix?: string;
  /** file field: number each uploaded receipt 「申請番号-001」 (services/receiptNumbers.ts). */
  receipt_number?: boolean;
  formula?: string;
  sum_target?: string;
  /** user_picker: sibling number field auto-set to the count of picked users (参加人数) */
  count_field?: string;
  /** user_picker: sibling set to the count of people picked from the DIRECTORY (社内人数).
   *  Directory picks carry an id; names typed into 外部追加 do not. */
  count_internal_field?: string;
  /** user_picker: the most people this field accepts. Absent = unlimited.
   *  1 makes it a single-person picker (事務所閉鎖の申請's 一行につき担当者一人まで).
   *  Enforced HERE as well as in the UI: a cap that lives only in the component is
   *  not a cap, it is a suggestion that any direct POST ignores. */
  max_users?: number;
  /** user_picker: sibling set to the count of 外部追加 names (社外人数). */
  count_external_field?: string;
  /** date field: name of the TEXT field to auto-fill with this date's 月度. */
  pay_period_field?: string;
  /** marks a field as belonging to a custom entry-renderer form (e.g. transportation) */
  entry_field?: boolean;
  date_diff_from?: string;
  date_diff_to?:   string;
  /** date_diff field: sibling select naming WHICH end(s) are half days.
   *  Values: `start` | `end` | `both`; anything else (incl. `full`) = whole days. */
  half_mode_field?: string;
  /** date_diff field: which kinds of day do NOT count.
   *
   *  Absent or empty = 暦日, every day counts — what every schema without this prop
   *  already does, which is why the default is "no exclusions" rather than a mode
   *  name. `['WEEKEND','PUBLIC','COMPANY']` = 所定労働日数. Any subset is legal:
   *  出張 counts weekends, 休暇 does not, and a form that counts 祝日 but not 会社休日
   *  is a third combination rather than a third enum value.
   *
   *  See services/workingDays.ts. 土日出勤 is not listed — it is an override that
   *  re-adds a weekend day, not a kind to exclude. */
  date_diff_excludes?: DayExclusion[];
  fields?: FormField[];
  min_rows?: number;
  max_rows?: number;
  validation?: {
    /** Shown verbatim instead of the generated text. The generated min/max wording is
     *  English in an otherwise Japanese app, so a rule meant for applicants supplies its
     *  own sentence. */
    message?: string;
    regex?: string;
    min?: number;
    max?: number;
    maxlength?: number;
    min_time?: string;
    max_time?: string;
    /** time field: value must be ≥ the named sibling time field (e.g. end_time ≥ start_time) */
    min_time_field?: string;
    /** date field: value must be ≥ the named sibling field */
    date_after_or_equal?: string;
    /** date field: value must be ≤ the named sibling field */
    date_before_or_equal?: string;
    /** number field: value must be ≤ value of the named sibling field */
    max_from_field?: string;
    /** number field (nights): must equal date diff between two sibling fields in same row */
    validate_nights_from?: { check_in: string; check_out: string };
  };
  /** repeat_group: field name whose values must be unique across all rows */
  unique_rows_by?: string;
  conditional_on?: {
    field: string;
    equals: string | number | boolean | Array<string | number | boolean>;
  };
}

export interface FormSchema {
  fields: FormField[];
  /** Custom-renderer forms' builder settings (customForms registry). */
  custom_settings?: Record<string, unknown>;
}

/**
 * One failed rule. `field` is the path the client highlights (`name`, or
 * `group[2].child` with a 1-based row). `message` (Japanese) and `message_en` both
 * say WHICH field — including the 明細 row — and, for cross-field rules, name the
 * other field instead of only printing its value: 「日付は2026-09-15以降…」 did not
 * say which of a form's many dates set that limit.
 */
export interface ValidationError {
  field: string;
  message: string;
  message_en: string;
}

interface Label { ja: string; en: string }

/** Where a field sits — its label, prefixed by group + row inside a 明細. */
interface Ctx {
  labels: Map<string, Label>;
  scope?: Label;               // e.g. { ja: '交通費明細 2行目', en: 'row 2 of Transport' }
}

const ownLabel = (f: FormField): Label => ({
  ja: f.label || f.name,
  en: f.label_en || f.label || f.name,
});

function collectLabels(fields: FormField[], out = new Map<string, Label>()): Map<string, Label> {
  for (const f of fields) {
    if (!out.has(f.name)) out.set(f.name, ownLabel(f));
    if (Array.isArray(f.fields)) collectLabels(f.fields, out);
  }
  return out;
}

function where(f: FormField, ctx: Ctx): Label {
  const l = ownLabel(f);
  return ctx.scope
    ? { ja: `${ctx.scope.ja}の${l.ja}`, en: `${l.en} (${ctx.scope.en})` }
    : l;
}

const refLabel = (name: string, ctx: Ctx): Label => ctx.labels.get(name) ?? { ja: name, en: name };

const DEFAULT_REPEAT_MAX_ROWS = 50;

// field_group is a VISUAL container only — its children store their values at the
// top level (flat), exactly as if the group were not there. Flattening here lets
// every existing rule (required, validation, computed, sum, conditional) work
// unchanged. A group-level conditional_on is pushed down to children that lack
// their own, so hiding a group also exempts its children from required/validation.
function flattenGroups(fields: FormField[], inherited?: FormField['conditional_on']): FormField[] {
  const out: FormField[] = [];
  for (const f of fields) {
    if (f.type === 'field_group' && Array.isArray(f.fields)) {
      out.push(...flattenGroups(f.fields, f.conditional_on ?? inherited));
    } else if (inherited && !f.conditional_on) {
      out.push({ ...f, conditional_on: inherited });
    } else {
      out.push(f);
    }
  }
  return out;
}

function isEmptyValue(value: unknown): boolean {
  if (value == null || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function isMeaningfulValue(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  return !isEmptyValue(value);
}

function rowHasValue(row: Record<string, unknown>, fields: FormField[]): boolean {
  return fields.some((f) => f.type !== 'header' && isMeaningfulValue(row[f.name]));
}

function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function conditionMatches(
  field: FormField,
  localData: Record<string, unknown>,
  rootData: Record<string, unknown>,
): boolean {
  if (!field.conditional_on) return true;
  const got = localData[field.conditional_on.field] ?? rootData[field.conditional_on.field];
  const eq = field.conditional_on.equals;
  /* 「入力されている／いない場合」 — the builder offers these and the client honours them
     (frontend fieldVisibility.conditionMet). Without this branch the server compared the
     value to the literal '__filled__', treated every such field as HIDDEN, and so skipped its
     required check and left it out of every sum: client and server totals disagreed. */
  if (eq === '__filled__') return !isEmptyValue(got) && got !== false;
  if (eq === '__empty__')  return isEmptyValue(got) || got === false;
  if (got == null) return false;
  const eqArr = Array.isArray(eq) ? eq.map(String) : [String(eq)];
  const gotArr = Array.isArray(got) ? got.map(String) : [String(got)];
  return gotArr.some((v) => eqArr.includes(v));
}

/**
 * Validate form_data against schema. Hidden conditional fields are skipped
 * entirely: neither required nor validation rules apply to them.
 */
export function validateFormData(
  schema: FormSchema,
  data: Record<string, unknown>,
  custom?: { componentType: string | null | undefined; phase: CustomPhase },
): ValidationError[] {
  const errors: ValidationError[] = [];
  if (!schema?.fields) return errors;
  /* Custom-renderer forms validate their own shape (customForms registry). */
  const mod = customFormFor(custom?.componentType);
  if (mod) {
    const own = mod.validate(data, { phase: custom!.phase, fields: flattenGroups(schema.fields), settings: schema.custom_settings });
    return mod.headerFields ? [...validateFormData(schema, data), ...own] : own;
  }

  validateFieldList(flattenGroups(schema.fields), data, data, errors, '', { labels: collectLabels(schema.fields) });
  return errors;
}

/**
 * Values the SERVER supplies to a formula — never the client.
 *
 * Formula variables used to arrive the only way anything could: as keys inside
 * `data`, i.e. inside the request body. `_daily_rate` was even declared as a hidden
 * schema field so it would survive whitelisting. That made the caller's spread order
 * decide who won, and an applicant who posted `_daily_rate: 100000` in their
 * settlement was paid on it — 出張伺い's settlement_total is the amount_field.
 *
 * Context is a separate argument for that reason. It is applied AFTER sanitising, so
 * a client-supplied key of the same name is overwritten no matter how the caller
 * builds the object, and the hazard cannot come back through a refactor.
 */
export interface ComputeContext {
  /** The applicant's 日当 (yen/day), read from users.daily_allowance_rate. */
  _daily_rate?: number;
  /** 支給上限額 (yen/month) for the applicant's 勤務地. 0 when unassigned —
   *  deliberately not "unlimited"; see services/commuteRates.ts. */
  _commute_cap?: number;
  /** 距離別通勤手当 (yen/month), resolved from the distance ON THE FORM. The band
   *  table cannot be a formula — no comparisons in the expression language.
   *  Legacy single-distance field (`home_distance`); kept for versions before 136. */
  _commute_allowance?: number;
  /** 変更前 side's 距離別通勤手当 — 0 unless `old_mode` is 車/自転車/徒歩
   *  (see commuteRates.sideAllowance for why the gate lives server-side). */
  _old_allowance?: number;
  /** 変更後 side's 距離別通勤手当 — 0 unless `new_mode` is 車/自転車/徒歩. */
  _new_allowance?: number;
  /** 所定労働日数 — working days in the 月度 of 変更日, counted against 会社休日.
   *  Needs a calendar and a loop; neither exists in the expression language. */
  _scheduled_work_days?: number;
  /** 変更前の日数 — working days before 変更日 within the same 月度. */
  _days_before_change?: number;
  /** 出張精算 日当金額 — Σ 日当区分 × the rate on each row's 日付 (migration 140,
   *  services/dailyRates.ts). Replaces days × one rate when 日当 changes mid-trip. */
  _daily_allowance_amount?: number;
  /** 経路地図 links (通勤変更届, migration 139) — server-built Google Maps URLs, stored as
   *  the `{side}_route_map` fields. Strings, not formula variables. */
  old_route_map?: string;
  new_route_map?: string;
  /** 入社時申請 住宅手当 (migration 153): the amount for the エリア, and the エリア itself
   *  ('near' / 'far' / '' = 未判定). Only set on records that carry housing_allowance. */
  _housing_allowance?: number;
  housing_area?: string;
  /** 会社休日カレンダー for the span the submitted dates cover.
   *
   *  NOT a formula variable and NOT merged into form_data — it is stripped below
   *  before the spread, because it is a pair of collections, not a number, and
   *  storing it would write the whole holiday table into every application row.
   *  It exists here because `date_diff_excludes` needs a calendar and
   *  applyComputedFormData is synchronous with no database handle; the context is
   *  already the one channel that carries server-resolved values to it. */
  _calendar?: Calendar;
  /** The applicant's 日当 base + dated changes (migration 140). Like _calendar: consumed
   *  here, never stored — 交通費精算 prices each entry by the rate on its 日付. */
  _daily_rates?: { base: number; history: RateRow[] };
}

export function applyComputedFormData(
  schema:  FormSchema | null | undefined,
  data:    Record<string, unknown>,
  context: ComputeContext = {},
  componentType?: string | null,
  /** Which phase this data is — custom forms price differently (外出届: 日当 only at 精算). */
  phase?: CustomPhase,
): Record<string, unknown> {
  /* The calendar is consumed here, never stored. Everything else in the context is
     a number a formula may read, and goes on to overwrite any client-supplied key
     of the same name. */
  const { _calendar: calendar = EMPTY_CALENDAR, _daily_rates: dailyRates, ...numericContext } = context;
  const ctx = numericContext as Record<string, unknown>;
  if (!schema?.fields) return { ...data, ...ctx };

  // Flatten visual field_groups so computed/sum/formula/whitelist see children flat.
  const flatFields = flattenGroups(schema.fields);

  /* Custom-renderer forms (customForms registry) own their data shape and recompute
     their own money server-side. The context still overrides, so the client cannot
     state its own rate. ponytail: the entry_field sniff is the legacy fallback for a
     caller that does not pass component_type — 交通費精算 schemas carry entry_field. */
  const mod: CustomFormModule | undefined = customFormFor(componentType)
    ?? (flatFields.some((field) => field.entry_field === true) ? customFormFor('transportation') : undefined);
  if (mod) {
    const own = mod.compute({ ...data, ...ctx }, {
      fields: flatFields,
      dailyRates: { base: dailyRates?.base ?? 0, history: dailyRates?.history ?? [] },
      settings: schema.custom_settings,
      phase,
    });
    /* Header fields go through the normal engine (whitelist, formulas, context);
       the module's keys win on any overlap (grand_total is the module's money). */
    return mod.headerFields ? { ...applyComputedFormData(schema, data, context, null), ...own } : own;
  }

  const computedTargets = new Set(
    flatFields.filter((field) => field.type === 'number' && field.computed).map((field) => field.name),
  );
  const formulaFields = flatFields.filter(
    (field) => field.type === 'number' && field.formula,
  );
  // user_picker fields that auto-drive a sibling count field (参加人数 etc.)
  const countFields = flatFields.filter(
    (field) => !!field.count_field || !!field.count_internal_field || !!field.count_external_field,
  );
  // date fields that auto-fill a sibling with their 給与月度 (通勤変更届's 変更月度)
  const periodFields = flatFields.filter((field) => !!field.pay_period_field);
  const subjectFields = flatFields.filter((field) => !!field.subject_template?.trim());

  // Whitelist: only keep keys that exist in the schema + internal _seed marker.
  // Drops any unknown keys the client sends (prevents JSONB bloat / injection).
  const allowedKeys = new Set(flatFields.map((f) => f.name));
  allowedKeys.add('_seed'); // internal test-data marker — preserve if present
  allowedKeys.add(SUBJECT_AUTO_KEY); // which 件名 the server wrote (subjectTemplate.ts)
  const sanitised: Record<string, unknown> = {};
  for (const key of Object.keys(data)) {
    if (allowedKeys.has(key)) sanitised[key] = data[key];
  }
  /* AFTER the whitelist and after the client's own keys: the server's value for a
     context variable is the only one that can reach a formula. */
  Object.assign(sanitised, ctx);

  if (computedTargets.size === 0 && formulaFields.length === 0
      && countFields.length === 0 && periodFields.length === 0 && subjectFields.length === 0) return sanitised;

  const next: Record<string, unknown> = { ...sanitised };
  const totals = new Map<string, number>();
  /* A sum over NOTHING is 0 — not whatever the client sent. Every computed sum target
     starts at 0, so one that no visible row contributes to is still overwritten by the
     server. Without this a target was only set when at least one row added to it, and
     otherwise kept the CLIENT's number: harmless while 通勤変更届's route tables were
     required (some row always summed), but once a 車/自転車/徒歩 side hides its table
     via conditional_on, a posted `old_total_3m: 300000` would have been paid. Client
     values are untrusted (CLAUDE.md); that has to hold for an empty sum too. */
  for (const field of flatFields) {
    if (field.sum_target && computedTargets.has(field.sum_target)) totals.set(field.sum_target, 0);
    if (field.type !== 'repeat_group') continue;
    for (const child of field.fields ?? []) {
      if (child.sum_target && computedTargets.has(child.sum_target)) totals.set(child.sum_target, 0);
    }
  }

  const addToTarget = (target: string | undefined, value: unknown) => {
    if (!target || !computedTargets.has(target)) return;
    totals.set(target, (totals.get(target) ?? 0) + (Number(value) || 0));
  };

  for (const field of flatFields) {
    if (!conditionMatches(field, data, data)) continue;

    if (field.sum_target) {
      addToTarget(field.sum_target, data[field.name]);
    }

    if (field.type !== 'repeat_group' || !Array.isArray(data[field.name])) continue;

    const rows = data[field.name] as unknown[];
    for (const child of field.fields ?? []) {
      if (!['number', 'select', 'allowance_days'].includes(child.type) || !child.sum_target) continue;
      for (const row of rows) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
        const rowData = row as Record<string, unknown>;
        if (!conditionMatches(child, rowData, data)) continue;
        addToTarget(child.sum_target, rowData[child.name]);
      }
    }
  }

  totals.forEach((total, target) => {
    next[target] = total;
  });

  // Compute date-diff fields server-side (e.g. trip_duration from departure/return dates)
  for (const field of flatFields) {
    if (field.type === 'number' && field.date_diff_from && field.date_diff_to) {
      const from = String(next[field.date_diff_from] ?? '');
      const to   = String(next[field.date_diff_to]   ?? '');
      if (from && to) {
        /* 暦日 is the default and stays pure arithmetic — no calendar is consulted
           for a form that does not ask for one, so the four templates that predate
           this prop compute byte-identically and need no migration.

           With exclusions, countDays walks the span against the calendar. A span
           with no calendar loaded (a path that somehow passed no context) falls
           back to EMPTY_CALENDAR: weekends still drop out, 祝日 do not. That is an
           overcount, which someone reports — a silent 0 is not. */
        const excludes = field.date_diff_excludes;
        let diff = excludes?.length
          ? countDays(from, to, calendar, excludes)
          : Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1);
        /* Opt-in half days (休暇申請's 取得単位). The named select says WHICH end is the
           half, not merely that one is — an approver reading 「午前休 / 2.5日」 on a
           three-day request could not tell which day was short. Each half end costs 0.5,
           so `both` is -1.0.

           A ONE-day span is the special case: 開始日 = 終了日, so the day named is the
           same day either way and ANY half mode means 0.5 — `both` must not subtract
           twice and leave 0, which would read as "no leave taken". Guarded on diff > 0 so
           an inverted range stays 0 rather than going negative. */
        if (diff > 0 && field.half_mode_field) {
          const mode = String(next[field.half_mode_field] ?? '');
          const halves = mode === 'start' || mode === 'end' ? 1 : mode === 'both' ? 2 : 0;
          if (halves > 0) diff = diff === 1 ? 0.5 : diff - 0.5 * halves;
        }
        next[field.name] = diff;
      }
    }
  }

  /* Recalculate formula fields server-side — client value is untrusted.
   *
   * Repeated to a FIXED POINT, not once. This used to be a single pass in schema
   * order, so a formula whose dependency was another formula declared LATER read it
   * as 0 — silently, with no error, straight into whatever the field meant. 通勤変更届
   * hit exactly that: 支給額 sits next to the day counts it divides by (where it
   * belongs on screen) but divides the monthly figures computed two groups further
   * down, so it always stored 0 — and it is the amount_field, so the approval chip
   * and the accounting amount were 0 too.
   *
   * Ordering is the form builder's business, not a correctness requirement: an admin
   * dragging a field must not be able to zero a money field by accident.
   *
   * Bounded by the number of formula fields — enough for any acyclic chain, since
   * each pass settles at least one more field. A cycle simply stops at the cap with
   * whatever it had; there is nothing better to do and it must not hang.
   */
  const evalFormulaFields = (): boolean => {
    let changed = false;
    for (const field of formulaFields) {
      if (!field.formula) continue;
      const deps = formulaDeps(field.formula);
      const numValues: Record<string, number> = {};
      for (const dep of deps) {
        const v = next[dep];
        numValues[dep] = typeof v === 'number' ? v : parseFloat(String(v ?? '0')) || 0;
      }
      const result = evalFormula(field.formula, numValues);
      if (next[field.name] !== result) { next[field.name] = result; changed = true; }
    }
    return changed;
  };
  for (let pass = 0; pass < Math.max(1, formulaFields.length); pass++) {
    if (!evalFormulaFields()) break;
  }

  // Recalculate user-picker count fields (参加人数 etc.) — count must always equal
  // the number of picked participants, even on copy or a direct POST. Picker value
  // is stored as a JSON-stringified array (fallback: an already-parsed array).
  for (const field of countFields) {
    const raw = data[field.name];
    let list: unknown[] = [];
    if (Array.isArray(raw)) list = raw;
    else if (typeof raw === 'string' && raw.trim()) {
      try { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) list = parsed; } catch { /* malformed → empty */ }
    }
    /* 社内 = picked from the employee directory, which is the only thing that carries
       an id; 社外 = a name typed into 外部追加. 社外 is the REMAINDER rather than its
       own count, so the two always add up to the total. Mirrored in
       frontend/src/components/forms/participantCounts.ts. */
    const people   = list.filter((u) => typeof u === 'object' && u !== null) as { id?: unknown }[];
    const internal = people.filter((u) => typeof u.id === 'string' && u.id.trim() !== '').length;

    if (field.count_field)          next[field.count_field]          = people.length;
    if (field.count_internal_field) next[field.count_internal_field] = internal;
    if (field.count_external_field) next[field.count_external_field] = people.length - internal;
  }

  /* 給与月度 from a date — same "fill a sibling" shape as count_field above, and
     recomputed here for the same reason: the client's value is a convenience, not
     the record. 前月21日〜当月20日, so the 21st belongs to the next 月度. */
  for (const field of periodFields) {
    if (!field.pay_period_field) continue;
    const label = payPeriodLabel(next[field.name]);
    if (label) next[field.pay_period_field] = label;
  }

  /* 件名の自動作成 — last, so it reads the final computed values. Only fills a 件名
     the applicant left empty (or one that is still the text the server wrote). */
  /* subject_auto_only: no input is shown, so anything sent for it is ignored — the 件名 is
     always generated. A 件名 hidden by its condition (e.g. the other 申請区分's 件名) gets
     none, or the list could pick the wrong one. */
  for (const f of subjectFields) if (f.subject_auto_only) delete next[f.name];
  applySubjectTemplates(subjectFields.filter((f) => conditionMatches(f, next, next)), flatFields, next);

  return next;
}

function validateFieldList(
  fields: FormField[],
  localData: Record<string, unknown>,
  rootData: Record<string, unknown>,
  errors: ValidationError[],
  prefix: string,
  ctx: Ctx,
): void {
  for (const field of fields) {
    if (field.type === 'header') continue;
    if (!conditionMatches(field, localData, rootData)) continue;

    const path = prefix ? `${prefix}.${field.name}` : field.name;
    const value = localData[field.name];
    const w = where(field, ctx);
    const push = (ja: string, en: string, at = path) => errors.push({ field: at, message: ja, message_en: en });

    if (field.type === 'repeat_group') {
      validateRepeatGroup(field, value, rootData, errors, path, ctx);
      continue;
    }

    const empty = isEmptyValue(value);

    /* A locked 自動採番 value is assigned by the server AFTER validation (receiptNumbers
       stamps it once the 申請番号 exists), so an empty one is never the applicant's fault. */
    /* subject_template: an empty 件名 is allowed — the generated one stands in (subjectTemplate.ts). */
    if (field.required && empty && !field.auto_number_locked && !field.subject_template?.trim()) {
      push(`${w.ja}は必須です`, `${w.en} is required`);
      continue;
    }

    if (empty) continue;

    /* user_picker cap. Checked before the `validation` bail-out below, because
       max_users is a field prop rather than a validation rule — a field with a cap
       and no other rules would otherwise never be looked at.

       The value is a JSON array serialised to a string (react-hook-form stores
       strings). Unparseable input counts as 0 rather than throwing: the shape is
       the picker's business, and a cap must not become an accidental format check. */
    if (field.type === 'user_picker' && typeof field.max_users === 'number') {
      let picked = 0;
      try {
        const arr: unknown = typeof value === 'string' ? JSON.parse(value) : value;
        if (Array.isArray(arr)) picked = arr.length;
      } catch { picked = 0; }
      if (picked > field.max_users) {
        if (field.max_users === 1) push(`${w.ja}は1名のみ選択できます`, `${w.en}: select only one person`);
        else push(`${w.ja}は${field.max_users}名まで選択できます`, `${w.en}: select up to ${field.max_users} people`);
      }
    }

    const validation = field.validation;
    if (!validation) continue;

    const stringValue = String(value);
    /* A form-supplied sentence wins in both languages — the designer wrote it for applicants. */
    const custom = validation.message;

    if (validation.regex) {
      try {
        if (!new RE2(validation.regex).test(stringValue)) {
          push(custom ?? `${w.ja}の形式が正しくありません`, custom ?? `${w.en} has an invalid format`);
        }
      } catch {
        console.warn(`[formValidation] invalid regex on field ${path}: ${validation.regex}`);
      }
    }

    if (validation.maxlength != null && stringValue.length > validation.maxlength) {
      push(`${w.ja}は${validation.maxlength}文字以内で入力してください`, `${w.en} must be ${validation.maxlength} characters or less`);
    }

    if (field.type === 'number') {
      const num = Number(value);
      if (Number.isFinite(num)) {
        if (validation.min != null && num < validation.min) {
          push(custom ?? `${w.ja}は${validation.min}以上で入力してください`, custom ?? `${w.en} must be at least ${validation.min}`);
        }
        if (validation.max != null && num > validation.max) {
          push(custom ?? `${w.ja}は${validation.max}以下で入力してください`, custom ?? `${w.en} must be at most ${validation.max}`);
        }
        // max_from_field: value must be ≤ another field's value (e.g. days_total ≤ trip_duration)
        if (validation.max_from_field) {
          const cap = Number(rootData[validation.max_from_field] ?? localData[validation.max_from_field]);
          if (Number.isFinite(cap) && cap > 0 && num > cap) {
            const r = refLabel(validation.max_from_field, ctx);
            push(`${w.ja}（${num}）が「${r.ja}」（${cap}）を超えています`, `${w.en} (${num}) exceeds ${r.en} (${cap})`);
          }
        }
      }
    }

    if (field.type === 'date' && validation.date_after_or_equal) {
      const ref = String(rootData[validation.date_after_or_equal] ?? localData[validation.date_after_or_equal] ?? '');
      if (ref && String(value) < ref) {
        const r = refLabel(validation.date_after_or_equal, ctx);
        push(`${w.ja}は「${r.ja}」（${ref}）以降の日付を入力してください`, `${w.en} must be on or after ${r.en} (${ref})`);
      }
    }

    if (field.type === 'date' && validation.date_before_or_equal) {
      const ref = String(rootData[validation.date_before_or_equal] ?? localData[validation.date_before_or_equal] ?? '');
      if (ref && String(value) > ref) {
        const r = refLabel(validation.date_before_or_equal, ctx);
        push(`${w.ja}は「${r.ja}」（${ref}）以前の日付を入力してください`, `${w.en} must be on or before ${r.en} (${ref})`);
      }
    }

    if (field.type === 'number' && validation.validate_nights_from) {
      const { check_in, check_out } = validation.validate_nights_from;
      const cin  = String(localData[check_in]  ?? '');
      const cout = String(localData[check_out] ?? '');
      if (cin && cout && Date.parse(cout) > Date.parse(cin)) {
        const expected = Math.round((Date.parse(cout) - Date.parse(cin)) / 86400000);
        const actual   = Number(value);
        if (Number.isFinite(actual) && actual !== expected) {
          const a = refLabel(check_in, ctx), b = refLabel(check_out, ctx);
          push(`${w.ja}が「${a.ja}」〜「${b.ja}」の日数（${expected}泊）と一致しません`,
               `${w.en} does not match the nights between ${a.en} and ${b.en} (${expected})`);
        }
      }
    }

    // route_entry: validate each row's travel_date is within the trip date range
    if (field.type === 'route_entry') {
      const rows = Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
      const depDate = String(rootData['departure_date'] ?? localData['departure_date'] ?? '');
      const retDate = String(rootData['return_date']    ?? localData['return_date']    ?? '');
      const dep = refLabel('departure_date', ctx), ret = refLabel('return_date', ctx);
      rows.forEach((row, i) => {
        const td = String(row['travel_date'] ?? '');
        if (!td) return;
        const at = `${path}[${i + 1}].travel_date`;
        if (depDate && td < depDate) {
          push(`${w.ja} ${i + 1}行目の日付（${td}）は「${dep.ja}」（${depDate}）以降にしてください`,
               `Date (${td}) in row ${i + 1} of ${w.en} must be on or after ${dep.en} (${depDate})`, at);
        }
        if (retDate && td > retDate) {
          push(`${w.ja} ${i + 1}行目の日付（${td}）は「${ret.ja}」（${retDate}）以前にしてください`,
               `Date (${td}) in row ${i + 1} of ${w.en} must be on or before ${ret.en} (${retDate})`, at);
        }
      });
    }

    if (field.type === 'time') {
      // HH:mm format — browsers always emit this format, but validate defensively
      if (!/^\d{2}:\d{2}$/.test(stringValue)) {
        push(`${w.ja}は時刻（HH:mm）で入力してください`, `${w.en} must be a valid time (HH:mm)`);
      } else {
        // String comparison works correctly for zero-padded HH:mm in 24h format
        if (validation.min_time && stringValue < validation.min_time) {
          push(`${w.ja}は${validation.min_time}以降の時刻を入力してください`, `${w.en} must be ${validation.min_time} or later`);
        }
        if (validation.max_time && stringValue > validation.max_time) {
          push(`${w.ja}は${validation.max_time}以前の時刻を入力してください`, `${w.en} must be ${validation.max_time} or earlier`);
        }
        if (validation.min_time_field) {
          const ref = String(rootData[validation.min_time_field] ?? localData[validation.min_time_field] ?? '');
          if (ref && stringValue < ref) {
            const r = refLabel(validation.min_time_field, ctx);
            push(`${w.ja}は「${r.ja}」（${ref}）以降の時刻を入力してください`, `${w.en} must be at or after ${r.en} (${ref})`);
          }
        }
      }
    }
  }
}

function validateRepeatGroup(
  field: FormField,
  value: unknown,
  rootData: Record<string, unknown>,
  errors: ValidationError[],
  path: string,
  ctx: Ctx,
): void {
  const childFields = field.fields ?? [];
  const maxRows = boundedInt(field.max_rows, DEFAULT_REPEAT_MAX_ROWS, 1, DEFAULT_REPEAT_MAX_ROWS);
  // required:true with explicit min_rows:0 — force at least 1 row so required is meaningful
  const rawMin = boundedInt(field.min_rows, field.required ? 1 : 0, 0, maxRows);
  const minRows = field.required && rawMin === 0 ? 1 : rawMin;
  const w = where(field, ctx);
  const push = (ja: string, en: string, at = path) => errors.push({ field: at, message: ja, message_en: en });
  const tooFew = () => push(`${w.ja}は${minRows}行以上入力してください`, `${w.en} needs at least ${minRows} row(s)`);

  if (value == null || value === '') {
    if (minRows > 0) tooFew();
    return;
  }

  if (!Array.isArray(value)) {
    push(`${w.ja}の形式が正しくありません`, `${w.en} must be a list of rows`);
    return;
  }

  if (value.length > maxRows) {
    push(`${w.ja}は${maxRows}行までです`, `${w.en} allows up to ${maxRows} row(s)`);
    return;
  }

  const objectRows = value.filter(
    (row): row is Record<string, unknown> => typeof row === 'object' && row !== null && !Array.isArray(row),
  );
  if (objectRows.length !== value.length) {
    push(`${w.ja}に不正な行があります`, `${w.en} contains an invalid row`);
    return;
  }

  const rows = objectRows.filter((row) => rowHasValue(row, childFields));

  if (minRows > 0 && rows.length < minRows) {
    tooFew();
    return;
  }

  // Check uniqueness across rows if specified
  if (field.unique_rows_by) {
    const seen = new Map<string, number>();
    const uKey = field.unique_rows_by;
    const u = refLabel(uKey, ctx);
    objectRows.forEach((row, i) => {
      const v = row[uKey];
      if (v == null || v === '') return;
      const k = String(v);
      if (seen.has(k)) {
        push(`${w.ja} ${i + 1}行目の${u.ja}（${k}）が${(seen.get(k) ?? 0) + 1}行目と重複しています — 同じ値は1回のみ入力できます`,
             `${u.en} (${k}) in row ${i + 1} of ${w.en} duplicates row ${(seen.get(k) ?? 0) + 1} — each value may appear only once`,
             `${path}[${i + 1}].${uKey}`);
      } else {
        seen.set(k, i);
      }
    });
  }

  objectRows.forEach((row, rowIndex) => {
    if (!rowHasValue(row, childFields)) return;
    validateFieldList(childFields, row, rootData, errors, `${path}[${rowIndex + 1}]`, {
      labels: ctx.labels,
      scope: { ja: `${w.ja} ${rowIndex + 1}行目`, en: `row ${rowIndex + 1} of ${w.en}` },
    });
  });
}

/**
 * The 400 a route throws when validation fails. `message` keeps the joined Japanese
 * text (old clients, logs); `errors` carries the per-field list so the client can show
 * the user's language and mark each field red. Routes' catch blocks pass `errors` on.
 */
export function validationFailure(errors: ValidationError[]): Error & { status: number; errors: ValidationError[] } {
  return Object.assign(new Error(errors.map((e) => e.message).join(' / ')), { status: 400, errors });
}
