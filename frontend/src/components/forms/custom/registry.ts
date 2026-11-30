/**
 * Custom-renderer forms (`form_templates.component_type`) — ONE registry, the client
 * twin of backend `services/customForms`.
 *
 * Most forms are pure data rendered by DynamicForm / DetailFieldGrid. A few have a
 * shape the field schema cannot express; each is registered here, and every page asks
 * `customFormFor(component_type)` instead of comparing to a literal.
 *
 * Two kinds:
 *   · Body  — HOSTED inside DynamicForm, below the builder's header fields (外出届).
 *             DynamicForm keeps submit / draft / preview / server errors / the route
 *             amount, so every page that renders DynamicForm supports it for free.
 *   · Form  — REPLACES DynamicForm entirely (交通費精算, which predates this).
 */
import type { ComponentType } from 'react';
import TransportationForm from '../TransportationForm';
import TransportationDetail from '../TransportationDetail';
import { sanitizeCopiedTransportData } from '../../../utils/copyApplication';
import type { TransportFormData } from '../TransportationForm';
import {
  OutingBody, OutingView, OUTING_KEYS, emptyOuting, outingAmount, outingProblems, seedOutingSettlement, copyOuting, diffOuting,
  type OutingBodyProps,
} from '../outing/outingAdapters';

type Data = Record<string, unknown>;
type SubmitFn = (data: { template_id: string; stage: string; form_data: any }) => Promise<void>;
export type CustomPhase = 'ringi' | 'settlement';

export interface CustomFormProps {
  template: { id: string; title_ja: string; code?: string; schema_definition?: { fields: any[] } | null; [k: string]: unknown };
  onSubmit: SubmitFn;
  onDraft?: SubmitFn;
  /** Label of the onDraft button (「一時保存」 on a returned application). */
  draftLabel?: string;
  disabled?: boolean;
  defaultValues?: Data;
}

export interface CustomDetailProps {
  formData: Data;
  schema?: { fields: any[] };
  /** The applicant's 日当 (pricing shown to the approver). */
  dailyAllowanceRate?: number | null;
  /** Dense rendering (submit preview). */
  compact?: boolean;
  phase?: CustomPhase;
  /** Saved application (detail page) — lets the read view join shared caches (KOT). */
  applicationId?: string;
  /** The entry's own `diff(...).data` — 申請／精算の差分 marks on the 精算 view. */
  diff?: unknown;
  /** 差分のみ表示 */
  diffOnly?: boolean;
}

export type CustomBodyProps = OutingBodyProps;

export interface CustomFormEntry {
  /** Replaces DynamicForm (交通費精算). */
  Form?: ComponentType<CustomFormProps>;
  /** Hosted inside DynamicForm (外出届) — see the header comment. */
  Body?: ComponentType<CustomBodyProps>;
  /** form_data keys the Body owns (everything else is a builder header field). */
  ownKeys?: readonly string[];
  /** Initial value of the own keys for a new application. */
  empty?(): Data;
  /** Live headline amount (the schema's amount_field) — display / route preview only. */
  amount?(value: Data, phase: CustomPhase, settings: any, rate: number | null): number;
  /** Client-side problems (same rules as the server) — block submit, mark fields. */
  problems?(value: Data, phase: CustomPhase, settings: any): { path: string; ja: string; en: string }[];
  /** 稟議 → 精算 copy of the own keys. */
  seedSettlement?(ringi: Data): Data;
  /** 申請／精算の差分 of the own keys: counts join the page's 変更 / 新規 chip, `data` goes
   *  back to Detail as its `diff` prop (opaque to the page). */
  diff?(ringi: Data, settlement: Data): { changed: number; added: number; data: unknown };
  /** Read view. With Body, it is shown BELOW the header fields' normal view. */
  Detail: ComponentType<CustomDetailProps>;
  /** 「コピーして新規申請」: what carries over from the source application. */
  copyDefaults(source: Data, schemaFields: any[]): Data;
}

const REGISTRY: Record<string, CustomFormEntry> = {
  transportation: {
    Form: TransportationForm as unknown as ComponentType<CustomFormProps>,
    Detail: TransportationDetail as ComponentType<CustomDetailProps>,
    copyDefaults: (source, fields) =>
      sanitizeCopiedTransportData(source as unknown as TransportFormData, fields.filter((f: { entry_field?: boolean }) => f.entry_field)) as Data,
  },
  outing: {
    Body: OutingBody,
    ownKeys: OUTING_KEYS,
    empty: emptyOuting,
    amount: outingAmount,
    problems: outingProblems,
    seedSettlement: seedOutingSettlement,
    diff: diffOuting,
    Detail: OutingView as ComponentType<CustomDetailProps>,
    copyDefaults: (source) => copyOuting(source),
  },
};

export function customFormFor(componentType: string | null | undefined): CustomFormEntry | undefined {
  return componentType ? REGISTRY[componentType] : undefined;
}
