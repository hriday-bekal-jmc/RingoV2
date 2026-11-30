/**
 * 件名の自動作成 — display side. When the applicant leaves a templated 件名 empty, the
 * server stores a generated one under `_subject_auto` (backend services/subjectTemplate.ts)
 * and never writes the field itself, so the input form keeps showing what was typed.
 * Read views call this to show the generated text in place of the empty field.
 * Display only — never send the result back as form data.
 */
export const SUBJECT_AUTO_KEY = '_subject_auto';

export function withAutoSubject<T extends Record<string, any> | null | undefined>(data: T): T {
  const auto = data?.[SUBJECT_AUTO_KEY];
  if (!data || !auto || typeof auto !== 'object') return data;
  const out: Record<string, any> = { ...data };
  for (const [k, v] of Object.entries(auto)) {
    const cur = out[k];
    if (typeof v === 'string' && !(typeof cur === 'string' && cur.trim())) out[k] = v;
  }
  return out as T;
}
