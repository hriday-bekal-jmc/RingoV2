/**
 * Custom-renderer forms (`form_templates.component_type`) — ONE registry.
 *
 * Most forms are pure data (schema JSON). A few have a shape the field schema cannot
 * express (交通費精算's entries[], 外出届's days → 外出 → legs). Each of those is a
 * module here, and every server path that touches form data asks the registry instead
 * of if/else-ing on a literal component_type:
 *   · applyComputedFormData → compute (server-authoritative data + totals)
 *   · validateFormData      → validate (field-path errors, JA + EN)
 *   · claimedIntervals      → claimLevels (duplicate check + KOT dates)
 * Adding a form = one module + one line in MODULES.
 */
import type { FormField, ValidationError } from '../formValidation';
import type { ClaimField } from '../claimDates';
import type { RateRow } from '../dailyRates';
import { transportation } from './transportation';
import { outingForm } from './outing';

export type CustomPhase = 'ringi' | 'settlement';

export interface CustomFormModule {
  /** The schema's fields are the form's HEADER (件名, 備考, anything an admin adds in
   *  the builder): stored, computed and validated by the normal field engine, and the
   *  module's own keys are laid over the top. 外出届: yes. 交通費精算: no — its schema
   *  fields are per-entry, and it keeps its pre-registry behaviour. */
  headerFields?: boolean;
  /** The data to store: the client's payload with every money value recomputed. Any
   *  number the client sent for a total is untrusted and must be overwritten. */
  compute(data: Record<string, unknown>, ctx: {
    fields: FormField[];                               // flattened schema fields
    dailyRates: { base: number; history: RateRow[] };
    /** schema.custom_settings — the builder's knobs for this form (untrusted shape). */
    settings: unknown;
    /** Phase being saved; undefined only from a legacy caller. */
    phase?: CustomPhase;
  }): Record<string, unknown>;
  /** Errors with paths the client highlights (`days[1].outings[2]…`, 1-based). Empty = valid. */
  validate(data: Record<string, unknown>, ctx: { phase: CustomPhase; fields: FormField[]; settings: unknown }): ValidationError[];
  /** Levels whose date fields pair start/end together (claimDates.levelIntervals). */
  claimLevels?(fields: ClaimField[], data: Record<string, unknown>): { fields: ClaimField[]; data: Record<string, unknown> }[];
}

const MODULES: Record<string, CustomFormModule> = {
  transportation,
  outing: outingForm,
};

export function customFormFor(componentType: string | null | undefined): CustomFormModule | undefined {
  return componentType ? MODULES[componentType] : undefined;
}
