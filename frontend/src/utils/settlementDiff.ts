/**
 * 申請／精算の差分 — which settlement fields were changed from the 稟議 value they were
 * copied from, and which never had a 稟議 counterpart at all.
 *
 * Pure. No React, no API. The detail page feeds it the two schemas and the two data
 * blobs and renders what comes back, which means the rules are pinned by
 * settlementDiff.test.ts without a browser.
 *
 * ── WHY NO SNAPSHOT ──────────────────────────────────────────────────────────
 * There is no stored "value at copy time" anywhere, and none is needed.
 * `copyRingiToSettlement` is pure and `form_data` is immutable once submitted, so
 * re-running it reproduces exactly the values the settlement form mounted with. The
 * backend never copies (no `copy_from` anywhere in backend/src) and the copy is not even
 * a button — it happens automatically in a frozen useMemo in Settlement.tsx — so there
 * is no copy event to hook either.
 *
 * Re-running the real function, rather than re-deriving the baseline here, is the point:
 * the diff cannot disagree with the copy about what "copied" means.
 *
 * Two accepted limits:
 *   · すべてクリア followed by retyping the same value reads as unchanged. It is, by value.
 *   · If 稟議 is resubmitted after the settlement was drafted, the diff is against the
 *     CURRENT 稟議 — which is what an approver comparing the two actually wants.
 */
import {
  copyRingiToSettlement, SKIP_TYPES, typesCompatible, flattenForLookup,
  type MinField,
} from './copyRingiToSettlement';

export type FieldOrigin =
  /** Has a 稟議 counterpart the copier would have used. */
  | 'copied'
  /** 申請時にないフィールド — no counterpart, so nothing to compare it against. */
  | 'new'
  /** computed / file / header — the copier never touches these, so neither do we. */
  | 'derived';

export interface FieldDiff {
  origin:  FieldOrigin;
  /** Only ever true for `copied`. */
  changed: boolean;
  /** The 稟議 value, so the UI can print 「⟵ 稟議 45,000円」 without re-deriving it. */
  ringiValue?: unknown;
}

const isBlank = (v: unknown): boolean => v === null || v === undefined || v === '';

/**
 * Scalar equality, loose on purpose.
 *
 * A copied value arrives verbatim, but once the applicant retypes it the same number can
 * come back as a string — `40000` vs `'40000'` is the same amount and must not light up
 * as 変更. Blank-vs-blank is equal too: '' and null and undefined all mean "nothing here"
 * in form data, and the copier skips empty sources entirely.
 */
function looseEq(a: unknown, b: unknown): boolean {
  if (isBlank(a) && isBlank(b)) return true;
  if (isBlank(a) || isBlank(b)) return false;
  return String(a) === String(b);
}

/**
 * Does `cur` still hold everything `baseline` put there?
 *
 * BASELINE-DRIVEN, and that is the whole trick. A plain deep-equal (or a
 * JSON.stringify comparison) marks every repeat_group as changed, because the settlement
 * row carries settlement-only columns the baseline row never had — EXPENSE_CLAIM's
 * `actual_items` copies from `expense_items` while its child `purchase_date` exists only
 * on the settlement side. Comparing only the keys the baseline holds asks the right
 * question: "did anything that WAS copied get edited?"
 *
 * Rows are paired by index, which is how the copier built them (`rows.map`), and the
 * row's `id` is carried in the baseline, so an inserted or deleted row shows up as a
 * length change rather than a silent re-alignment.
 */
function matchesBaseline(baseline: unknown, cur: unknown): boolean {
  if (Array.isArray(baseline)) {
    if (!Array.isArray(cur) || cur.length !== baseline.length) return false;
    return baseline.every((row, i) => matchesBaseline(row, cur[i]));
  }
  if (baseline !== null && typeof baseline === 'object') {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return false;
    const c = cur as Record<string, unknown>;
    return Object.keys(baseline as Record<string, unknown>)
      .every((k) => matchesBaseline((baseline as Record<string, unknown>)[k], c[k]));
  }
  return looseEq(baseline, cur);
}

/** Is there anything at all in this value? Used for "the 稟議 field was blank and the
 *  applicant filled it in", which is a change worth seeing even with no baseline. */
function hasValue(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  if (v !== null && typeof v === 'object') return Object.keys(v).length > 0;
  return !isBlank(v);
}

/**
 * Diff a settlement record against the 稟議 it was copied from.
 *
 * Keyed by SETTLEMENT field name. `field_group`s are walked through — same as
 * `flattenFieldGroups` in the detail grid, so the keys line up with the fields that get
 * drawn — while a `repeat_group` stays one entry: granularity is the field, not the cell.
 */
export function settlementDiff(
  formData:         Record<string, unknown> | null | undefined,
  ringiFields:      MinField[] | null | undefined,
  settlementFields: MinField[] | null | undefined,
  settlementData:   Record<string, unknown> | null | undefined,
): Map<string, FieldDiff> {
  const out = new Map<string, FieldDiff>();
  const sFields = settlementFields ?? [];
  const rFields = ringiFields ?? [];
  const ringi   = formData ?? {};
  const settle  = settlementData ?? {};
  if (sFields.length === 0) return out;

  const baseline = copyRingiToSettlement(ringi, rFields, sFields).values;
  const ringiMap = flattenForLookup(rFields);

  const classify = (sf: MinField): FieldDiff => {
    /* The copier's own skip list, imported rather than restated. */
    if (sf.computed || SKIP_TYPES.has(sf.type)) return { origin: 'derived', changed: false };
    if (sf.copy_from === '__none__') return { origin: 'new', changed: false };

    const srcName = sf.copy_from ?? sf.name;
    const rf = ringiMap.get(srcName);
    if (!rf) return { origin: 'new', changed: false };

    /* The type gate applies to regular fields only — for a repeat_group the copier does
       not consult the type at all, it just reads the rows (copyRingiToSettlement.ts:78).
       Mirroring that keeps the two in step. A type-incompatible pair is reported as
       `new` rather than as an unchanged copy, because the copier would never have
       filled it: calling it "copied, unchanged" would be a quiet lie. */
    if (sf.type !== 'repeat_group' && !typesCompatible(rf.type, sf.type)) {
      return { origin: 'new', changed: false };
    }

    const cur = settle[sf.name];
    if (!(sf.name in baseline)) {
      /* The copier skipped it because the 稟議 side was empty. A value here is something
         the applicant supplied at 精算 time — a change, with no baseline to show. */
      return { origin: 'copied', changed: hasValue(cur) };
    }
    /* NOTE, from the real data: a copied value can vanish. On 出張伺い the settlement
       schema carries has_accommodation / has_backpay / transport_mode, the copier seeds
       them, but the settlement form never renders an input for them, so they never reach
       settlement_data — 稟議 "no" against 精算 undefined. That IS a difference and is
       reported as one; it simply never gets drawn, because showOnDetail hides an empty
       field. Which is exactly why the counts must be taken over the VISIBLE fields
       (diffCounts' `visible` argument) — otherwise the chip advertises 変更 for rows that
       are not on the screen. Suppressing it here instead would be wrong: a form that
       sets detail_visibility:'always' does show the blank, and then the approver needs
       the mark. */
    const base = baseline[sf.name];
    return { origin: 'copied', changed: !matchesBaseline(base, cur), ringiValue: base };
  };

  const walk = (fields: MinField[]): void => {
    for (const sf of fields) {
      /* Structural only — it holds no value of its own, exactly as the copier and the
         detail grid's flattenFieldGroups both treat it. */
      if (sf.type === 'field_group') {
        if (sf.fields) walk(sf.fields);
        continue;
      }
      out.set(sf.name, classify(sf));
    }
  };
  walk(sFields);

  return out;
}

/** Counts for the 「変更 N件 · 新規 M件」 chip. `visible` limits it to the fields the grid
 *  actually draws — an empty settlement-only field is hidden by showOnDetail, and a chip
 *  advertising rows that are not on screen is worse than no chip. */
export function diffCounts(
  diff: Map<string, FieldDiff>,
  visible?: (name: string) => boolean,
): { changed: number; added: number } {
  let changed = 0;
  let added = 0;
  diff.forEach((d, name) => {
    if (visible && !visible(name)) return;
    if (d.changed) changed++;
    else if (d.origin === 'new') added++;
  });
  return { changed, added };
}
