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

// ── Detail-page visibility rules ───────────────────────────────────────────────
// Moved to fieldVisibility.ts (pure, no React) so the 表形式 view model can share the exact
// same rule without importing this component. Re-exported here: every existing caller imports
// them from this file, and two views disagreeing about what is visible is the one bug this
// feature must not have.
export { isEmptyDetailValue, conditionMet, showOnDetail } from './fieldVisibility';

// ── The grid ───────────────────────────────────────────────────────────────────
export default function DetailFieldGrid({
  schemaFields,
  data,
  settlement = false,
  dense = false,
  view = 'fields',
}: {
  schemaFields: any[] | undefined | null;
  data: Record<string, any> | undefined | null;
  /** settlement view: highlight computed (auto-calculated) totals in teal */
  settlement?: boolean;
  /** dense = compact scan layout (approval modal): 2-col hairline rows, no boxes */
  dense?: boolean;
  /**
   * 'table' = 表形式表示. Routed through this component on purpose: the detail page, the
   * approval modal and the admin modal all render through here, so the switch reaches every
   * read surface at once instead of each page growing its own copy.
   */
  view?: DetailViewMode;
}) {
  const { lang } = useLang();
  const record = data ?? {};
  const fields = flattenFieldGroups(schemaFields ?? []).filter((f: any) => showOnDetail(f, record));

  if (fields.length === 0) {
    return <p className="text-xs text-warmgray-300">—</p>;
  }

  // Table mode is a different presentation of the SAME fields — note it re-reads the original
  // schemaFields, not the flattened list, because a repeat_group has to stay whole to become a
  // table of rows. Visibility is decided by showOnDetail in both paths, so neither view can show
  // a field the other hides.
  if (view === 'table') {
    return <DetailTableView schemaFields={schemaFields} data={record} settlement={settlement} dense={dense} />;
  }

  // ── Dense: same white-box field style as the detail page (label above value,
  // each value in its own contained box), but forced to a 2-column grid so the
  // approval modal stays compact. Long fields (textarea / repeat_group / user
  // lists) span the full width. Clear separation + document readability.
  if (dense) {
    return (
      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-3">
        {fields.map((f: any) => {
          const val = record[f.name];
          const long = isLongField(f, val);
          return (
            <div key={f.name} className={long ? 'sm:col-span-2' : ''}>
              <dt className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400 mb-1">{fieldLabel(f, lang)}</dt>
              <dd className={`text-sm font-medium text-warmgray-800 bg-white/60 border border-white/80 px-3.5 py-2.5 rounded-xl break-words min-h-[42px] ${
                settlement && f.computed ? 'border-teal-200/60 bg-teal-50/40 text-teal-800 font-bold' : ''
              }`}>
                <FieldValueContent field={f} value={val} renderRepeat={(field, value) => <RepeatGroupDisplay field={field} value={value} />} />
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
        return (
          <div key={f.name} className={long ? 'col-span-1 md:col-span-12' : fieldColSpanClass(f)}>
            <dt className="text-[11px] font-bold uppercase tracking-widest text-warmgray-400 mb-1">{fieldLabel(f, lang)}</dt>
            <dd className={`text-sm font-medium text-warmgray-800 bg-white/60 border border-white/80 px-3.5 py-2.5 rounded-xl break-words min-h-[42px] ${
              settlement && f.computed ? 'border-teal-200/60 bg-teal-50/40 text-teal-800 font-bold' : ''
            }`}>
              <FieldValueContent
                field={f}
                value={val}
                renderRepeat={(field, value) => <RepeatGroupDisplay field={field} value={value} />}
              />
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
