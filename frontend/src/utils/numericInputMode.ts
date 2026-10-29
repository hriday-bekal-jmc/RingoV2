/**
 * `inputMode="numeric"` where it helps, nowhere it hurts.
 *
 * ── THE BUG THIS FIXES ───────────────────────────────────────────────────────
 * 「日本語入力→日付選択→英語に戻ってしまう」
 *
 * Chrome on Windows does not treat `inputmode` as a virtual-keyboard hint only — it
 * maps it to the Text Services Framework input scope, and the IME obeys by switching
 * to 半角英数. Windows keeps IME conversion mode PER WINDOW, not per field, so the
 * switch outlives the field that caused it:
 *
 *   text field (ひらがな) → date field (inputMode=numeric → IME forced to 英数)
 *                         → pick a date
 *                         → next text field → still 英数
 *
 * Nothing restores it, because nothing can: there is no web API for IME state.
 * `ime-mode` was removed from the spec and only ever worked in IE and old Firefox.
 * So the fix is not to restore the IME — it is to stop knocking it over.
 *
 * `numeric` earns its keep on a touch device, where it swaps a full keyboard for a
 * number pad. On a desktop there is no virtual keyboard to improve, so the hint buys
 * nothing and costs the user their input mode. Hence: touch only.
 *
 * Typing is unaffected either way — MoneyInput, CalendarPicker.parseTyped and
 * TimePicker.parseTypedTime all normalise with NFKC, so 全角 digits parse correctly
 * whatever mode the IME is in (see utils/halfWidth.test.ts).
 *
 * NOTE: this PREVENTS the IME being flipped; it cannot RESTORE it. A user who
 * switches to English themselves stays in English — that is the OS's business.
 */

/**
 * `'numeric'` on touch devices, `undefined` on desktop.
 *
 * Evaluated per call rather than cached at module load: a convertible laptop can
 * change pointer type at runtime, and this is one cheap matchMedia read on render.
 */
export const numericInputMode = (): 'numeric' | undefined =>
  typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches
    ? 'numeric'
    : undefined;

/** Same rule for fields that accept a decimal point. */
export const decimalInputMode = (): 'decimal' | undefined =>
  numericInputMode() ? 'decimal' : undefined;

/**
 * What a plain number field keeps of what was typed: 全角 → 半角 (NFKC), then digits,
 * one '.' when `decimal`, and a leading '-' when `negative`. Commas and spaces dropped.
 * Partial input ('12.', '-') is kept so typing can continue; toNumberValue decides
 * what it is worth.
 */
export function toNumberText(raw: string, decimal = false, negative = false): string {
  const s = raw.normalize('NFKC').replace(/[,\s]/g, '');
  const neg = negative && s.startsWith('-');
  let body = s.replace(decimal ? /[^0-9.]/g : /[^0-9]/g, '');
  const dot = body.indexOf('.');
  if (dot >= 0) body = body.slice(0, dot + 1) + body.slice(dot + 1).replace(/\./g, '');
  return (neg ? '-' : '') + body;
}

/** '' for nothing-yet ('', '-', '.'), the number otherwise. */
export function toNumberValue(text: string): number | '' {
  if (text === '' || text === '-' || text === '.' || text === '-.') return '';
  const n = Number(text);
  return Number.isFinite(n) ? n : '';
}
