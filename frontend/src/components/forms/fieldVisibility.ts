/**
 * Which fields a READ view shows — the rule, with no rendering attached.
 *
 * Lived inside DetailFieldGrid, which is fine until something non-visual needs it: the 表形式
 * view model has to agree with the field view exactly, and importing it from the component
 * dragged React, i18n and apiClient into a pure function (and into its self-check, which then
 * could not run at all). Rules that decide what data is visible belong outside the renderer.
 *
 * DetailFieldGrid re-exports these, so every existing import still works.
 */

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
  // Layout-only types hold no value; a read view showing 「spacer —」 would be nonsense.
  if (f.type === 'spacer' || f.type === 'header') return false;
  if (f.hidden || f.detail_visibility === 'hidden') return false;
  if (f.conditional_on && !conditionMet(f.conditional_on, data)) return false;
  if (f.detail_visibility === 'always') return true;
  return !isEmptyDetailValue(data[f.name]);
}
