/**
 * Server-side field validation errors (backend formValidation.validationFailure).
 *
 * Flow: a 400 carrying `errors` → apiClient rewrites `data.error` into the user's
 * language (so EVERY toast is right without touching call sites) and broadcasts the
 * list as FIELD_ERRORS_EVENT → the mounted DynamicForm marks each field red, 明細
 * cells included (CellErrorContext). One form is on screen at a time, so a window
 * event is enough; DynamicForm ignores lists that name none of its fields.
 */
import { createContext } from 'react';

export interface ServerFieldError {
  field: string;        // `name` or `group[2].child` (1-based row)
  message: string;      // Japanese
  message_en?: string;
}

export const FIELD_ERRORS_EVENT = 'ringo:field-errors';

export const errorText = (e: ServerFieldError, lang: string) =>
  (lang === 'en' ? e.message_en : undefined) || e.message;

/** `transport[2].travel_date` → `transport` (the react-hook-form field). */
export const topField = (path: string) => path.split(/[.[]/)[0];

/** Path of a 明細 cell, matching the server's numbering. */
export const cellPath = (group: string, rowIndex: number, child: string) => `${group}[${rowIndex + 1}].${child}`;

export const CellErrorContext = createContext<{ get: (path: string) => string | undefined; clear: (path: string) => void } | null>(null);
