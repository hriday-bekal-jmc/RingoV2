// "Copy as new application" — builds the initialValues/defaultValues payload
// for a fresh form, carrying over reusable data while stripping anything that
// must be re-entered per submission: dates, uploaded files, and computed
// values (recalculated live once the new form mounts). Fields no longer
// present in the current schema are silently dropped (old template version).

import { flattenFieldGroups } from '../components/forms/fieldLayout';
import type { TransportFormData } from '../components/forms/TransportationForm';

interface CopyField {
  name: string;
  type: string;
  fields?: CopyField[];   // repeat_group row schema
  formula?: string;
  sum_target?: string;
  date_diff_from?: string;
  computed?: boolean;
}

// Instance-specific — never copied.
const DROP_TYPES = new Set(['date', 'time', 'file', 'ai_file_reader']);

function isComputed(f: CopyField): boolean {
  return !!(f.computed || f.formula || f.sum_target || f.date_diff_from);
}

function sanitizeRepeatRow(childFields: CopyField[], row: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const f of childFields) {
    if (f.type === 'header' || DROP_TYPES.has(f.type) || isComputed(f)) continue;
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

    if (f.type === 'route_entry') {
      const cleaned = sanitizeRouteEntries(sourceData[f.name]);
      if (cleaned) result[f.name] = cleaned;
      continue;
    }

    if (DROP_TYPES.has(f.type)) continue;

    result[f.name] = sourceData[f.name];
  }

  return result;
}

/** Transportation's custom component — pass the result as `defaultValues`.
 *  Per-entry date cleared; aggregate totals omitted (recomputed from entries). */
export function sanitizeCopiedTransportData(source: TransportFormData): Partial<TransportFormData> {
  return {
    title: source.title,
    entries: (source.entries ?? []).map((e) => {
      const { date: _date, id: _id, ...rest } = e;
      return { ...rest, id: crypto.randomUUID() };
    }),
  };
}
