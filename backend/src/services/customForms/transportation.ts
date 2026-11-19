/**
 * 交通費精算 (component_type 'transportation') — the existing behaviour, moved behind
 * the registry unchanged: per-entry totals priced server-side (dailyRates.transportTotals),
 * no schema validation (its data is entries[], not the flat fields), and entry_field
 * dates read per entry for the duplicate check / KOT.
 */
import { transportTotals } from '../dailyRates';
import type { CustomFormModule } from './index';

export const transportation: CustomFormModule = {
  compute(data, { fields, dailyRates }) {
    return { ...data, ...(transportTotals(fields, data, dailyRates.base, dailyRates.history) ?? {}) };
  },

  /* ponytail: never validated server-side (TransportationForm checks in the browser);
     kept as-is so Phase 1 changes no behaviour. Add rules here when they're wanted. */
  validate: () => [],

  claimLevels(fields, data) {
    if (!Array.isArray(data.entries)) return [{ fields, data }];
    const entryFields = fields.filter((f) => f.entry_field);
    return [
      ...(data.entries as unknown[])
        .filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
        .map((row) => ({ fields: entryFields, data: row })),
      /* Non-entry fields still read from the top level. */
      { fields: fields.filter((f) => !f.entry_field), data },
    ];
  },
};
