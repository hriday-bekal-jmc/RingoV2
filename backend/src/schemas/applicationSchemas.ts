import { z } from 'zod';

const formDataSchema = z.record(z.string(), z.unknown());

export const createApplicationSchema = z.object({
  template_id: z.string().uuid(),
  form_data:   formDataSchema,
});
export type CreateApplicationBody = z.infer<typeof createApplicationSchema>;

export const saveApplicationSchema = z.object({
  form_data: formDataSchema,
});
export type SaveApplicationBody = z.infer<typeof saveApplicationSchema>;

export const submitApplicationSchema = z.object({
  form_data:  formDataSchema.optional(),
  pattern_id: z.string().uuid().optional().nullable(),
  /** 重複チェック reason from the preview (resubmit after 差し戻し). */
  duplicate_note: z.string().max(500).optional(),
});
export type SubmitApplicationBody = z.infer<typeof submitApplicationSchema>;

export const startSettlementSchema = z.object({
  settlement_data: formDataSchema,
  pattern_id:      z.string().uuid().optional().nullable(),
});
export type StartSettlementBody = z.infer<typeof startSettlementSchema>;

export const submitSettlementSchema = z.object({
  settlement_data: formDataSchema,
  pattern_id:      z.string().uuid().optional().nullable(),
});
export type SubmitSettlementBody = z.infer<typeof submitSettlementSchema>;

export const adminSubmitSchema = z.object({
  template_id: z.string().uuid(),
  stage:       z.enum(['RINGI', 'SETTLEMENT']),
  form_data:   formDataSchema,
  pattern_id:  z.string().uuid().optional().nullable(),
  /** 重複チェックの警告を承知で提出した理由（任意）。承認者に表示される。 */
  duplicate_note: z.string().max(500).optional().nullable(),
});
export type AdminSubmitBody = z.infer<typeof adminSubmitSchema>;
