/**
 * 他フェーズへコピー — copy one top-level field (with its children) from 稟議 to 精算 or back.
 *
 * A straight clone would carry settings that point at fields the other phase does not
 * have (a condition on a select that only exists in 稟議, a formula over 稟議 numbers),
 * or that may exist only once per schema (amount_field). Those are dropped here and
 * named in `removed`, so the builder can tell the admin what to re-set.
 *
 * Kept as-is: per-field settings with no reference (money, claim_date, auto_number,
 * receipt_number, detail_visibility, copy_keep, col_span …).
 */
import type { FormField } from './types';

export type Phase = 'ringi' | 'settlement';

/** Props whose value is the NAME of another field. */
const REF_PROPS = [
  'count_field', 'count_internal_field', 'count_external_field', 'pay_period_field',
  'source_address_field', 'source_mode_field', 'source_toll_field', 'source_location_field',
  'target_distance_field', 'target_date_field', 'target_amount_field',
  'sum_target', 'date_diff_from', 'date_diff_to', 'half_mode_field', 'default_from',
  'unique_rows_by',
] as const;

/** Formula names that are not field references: context values (_daily_rate) and Math. */
const FORMULA_BUILTINS = new Set(['Math', 'min', 'max', 'round', 'floor', 'ceil', 'abs']);

function allNames(fields: readonly FormField[]): Set<string> {
  const out = new Set<string>();
  for (const f of fields) {
    out.add(f.name);
    for (const c of f.fields ?? []) out.add(c.name);
  }
  return out;
}

const hasAmountField = (fields: readonly FormField[]) =>
  fields.some((f) => f.amount_field || (f.fields ?? []).some((c) => c.amount_field));

export function copyFieldToPhase(
  src: FormField, target: readonly FormField[], to: Phase,
): { field: FormField; removed: string[] } {
  const copy: FormField = JSON.parse(JSON.stringify(src));
  const removed: string[] = [];
  const taken = allNames(target);

  /* Same name when free: 申請内容をコピー and the difference view then pair it with the
     稟議 field without any setting. Taken → suffix, and point copy_from back. */
  let name = src.name;
  for (let n = 2; taken.has(name); n += 1) name = `${src.name}_${n}`;
  copy.name = name;

  if (to === 'settlement') {
    if (name !== src.name) copy.copy_from = src.name;
    if (copy.row_role && !copy.row_compare_with) copy.row_compare_with = src.name;
  } else {
    delete copy.copy_from;           // 精算-only settings
    delete copy.row_compare_with;
  }

  /* References may point at the field's own children (a group's sum) or at the target. */
  const known = new Set([...taken, copy.name, ...(copy.fields ?? []).map((c) => c.name)]);
  const label = (f: FormField) => f.label || f.name;

  const strip = (f: FormField) => {
    const rec = f as unknown as Record<string, unknown>;
    for (const p of REF_PROPS) {
      const v = rec[p];
      if (typeof v === 'string' && v && !known.has(v)) { delete rec[p]; removed.push(`${label(f)}: ${p}`); }
    }
    if (f.conditional_on?.field && !known.has(f.conditional_on.field)) {
      delete f.conditional_on; removed.push(`${label(f)}: 表示条件`);
    }
    if (f.formula) {
      const refs = f.formula.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
      if (refs.some((r) => !r.startsWith('_') && !FORMULA_BUILTINS.has(r) && !known.has(r))) {
        delete f.formula; delete f.computed; removed.push(`${label(f)}: 計算式`);
      }
    }
    if (f.extract_fields) {
      const keep = f.extract_fields.filter((x) => known.has(x.target));
      if (keep.length !== f.extract_fields.length) removed.push(`${label(f)}: AI抽出先`);
      f.extract_fields = keep;
    }
  };
  strip(copy);
  for (const c of copy.fields ?? []) strip(c);

  /* One headline amount per schema. */
  if (hasAmountField(target)) {
    if (copy.amount_field) { delete copy.amount_field; removed.push(`${label(copy)}: 金額項目`); }
    for (const c of copy.fields ?? []) {
      if (c.amount_field) { delete c.amount_field; removed.push(`${label(c)}: 金額項目`); }
    }
  }

  return { field: copy, removed };
}
