/**
 * 初期値を他の項目から (`default_from`) — the one rule, shared by top-level fields
 * (DynamicForm) and 明細 rows (RepeatGroupInput).
 *
 * The source changed from `prev` to `next`. Write `next` into the target when the target
 * is still untouched — empty, or still holding what the source said before (so it was
 * our copy, not the user's). Anything else is the user's own value: left alone.
 *
 * Dates keep the original 終了日 ← 開始日 rule too: also written when the target is now
 * EARLIER than the source, so moving 開始日 past 終了日 never leaves a backwards range.
 *
 * Returns the value to write, or undefined for "leave it".
 */
export function seedFrom(prev: unknown, next: unknown, current: unknown, type?: string): unknown {
  const s = (v: unknown) => (v == null ? '' : String(v));
  if (s(next) === '') return undefined;
  const cur = s(current);
  /* A blank 明細 row stores 0 for numbers — that is "empty", not a typed zero. */
  const empty = cur === '' || (type === 'number' && cur === '0');
  if (empty || cur === s(prev)) return cur === s(next) ? undefined : next;
  if (type === 'date' && cur < s(next)) return next;
  return undefined;
}
