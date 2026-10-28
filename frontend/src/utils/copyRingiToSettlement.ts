import { copyableEvidence } from './evidenceValue';

/* SKIP_TYPES, typesCompatible, flattenForLookup and MinField are exported for
   settlementDiff.ts, which has to decide whether a settlement field COULD have been
   copied. Re-stating those rules there would make the diff and the copy two sources of
   truth for one rule — they would drift the first time a type pair is added to COMPAT. */
export interface MinField {
  name:      string;
  type:      string;
  computed?: boolean;
  fields?:   MinField[];
  copy_from?: string;
  row_compare_with?: string; // settlement field's ringi counterpart for list rows / diff
  count_field?: string; // user_picker: sibling field that holds the selected count
}

// Types that can never be copied
export const SKIP_TYPES = new Set(['header', 'field_group', 'ai_file_reader', 'file']);

// Type groups that are mutually compatible
const COMPAT: string[][] = [
  ['text', 'textarea'],
  ['number', 'allowance_days'],
];

export function typesCompatible(a: string, b: string): boolean {
  if (a === b) return true;
  return COMPAT.some((g) => g.includes(a) && g.includes(b));
}

export function flattenForLookup(fields: MinField[]): Map<string, MinField> {
  const map = new Map<string, MinField>();
  for (const f of fields) {
    map.set(f.name, f);
    if (f.type === 'field_group' && f.fields) {
      flattenForLookup(f.fields).forEach((v, k) => map.set(k, v));
    }
  }
  return map;
}

export interface CopyResult {
  values:      Record<string, unknown>;
  copiedCount: number;
}

/**
 * Copy ringi form_data values into settlement form fields.
 *
 * Matching priority per settlement field:
 *   1. field.copy_from  → use that ringi field name as the source
 *   2. field.name       → same-name auto-match fallback
 *
 * Handles: text, textarea, number, date, time, select, checkbox,
 *          user_picker, route_entry, repeat_group (row-by-row child matching).
 * Skips:   computed fields, file, ai_file_reader, header, field_group, null/empty values.
 *
 * For repeat_group children the same copy_from / same-name logic applies per child.
 */
export function copyRingiToSettlement(
  ringiData:        Record<string, unknown>,
  ringiFields:      MinField[],
  settlementFields: MinField[],
): CopyResult {
  const ringiMap = flattenForLookup(ringiFields); // used for regular field type-compat check
  const result: Record<string, unknown> = {};
  let copiedCount = 0;

  const processFields = (sFields: MinField[]) => {
    for (const sf of sFields) {

      // ── structural passthrough ──
      if (sf.type === 'field_group') {
        if (sf.fields) processFields(sf.fields);
        continue;
      }

      // ── always skip ──
      if (SKIP_TYPES.has(sf.type) || sf.computed) continue;
      if (sf.copy_from === '__none__') continue;

      const srcName = sf.copy_from ?? sf.name;

      // ── repeat_group ──
      if (sf.type === 'repeat_group') {
        const rows = ringiData[srcName];
        if (!Array.isArray(rows) || rows.length === 0) continue;

        // Remap each row's children by the settlement child's copy_from / same-name,
        // so a renamed column (e.g. ringi fee_estimate → settlement amount) still
        // copies. Verbatim copy would leave renamed fields (like 金額) blank.
        const childFields = sf.fields ?? [];
        result[sf.name] = (rows as Record<string, unknown>[]).map((row) => {
          const out: Record<string, unknown> = {};
          if (row && typeof row === 'object' && 'id' in row) out.id = (row as { id: unknown }).id;
          for (const cf of childFields) {
            if (SKIP_TYPES.has(cf.type) || cf.computed) continue;
            if (cf.copy_from === '__none__') continue;
            let v = row?.[cf.copy_from ?? cf.name];
            if (cf.type === 'evidence') v = copyableEvidence(v);
            if (v !== null && v !== undefined && v !== '') out[cf.name] = v;
          }
          return out;
        });
        copiedCount++;
        continue;
      }

      // ── regular field ──
      const rf = ringiMap.get(srcName);
      if (!rf) continue;
      if (!typesCompatible(rf.type, sf.type)) continue;

      let val = ringiData[srcName];
      /* 証拠添付 is filtered, not skipped: a field holding one link and one screenshot
         copies the link alone. Why files cannot travel is in copyableEvidence's own
         docblock. A value that was entirely attachments becomes '' here and is dropped
         by the emptiness check below, exactly as if it had never been filled — the
         honest outcome, since nothing could be carried. */
      if (sf.type === 'evidence') val = copyableEvidence(val);
      if (val === null || val === undefined || val === '') continue;

      result[sf.name] = val;
      copiedCount++;

      // user_picker: also seed the count sibling (it's normally set by the
      // picker's onChange, which doesn't fire when the value is copied in).
      if (sf.type === 'user_picker' && sf.count_field) {
        let arr: unknown[] = [];
        try { arr = Array.isArray(val) ? val : (typeof val === 'string' ? JSON.parse(val) : []); } catch { /* ignore */ }
        if (Array.isArray(arr)) result[sf.count_field] = arr.length;
      }
    }
  };

  processFields(settlementFields);
  return { values: result, copiedCount };
}
