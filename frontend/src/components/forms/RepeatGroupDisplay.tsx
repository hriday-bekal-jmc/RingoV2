import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { useLang } from '../../context/LanguageContext';
import { FieldValueContent, isFileValue, isLongField } from './FieldValueDisplay';
import TopScrollbar from '../common/TopScrollbar';
import { conditionMet } from './fieldVisibility';
import { subtotalColumns, subtotalsBy } from '../../utils/repeatSubtotals';

export interface RepeatDisplayField {
  name: string;
  label: string;
  label_en?: string | null;
  type: string;
  fields?: RepeatDisplayField[];
  options?: Array<{ value: string; label_ja?: string; label_en?: string; label?: string }>;
  /**
   * 'table' renders the rows as one table instead of a card per row — set per form in the
   * schema (事務所閉鎖時 の 作業予定), because it only reads well for groups whose columns are
   * short and uniform. A group holding a long textarea or a file is still better as cards, so
   * this is opt-in rather than the default.
   */
  display_mode?: string | null;
  /** 日付ごとの小計: the row column to group on; every number column is summed per value. */
  subtotal_by?: string | null;
  unit?: string;
  money?: boolean;
  auto_number?: unknown;
}

/**
 * 日付ごとの小計 (在宅勤務申請: hours per day). One small table under the rows — same on the input
 * form, detail, preview, admin modal and PDF, since all of them render repeat groups through here
 * or call this directly (StandardInput's RepeatGroupInput). Nothing when `subtotal_by` is unset.
 */
export function RepeatSubtotals({ field, rows }: { field: RepeatDisplayField; rows: Array<Record<string, unknown>> }) {
  const { lang } = useLang();
  const keyField = field.subtotal_by ? field.fields?.find((f) => f.name === field.subtotal_by) : undefined;
  const cols = subtotalColumns(field.fields);
  if (!keyField || cols.length === 0 || rows.length === 0) return null;
  const { groups, total } = subtotalsBy(rows, keyField.name, cols);
  const th = 'px-2 py-1.5 text-[10px] font-bold uppercase tracking-widest text-warmgray-400 whitespace-nowrap';
  const numTd = 'px-2 py-1.5 text-right tabular-nums whitespace-nowrap';
  return (
    <div className="mt-2 rounded-xl border border-teal-100 bg-teal-50/40 overflow-x-auto">
      <p className="px-2 pt-2 text-[11px] font-bold text-teal-700">
        {lang === 'en' ? `Subtotal by ${labelFor(keyField, lang)}` : `${labelFor(keyField, lang)}ごとの小計`}
      </p>
      <table className="form-zebra w-full text-sm border-collapse">
        <thead>
          <tr className="border-b border-teal-100">
            <th className={`${th} text-left`}>{labelFor(keyField, lang)}</th>
            <th className={`${th} text-right`}>{lang === 'en' ? 'Rows' : '件数'}</th>
            {cols.map((c) => <th key={c.name} className={`${th} text-right`}>{labelFor(c, lang)}</th>)}
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <tr key={g.key} className="border-b border-teal-100/60">
              <td className="px-2 py-1.5 whitespace-nowrap text-warmgray-800">
                {g.key ? <FieldValueContent field={keyField} value={g.key} />
                       : <span className="text-warmgray-400 text-xs">{lang === 'en' ? '(no date)' : '（未入力）'}</span>}
              </td>
              <td className={`${numTd} text-warmgray-500`}>{g.count}</td>
              {cols.map((c) => (
                <td key={c.name} className={`${numTd} font-semibold text-warmgray-800`}>
                  <FieldValueContent field={c} value={g.sums[c.name]} />
                </td>
              ))}
            </tr>
          ))}
          <tr className="bg-teal-50/70">
            <td className="px-2 py-1.5 font-bold text-teal-800">{lang === 'en' ? 'Total' : '合計'}</td>
            <td className={`${numTd} text-teal-800`}>{total.count}</td>
            {cols.map((c) => (
              <td key={c.name} className={`${numTd} font-bold text-teal-800`}>
                <FieldValueContent field={c} value={total.sums[c.name]} />
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function labelFor(field: RepeatDisplayField, lang: 'ja' | 'en'): string {
  return lang === 'en' && field.label_en ? field.label_en : field.label;
}

function isBlank(value: unknown): boolean {
  if (value == null || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/**
 * A table cell that refuses to wreck the row.
 *
 * The point of a table is that rows are the same height and the eye can travel down a column.
 * One 業務 cell holding three sentences destroys that: the row grows to five lines, every other
 * column becomes whitespace, and the table is worse than the cards it replaced. So text past two
 * lines is clamped, and 全文 opens THAT cell — which grows its row to fit.
 *
 * The button appears only when the text is genuinely cut off, and that has to be MEASURED, not
 * guessed. Deciding from the field type ("it's a textarea") put a 全文 button under 「はい」;
 * deciding from string length cannot know the column is 22rem wide on one screen and half that
 * on a laptop. So the clamped element is asked whether it actually overflowed, and re-asked
 * whenever the column resizes.
 *
 * Chosen over a tooltip: a tooltip cannot be copied, does not exist on touch, and is invisible
 * when printing. Print un-clamps everything instead — see the @media print block in index.css.
 */
function TableCell({ children, clamp }: { children: React.ReactNode; clamp: boolean }) {
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { lang } = useLang();

  useLayoutEffect(() => {
    const el = ref.current;
    // While open the element is unclamped, so it never overflows — measuring then would decide
    // the text is short and remove the button that closes it again.
    if (!clamp || open || !el) return;
    const check = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    check();
    // Column widths shift with the viewport and with sibling content, so a cell that fits today
    // can be cut off after a resize.
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [clamp, open, children]);

  if (!clamp) return <>{children}</>;

  return (
    <div className="min-w-0">
      {/* `clampable` is what print CSS targets to show the full text on paper. */}
      <div ref={ref} className={open ? '' : 'clampable line-clamp-2'}>{children}</div>
      {(overflows || open) && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="no-print mt-0.5 text-[10px] font-bold text-ringo-500 hover:text-ringo-700"
        >
          {open ? (lang === 'en' ? '− less' : '− 閉じる') : (lang === 'en' ? '+ more' : '+ 全文')}
        </button>
      )}
    </div>
  );
}

/**
 * One row as a label/value card. Shared by the card view and by a table row's expansion, so the
 * "open this row" state cannot drift from what the normal view shows.
 */
function RowCard({ row, childFields, lang, cell }: {
  row: Record<string, unknown>;
  childFields: RepeatDisplayField[];
  lang: 'ja' | 'en';
  cell: (row: Record<string, unknown>, child: RepeatDisplayField) => React.ReactNode;
}) {
  const fields = (childFields.length
    ? childFields
    : Object.keys(row).map((name) => ({ name, label: name, type: 'text' })))
    // Per row: a 代休=無 row has no 代休取得予定日 to show.
    .filter((c: any) => !c.conditional_on || conditionMet(c.conditional_on, row));
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-2">
      {fields.map((child) => {
        const raw = row[child.name];
        const full = isLongField(child, raw) || child.type === 'file' || isFileValue(raw);
        return (
          <div key={child.name} className={`min-w-0 ${full ? 'md:col-span-2' : ''}`}>
            <dt className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400 mb-0.5 break-words [overflow-wrap:anywhere]">
              {labelFor(child, lang)}
            </dt>
            <dd className="text-sm font-medium text-warmgray-800 break-words [overflow-wrap:anywhere]">
              {cell(row, child)}
            </dd>
          </div>
        );
      })}
    </div>
  );
}

export default function RepeatGroupDisplay({
  field,
  value,
  compact = false,
}: {
  field: RepeatDisplayField;
  value: unknown;
  compact?: boolean;
}) {
  const { lang, t } = useLang();
  /* Which rows are opened out into a full card. A Set, not a single index: an approver comparing
     two entries needs both open at once, and a modal can only ever show one. Inline expansion
     also keeps the row in place — a popup loses the position you were reading from. */
  const [openRows, setOpenRows] = useState<Set<number>>(new Set());
  const tableRef = useRef<HTMLDivElement>(null);
  const toggleRow = (i: number) => setOpenRows((prev) => {
    const next = new Set(prev);
    if (next.has(i)) next.delete(i); else next.add(i);
    return next;
  });
  const rows = Array.isArray(value)
    ? value.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null && !Array.isArray(row))
    : [];
  const allChildren = field.fields?.filter((f) => f.type !== 'header' && f.type !== 'repeat_group') ?? [];

  if (rows.length === 0) {
    return <span className="text-warmgray-300 text-xs">{t('not_entered')}</span>;
  }

  /* A column belongs to the whole table, not to one row, so a conditional child keeps its column
     when ANY row satisfies the condition — rows that do not just leave the cell empty. Dropping
     the column per row is not expressible in a table, and dropping it whenever one row fails
     would hide data that other rows hold. */
  const childFields = allChildren.filter(
    (c: any) => !c.conditional_on || rows.some((row) => conditionMet(c.conditional_on, row)));

  const cell = (row: Record<string, unknown>, child: RepeatDisplayField) =>
    isBlank(row[child.name]) && child.type !== 'allowance_days'
      ? <span className="text-warmgray-300 text-xs">{t('not_entered')}</span>
      : <FieldValueContent field={child} value={row[child.name]} />;

  /* Table view — 入力内容はテーブル表示に. One header row instead of repeating every label on
     every row, which is what makes a 5-row 作業予定 readable at a glance. Scrolls inside its own
     container: a wide table must never make the whole detail page scroll sideways. */
  if (field.display_mode === 'table' && childFields.length > 0) {
    return (
      <div>
      <div className="rounded-xl border border-white/80 bg-white/70">
        {/* Reachable from anywhere in the table: a wide 明細 with 20 rows would otherwise hide
            its scrollbar under the last row. */}
        <TopScrollbar targetRef={tableRef} />
        <div ref={tableRef} className="overflow-x-auto scrollbar-none">
        <table className="form-zebra w-full text-sm border-collapse">
          <thead>
            <tr className="border-b border-warmgray-100">
              {/* Sticky so the row number stays put while wide tables scroll sideways — losing
                  track of which row you are reading is the other way a table stops helping. */}
              <th className="sticky left-0 z-10 bg-white/90 px-2 py-2 text-left text-[10px] font-bold uppercase tracking-widest text-warmgray-400 w-8">#</th>
              <th className="no-print w-6" />
              {childFields.map((child) => (
                <th
                  key={child.name}
                  className="px-2 py-2 text-left text-[10px] font-bold uppercase tracking-widest text-warmgray-400 whitespace-nowrap"
                >
                  {labelFor(child, lang)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => {
              const isOpen = openRows.has(rowIndex);
              /* 行毎に背景色を入れ替え: by row INDEX, not CSS even:, because an opened row adds an
                 extra <tr> that would flip every stripe below it. The sticky # cell needs the same
                 (opaque) colour or it shows white over a tinted row while scrolling sideways. */
              const stripe = isOpen ? 'bg-ringo-50' : rowIndex % 2 ? 'bg-warmgray-100' : 'bg-white';
              return (
              <Fragment key={rowIndex}>
              <tr className={`border-b border-warmgray-100/60 last:border-0 align-top ${stripe}`}>
                <td className={`sticky left-0 z-10 px-2 py-2 text-[11px] tabular-nums text-warmgray-400 ${stripe}`}>{rowIndex + 1}</td>
                <td className="no-print px-0 py-2 align-top">
                  <button
                    type="button"
                    onClick={() => toggleRow(rowIndex)}
                    aria-expanded={isOpen}
                    title={lang === 'en' ? 'Show this row in full' : 'この行を全項目表示'}
                    className="w-5 h-5 rounded-md flex items-center justify-center text-warmgray-400 hover:text-ringo-600 hover:bg-ringo-50 transition-colors"
                  >
                    <svg className={`w-3 h-3 transition-transform ${isOpen ? 'rotate-90' : ''}`}
                         fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                    </svg>
                  </button>
                </td>
                {childFields.map((child) => {
                  const long = isLongField(child, row[child.name]);
                  return (
                    <td
                      key={child.name}
                      /* max-w caps the damage a single long column can do to the others; the
                         short columns keep nowrap so dates and times never wrap mid-value. */
                      className={`px-2 py-2 text-warmgray-800 break-words [overflow-wrap:anywhere] ${
                        long ? 'min-w-[12rem] max-w-[22rem]' : 'whitespace-nowrap'}`}
                    >
                      <TableCell clamp={child.type !== 'file'}>{cell(row, child)}</TableCell>
                    </td>
                  );
                })}
              </tr>
              {/* The row, opened out. Same card the 通常表示 uses, so nothing is worded or laid
                  out differently just because you arrived at it from the table. */}
              {isOpen && (
                <tr className="bg-ringo-50/30 border-b border-warmgray-100/60">
                  <td colSpan={childFields.length + 2} className="px-3 py-3">
                    <RowCard row={row} childFields={allChildren} lang={lang} cell={cell} />
                  </td>
                </tr>
              )}
              </Fragment>
              );
            })}
          </tbody>
        </table>
        </div>
      </div>
      <RepeatSubtotals field={field} rows={rows} />
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {rows.map((row, rowIndex) => (
        <div
          key={rowIndex}
          className={`rounded-xl border border-white/80 bg-white/70 ${compact ? 'p-2.5' : 'p-3'} space-y-2 min-w-0`}
        >
          <div className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400">
            {lang === 'en' ? `Row ${rowIndex + 1}` : `${rowIndex + 1}行目`}
          </div>
          <RowCard row={row} childFields={allChildren} lang={lang} cell={cell} />
        </div>
      ))}
      <RepeatSubtotals field={field} rows={rows} />
    </div>
  );
}
