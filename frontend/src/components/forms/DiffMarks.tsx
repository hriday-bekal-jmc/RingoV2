/**
 * 申請／精算の差分マーク — the shared rendering bits for a settlement field that changed
 * from its 稟議 value, or that never had one.
 *
 * Its own module so DetailFieldGrid (通常) and DetailTableView (表形式) can both use it:
 * the grid already imports the table view, so putting these there and importing back
 * would be a cycle. Both views showing the same marks is the point — the reason
 * showOnDetail was factored out of here in the first place was two views disagreeing
 * about what is on screen.
 *
 * ── THE TWO WEIGHTS ARE DELIBERATELY UNEQUAL ─────────────────────────────────
 * Across the real templates 31 of 99 settlement fields have no 稟議 counterpart — on
 * 出張伺い it is 21 of 38. 新規 is the common case and stays quiet, or it paints the page
 * and buries the 変更 sitting next to it. 変更 averages 1.2 per application, so it is the
 * rare, high-signal one and gets the loud treatment.
 *
 * Amber is not a new colour here: it already means "settlement differs from ringi" in
 * AmountPreview, the dashboard and the approvals list. Teal is deliberately NOT reused —
 * on these same views it already means "auto-calculated total".
 */
import { FieldValueContent } from './FieldValueDisplay';
import RepeatGroupDisplay from './RepeatGroupDisplay';
import type { FieldDiff } from '../../utils/settlementDiff';

/** 変更 / 新規, or nothing. */
export function DiffBadge({ diff, lang }: { diff?: FieldDiff; lang: string }) {
  const kind = diff?.changed ? 'changed' : diff?.origin === 'new' ? 'new' : null;
  return kind ? <MarkBadge kind={kind} lang={lang} /> : null;
}

/** The 変更 / 新規 pill itself — also used by structured bodies (外出届's outingDiff), so a
 *  changed leg and a changed field look identical. */
export function MarkBadge({ kind, lang }: { kind: 'changed' | 'new'; lang: string }) {
  const changed = kind === 'changed';
  return (
    <span className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-bold leading-none tracking-normal normal-case ${
      changed
        ? 'bg-amber-100 border border-amber-300 text-amber-800'
        : 'bg-warmgray-100 border border-warmgray-200 text-warmgray-500'
    }`}>
      {changed ? (lang === 'en' ? 'Changed' : '変更') : (lang === 'en' ? 'New' : '新規')}
    </span>
  );
}

/**
 * 「⟵ 稟議: 45,000円」 under a changed value.
 *
 * The badge says something moved; this says what it moved from, which is the question
 * the approver asks next and otherwise means flipping to the 申請内容 tab and hunting for
 * the field. Rendered through the same FieldValueContent as the live value, so 45000
 * reads as 45,000円 on both lines instead of appearing raw.
 *
 * Skipped when `long`: a changed repeat_group would render a whole second table inside
 * the box, and a textarea a second paragraph. The badge carries those, and the 申請内容
 * tab is one click away.
 */
export function RingiBaseline({ field, diff, long, lang, compact = false }: {
  field: any; diff?: FieldDiff; long: boolean; lang: string; compact?: boolean;
}) {
  if (!diff?.changed) return null;
  /* 参加者: the list is long, but WHO changed is short — and is the whole question. */
  if (diff.people) {
    const { added, removed, from, to } = diff.people;
    const en = lang === 'en';
    return (
      <div className={`mt-1.5 pt-1.5 border-t border-amber-200/70 font-medium normal-case tracking-normal space-y-0.5 ${
        compact ? 'text-[10px]' : 'text-[11px]'
      }`}>
        {added.length > 0 && (
          <p className="text-emerald-700">＋ {en ? 'Added' : '追加'}: {added.join('、')}</p>
        )}
        {removed.length > 0 && (
          <p className="text-rose-600">− {en ? 'Removed' : '削除'}: {removed.join('、')}</p>
        )}
        <p className="text-amber-600">
          ⟵ {en ? 'Application' : '稟議'}: {from}{en ? '' : '名'} → {to}{en ? '' : '名'}
        </p>
      </div>
    );
  }
  if (long) return null;
  /* undefined = the 稟議 side was blank, so there is no "from" to show — the applicant
     supplied something new rather than editing an existing figure. */
  const v = diff.ringiValue;
  if (v === undefined || v === null || v === '') return null;
  return (
    <div className={`mt-1.5 pt-1.5 border-t border-amber-200/70 font-medium text-amber-500 normal-case tracking-normal ${
      compact ? 'text-[10px]' : 'text-[11px]'
    }`}>
      <span className="mr-1">⟵ {lang === 'en' ? 'Application' : '稟議'}:</span>
      <FieldValueContent
        field={field}
        value={v}
        renderRepeat={(f2, v2) => <RepeatGroupDisplay field={f2} value={v2} compact />}
      />
    </div>
  );
}

/** Extra classes for the value cell/box of a changed field. Empty string otherwise, so
 *  the caller's existing computed-total rule still applies to everything else. */
export const changedValueClass = (diff?: FieldDiff): string =>
  diff?.changed ? 'border-amber-300 bg-amber-50/60 text-amber-800 font-bold' : '';

/** Is this field one of the 差分? */
export const isMarked = (diff?: FieldDiff): boolean =>
  diff?.changed === true || diff?.origin === 'new';

/**
 * 差分のみ表示 — prune a schema to the marked fields, keeping its shape.
 *
 * Done on the SCHEMA rather than on the flattened field list so both views filter
 * identically: the grid flattens, the table view re-reads the original tree to keep a
 * repeat_group whole, and filtering each separately is how they would drift apart.
 * A field_group survives only if something inside it did.
 */
export function filterToDiff(fields: any[], diff: Map<string, FieldDiff>): any[] {
  const out: any[] = [];
  for (const f of fields) {
    if (f?.type === 'field_group' && Array.isArray(f.fields)) {
      const kids = filterToDiff(f.fields, diff);
      if (kids.length) out.push({ ...f, fields: kids });
      continue;
    }
    if (isMarked(diff.get(f?.name))) out.push(f);
  }
  return out;
}
