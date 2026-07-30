// Shared read-only field grid for detail / approval / admin views.
// Renders each visible field's value inside a white block (bg-white/60 border …
// rounded-xl) in a 12-col responsive grid — the same layout the application
// detail page uses — so every read view looks identical, with the same
// preview / count / amount (円) / repeat-group rendering.

import { useLang } from '../../context/LanguageContext';
import { fieldLabel } from '../../i18n';
import { FieldValueContent, isLongField } from './FieldValueDisplay';
import { fieldColSpanClass, flattenFieldGroups } from './fieldLayout';
import RepeatGroupDisplay from './RepeatGroupDisplay';

// ── Detail-page visibility rules (reused across every read view) ───────────────
export function isEmptyDetailValue(v: unknown): boolean {
  if (v == null || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

// Is a field's conditional_on satisfied by the record's data? Mirrors the form's
// own logic (value / __filled__ / __empty__ / array-of-allowed).
export function conditionMet(cond: any, data: Record<string, any>): boolean {
  if (!cond?.field) return true;
  const got = data[cond.field];
  const eq = cond.equals;
  if (eq === '__filled__') return !isEmptyDetailValue(got) && got !== false;
  if (eq === '__empty__')  return isEmptyDetailValue(got) || got === false;
  if (Array.isArray(eq))   return eq.map(String).includes(String(got));
  return String(got ?? '') === String(eq ?? '');
}

// General detail-page visibility rule:
//   hidden            → never
//   conditional unmet → hide
//   always            → show (— when empty)
//   auto (default)    → show only when non-empty
export function showOnDetail(f: any, data: Record<string, any>): boolean {
  if (f.hidden || f.detail_visibility === 'hidden') return false;
  if (f.conditional_on && !conditionMet(f.conditional_on, data)) return false;
  if (f.detail_visibility === 'always') return true;
  return !isEmptyDetailValue(data[f.name]);
}

// ── The grid ───────────────────────────────────────────────────────────────────
export default function DetailFieldGrid({
  schemaFields,
  data,
  settlement = false,
  dense = false,
}: {
  schemaFields: any[] | undefined | null;
  data: Record<string, any> | undefined | null;
  /** settlement view: highlight computed (auto-calculated) totals in teal */
  settlement?: boolean;
  /** dense = compact scan layout (approval modal): 2-col hairline rows, no boxes */
  dense?: boolean;
}) {
  const { lang } = useLang();
  const record = data ?? {};
  const fields = flattenFieldGroups(schemaFields ?? []).filter((f: any) => showOnDetail(f, record));

  if (fields.length === 0) {
    return <p className="text-xs text-warmgray-300">—</p>;
  }

  // ── Dense: compact 2-col rows with hairline dividers (no white boxes) ──────
  // Short fields → inline "LABEL … value" rows, 2 per line on wide screens.
  // Long fields (textarea / repeat_group / user lists) → full width, stacked.
  if (dense) {
    return (
      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-8">
        {fields.map((f: any) => {
          const val = record[f.name];
          const long = isLongField(f, val);
          if (long) {
            return (
              <div key={f.name} className="col-span-1 sm:col-span-2 py-2 border-b border-warmgray-100/70 last:border-0">
                <dt className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400 mb-1">{fieldLabel(f, lang)}</dt>
                <dd className="text-sm text-warmgray-800 break-words">
                  <FieldValueContent field={f} value={val} renderRepeat={(field, value) => <RepeatGroupDisplay field={field} value={value} />} />
                </dd>
              </div>
            );
          }
          return (
            <div key={f.name} className="flex items-baseline justify-between gap-3 py-2 border-b border-warmgray-100/70 min-w-0">
              <dt className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400 shrink-0">{fieldLabel(f, lang)}</dt>
              <dd className={`text-sm text-right break-words min-w-0 tabular-nums ${settlement && f.computed ? 'font-bold text-teal-700' : 'font-medium text-warmgray-800'}`}>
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
