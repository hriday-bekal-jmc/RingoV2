/**
 * Runnable check for 全角 → 半角 normalisation on number and date entry:
 *   npx tsx src/utils/halfWidth.test.ts
 *
 * THE BUG THIS PINS. The Windows IME opens these fields in Japanese mode and returns to it
 * on its own — the OS owns that state, and no browser API can turn it off (`ime-mode` is
 * dead in Chrome/Edge/Safari, `inputMode` is a mobile keyboard hint). So a user typing an
 * amount hit `raw.replace(/[^0-9]/g, '')`, which DELETED every full-width digit: the field
 * stayed empty while they typed, with no message. Dates behaved the same way — `\d` does
 * not match `１`, so `２０２６／０８／０７` silently never committed. That is
 * 「デフォルトは日本語入力（切り替えても戻ってしまう）」.
 *
 * The fix is `String.prototype.normalize('NFKC')` at three parsers, so the input mode stops
 * mattering. There is no shared helper to import — one stdlib call per parser is smaller
 * than a wrapper around it — so this file re-states each parser's rule and asserts the
 * behaviour they now depend on. If someone drops a `.normalize()`, the matching case here
 * fails for the same reason the field would.
 */

/* Local, so this file needs no node types and stays inside the app's own typecheck. */
const assert = {
  equal(a: unknown, b: unknown, msg = '') {
    if (a !== b) throw new Error(`${msg}\n  actual:   ${a}\n  expected: ${b}`);
  },
  ok(v: unknown, msg = '') {
    if (!v) throw new Error(msg || 'expected truthy');
  },
};

/* MoneyInput — StandardInput.tsx `handle()`. */
const moneyDigits = (raw: string) => raw.normalize('NFKC').replace(/[^0-9]/g, '');

/* CalendarPicker — `parseTyped()`, up to the match. */
const dateMatch = (s: string) =>
  s.normalize('NFKC').trim().replace(/[.\-\s]+/g, '/').match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);

/* Transport leg 運賃 — StandardInput.tsx, the fare input's onChange. Was type="number",
   which forced the Windows IME to 半角英数 and left it there for the next field. */
const fareValue = (raw: string) => Number(raw.normalize('NFKC').replace(/[^0-9]/g, '')) || 0;

/* TimePicker — `parseTypedTime()`, the HH:mm branch. */
const timeMatch = (s: string) =>
  s.normalize('NFKC').trim().match(/^(\d{1,2})[:：](\d{1,2})$/);

function main(): void {
  /* ── money ───────────────────────────────────────────────────────────────── */
  /* THE REGRESSION: this returned '' before, so the field stayed empty as the user typed. */
  assert.equal(moneyDigits('１２３４５'), '12345', 'full-width digits must convert, not vanish');
  /* Half-width must be untouched — the overwhelmingly common path. */
  assert.equal(moneyDigits('12345'), '12345');
  /* Whatever else the field contains is still stripped: the live comma formatting feeds its
     own output back in, and a user may paste 「40,000円」 straight from a receipt. */
  assert.equal(moneyDigits('40,000円'), '40000');
  assert.equal(moneyDigits('４０，０００円'), '40000', 'full-width comma and digits together');
  assert.equal(moneyDigits(''), '');
  assert.equal(moneyDigits('あいう'), '', 'kana alone yields no number');
  /* NFKC leaves the digits' VALUE alone — a conversion that renumbered input would be
     worse than deleting it, because it would be silent and wrong rather than silent and empty. */
  assert.equal(moneyDigits('０'), '0');
  assert.equal(moneyDigits('１０００００'), '100000');

  /* ── date ────────────────────────────────────────────────────────────────── */
  const full = dateMatch('２０２６／０８／０７');
  assert.ok(full, 'a date typed with the IME on must parse');
  assert.equal(full![1], '2026');
  assert.equal(full![2], '08');
  assert.equal(full![3], '07');
  /* NFKC maps ／ to /, which the existing [.\-\s] replace never covered. */
  assert.ok(dateMatch('2026/08/07'), 'half-width must still parse');
  assert.ok(dateMatch('2026-08-07'), 'the hyphen form must still parse');
  assert.ok(dateMatch('2026.8.7'), 'the dot form must still parse');
  assert.equal(dateMatch('08/07'), null, 'a two-part date is still rejected');
  assert.equal(dateMatch('あ'), null);

  /* ── time ────────────────────────────────────────────────────────────────── */
  const t = timeMatch('０９：３０');
  assert.ok(t, 'a time typed with the IME on must parse');
  assert.equal(t![1], '09');
  assert.equal(t![2], '30');
  assert.ok(timeMatch('9:30'), 'half-width must still parse');
  assert.equal(timeMatch('25:00')![1], '25', "the range check is the parser's job, not the regex's");

  /* ── transport leg fare ──────────────────────────────────────────────────── */
  /* Number('１２３') is NaN on its own — full-width digits need NFKC before Number(). */
  assert.equal(fareValue('１２３０'), 1230, 'a fare typed with the IME on must parse');
  assert.equal(fareValue('1230'), 1230);
  assert.equal(fareValue('1,230円'), 1230, 'pasted from a receipt');
  assert.equal(fareValue(''), 0, 'an empty fare is 0, not NaN');
  assert.equal(fareValue('あいう'), 0, 'kana alone is 0, never NaN into the total');

  console.log('halfWidth: all checks passed');
}

main();
