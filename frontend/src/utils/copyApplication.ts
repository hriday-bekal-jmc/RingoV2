// "Copy as new application" — builds the initialValues/defaultValues payload
// for a fresh form, carrying over reusable data while stripping anything that
// must be re-entered per submission (computed values are always recalculated
// live once the new form mounts). What else gets cleared is admin-configurable
// per field in the form builder (FormField.copy_keep) — see `defaultKeepOnCopy`
// for the type-based default when a field hasn't been overridden.

import { flattenFieldGroups } from '../components/forms/fieldLayout';
import { defaultKeepOnCopy } from '../components/admin/formbuilder/types';
import type { TransportFormData } from '../components/forms/TransportationForm';

interface CopyField {
  name: string;
  type: string;
  fields?: CopyField[];   // repeat_group row schema
  formula?: string;
  sum_target?: string;
  date_diff_from?: string;
  computed?: boolean;
  copy_keep?: boolean;
}

function isComputed(f: CopyField): boolean {
  return !!(f.computed || f.formula || f.sum_target || f.date_diff_from);
}

function keepOnCopy(f: CopyField): boolean {
  return f.copy_keep ?? defaultKeepOnCopy(f.type);
}

function sanitizeRepeatRow(childFields: CopyField[], row: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const f of childFields) {
    if (f.type === 'header' || isComputed(f) || !keepOnCopy(f)) continue;
    if (f.name in row) clean[f.name] = row[f.name];
  }
  return clean;
}

// route_entry rows aren't schema-defined per-cell — fixed shape with an
// optional per-row travel_date. Drop the date, keep stations/fare/mode.
function sanitizeRouteEntries(rows: unknown): unknown[] | undefined {
  if (!Array.isArray(rows)) return undefined;
  return rows.map((r) => {
    const { travel_date: _travel_date, id: _id, ...rest } = r as Record<string, unknown>;
    return { ...rest, id: crypto.randomUUID() };
  });
}

/** Schema-driven forms (DynamicForm) — pass the result as `initialValues`. */
export function sanitizeCopiedFormData(
  fields: CopyField[],
  sourceData: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const f of flattenFieldGroups(fields)) {
    if (f.type === 'header') continue;
    if (!(f.name in sourceData)) continue;
    if (isComputed(f)) continue;

    if (f.type === 'repeat_group' && Array.isArray(f.fields)) {
      const rows = sourceData[f.name];
      if (Array.isArray(rows)) {
        result[f.name] = rows.map((row) => sanitizeRepeatRow(f.fields!, row as Record<string, unknown>));
      }
      continue;
    }

    if (!keepOnCopy(f)) continue;

    if (f.type === 'route_entry') {
      const cleaned = sanitizeRouteEntries(sourceData[f.name]);
      if (cleaned) result[f.name] = cleaned;
      continue;
    }

    result[f.name] = sourceData[f.name];
  }

  return result;
}

/** Transportation's custom component — pass the result as `defaultValues`.
 *  Per-entry field respects the same builder copy_keep override as other
 *  forms; aggregate totals always omitted (recomputed live from entries). */
export function sanitizeCopiedTransportData(
  source: TransportFormData,
  entryFields: CopyField[] = [],
): Partial<TransportFormData> {
  const keepMap = new Map(entryFields.map((f) => [f.name, keepOnCopy(f)]));
  return {
    title: source.title,
    entries: (source.entries ?? []).map((e) => {
      const { id: _id, ...rest } = e;
      const clean: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rest)) {
        if (keepMap.get(k) ?? (k !== 'date')) clean[k] = v;
      }
      return { ...clean, id: crypto.randomUUID() };
    }),
  };
}
