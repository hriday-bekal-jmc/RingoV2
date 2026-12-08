// Shared read-only field grid for detail / approval / admin views.
// Renders each visible field's value inside a white block (bg-white/60 border …
// rounded-xl) in a 12-col responsive grid — the same layout the application
// detail page uses — so every read view looks identical, with the same
// preview / count / amount (円) / repeat-group rendering.

import { useLang } from '../../context/LanguageContext';
import { fieldLabel } from '../../i18n';
import { FieldValueContent, isLongField } from './FieldValueDisplay';
import { fieldColSpanClass, flattenFieldGroups } from './fieldLayout';
import { showOnDetail } from './fieldVisibility';
import RepeatGroupDisplay from './RepeatGroupDisplay';
import DetailTableView from './DetailTableView';
import type { DetailViewMode } from './detailView';
import type { FieldDiff } from '../../utils/settlementDiff';
import { DiffBadge, RingiBaseline, changedValueClass, filterToDiff } from './DiffMarks';
import { withAutoSubject } from '../../utils/subjectAuto';

// ── The grid ───────────────────────────────────────────────────────────────────
export default function DetailFieldGrid({
  schemaFields,
  data,
  settlement = false,
  dense = false,
  view = 'fields',
  diff,
  diffOnly = false,
}: {
  schemaFields: any[] | undefined | null;
  data: Record<string, any> | undefined | null;
  /** settlement view: highlight computed (auto-calculated) totals in teal */
  settlement?: boolean;
  /** dense = 提出前の確認 preview: tighter spacing, same col_span grid as the form */
  dense?: boolean;
  /**
   * 'table' = 表形式表示. Routed through this component on purpose: the detail page, the
   * approval modal and the admin modal all render through here, so the switch reaches every
   * read surface at once instead of each page growing its own copy.
   */
  view?: DetailViewMode;
  /**
   * 申請／精算の差分, keyed by settlement field name (utils/settlementDiff.ts). Optional:
   * the admin modal and the 稟議 pane pass nothing and render exactly as before.
   */
  diff?: Map<string, FieldDiff>;
  /** 差分のみ表示 — draw only the 変更 / 新規 fields. */
  diffOnly?: boolean;
}) {
  const { lang } = useLang();
  /* 件名の自動作成: an empty templated 件名 shows its generated text (utils/subjectAuto.ts). */
  const record = withAutoSubject(data ?? {});
  /* Pruned on the SCHEMA, before either view reads it, so 通常 and 表形式 filter
     identically — the table view re-reads this tree to keep a repeat_group whole. */
  const schema = diffOnly && diff ? filterToDiff(schemaFields ?? [], diff) : (schemaFields ?? []);
  /* Same size as in the form: a width the admin chose in the builder (col_span) always wins.
     Only 'auto' fields widen to full when their content is long (textarea, files, a long string). */
  const spanOf = (f: any, long: boolean) =>
    long && (!f.col_span || f.col_span === 'auto') ? 'col-span-1 md:col-span-12' : fieldColSpanClass(f);
  const fields = flattenFieldGroups(schema).filter((f: any) => showOnDetail(f, record));

  if (fields.length === 0) {
    return <p className="text-xs text-warmgray-300">—</p>;
  }

  // Table mode is a different presentation of the SAME fields — note it re-reads the original
  // schemaFields, not the flattened list, because a repeat_group has to stay whole to become a
  // table of rows. Visibility is decided by showOnDetail in both paths, so neither view can show
  // a field the other hides.
  if (view === 'table') {
    return <DetailTableView schemaFields={schema} data={record} settlement={settlement} dense={dense} diff={diff} />;
  }

  // ── Dense (提出前の確認 preview): same white-box field style as the detail page, tighter
  // spacing. Same 12-column grid and builder sizes (col_span) as the form and the detail
  // page — it used to force 2 columns, so a field set to 全幅 in the builder (e.g. 開催場所
  // 住所) was squeezed into half the preview. Long fields span the full width.
  if (dense) {
    return (
      <dl className="grid grid-cols-1 md:grid-cols-12 gap-x-5 gap-y-3">
        {fields.map((f: any) => {
          const val = record[f.name];
          const long = isLongField(f, val);
          const d = diff?.get(f.name);
          return (
            <div key={f.name} className={spanOf(f, long)}>
              <dt className="flex items-center gap-1.5 flex-wrap text-[10px] font-bold uppercase tracking-widest text-warmgray-400 mb-1">
                {fieldLabel(f, lang)}
                <DiffBadge diff={d} lang={lang} />
              </dt>
              <dd className={`text-sm font-medium text-warmgray-800 bg-white/60 border border-white/80 px-3.5 py-2.5 rounded-xl break-words min-h-[42px] ${
                changedValueClass(d)
                || (settlement && f.computed ? 'border-teal-200/60 bg-teal-50/40 text-teal-800 font-bold' : '')
              }`}>
                <FieldValueContent field={f} value={val} renderRepeat={(field, value) => <RepeatGroupDisplay field={field} value={value} />} />
                <RingiBaseline field={f} diff={d} long={long} lang={lang} />
              </dd>
            </div>
          );
        })}
      </dl>
    );
  }

  return (
    <dl className="grid grid-cols-1 md:grid-cols-12 gap-x-6 gap-y-4">
      {fields.map((f: any) => {
        const val = record[f.name];
        const long = isLongField(f, val);
        const d = diff?.get(f.name);
        return (
          <div key={f.name} className={spanOf(f, long)}>
            <dt className="flex items-center gap-1.5 flex-wrap text-[11px] font-bold uppercase tracking-widest text-warmgray-400 mb-1">
              {fieldLabel(f, lang)}
              <DiffBadge diff={d} lang={lang} />
            </dt>
            <dd className={`text-sm font-medium text-warmgray-800 bg-white/60 border border-white/80 px-3.5 py-2.5 rounded-xl break-words min-h-[42px] ${
              changedValueClass(d)
              || (settlement && f.computed ? 'border-teal-200/60 bg-teal-50/40 text-teal-800 font-bold' : '')
            }`}>
              <FieldValueContent
                field={f}
                value={val}
                renderRepeat={(field, value) => <RepeatGroupDisplay field={field} value={value} />}
              />
              <RingiBaseline field={f} diff={d} long={long} lang={lang} />
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
