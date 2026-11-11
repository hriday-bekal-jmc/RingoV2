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

// Is a field's conditional_on satisfied by the record's data? THE one rule — the input
// form (DynamicForm), the 明細 rows and every read view use it, and it matches the
// server's conditionMatches (backend services/formValidation.ts): value / __filled__ /
// __empty__ / list of allowed values, and a MULTI-SELECT answer (checkbox → array)
// matches when ANY chosen value is allowed.
//
// The multi-select half was missing here while the form and the server had it, so
// 出張精算's 実費交通費明細 (shown when 実際の交通手段 is any of 新幹線/電車/…) appeared
// while typing but vanished from detail / approval / preview / PDF as soon as two
// modes were ticked (["car","bus"] never equals one allowed value) — only the 合計 was
// left to approve.
export function conditionMet(cond: any, data: Record<string, any>): boolean {
  if (!cond?.field) return true;
  const got = data[cond.field];
  const eq = cond.equals;
  if (eq === '__filled__') return !isEmptyDetailValue(got) && got !== false;
  if (eq === '__empty__')  return isEmptyDetailValue(got) || got === false;
  if (got == null) return String(eq ?? '') === '';
  const allowed = (Array.isArray(eq) ? eq : [eq]).map(String);
  const chosen  = (Array.isArray(got) ? got : [got]).map(String);
  return chosen.some((v) => allowed.includes(v));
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
