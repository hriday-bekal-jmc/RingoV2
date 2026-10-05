/**
 * Duplicating a row in a repeat group.
 *
 * Pure, and separate from the component, because the rules are easy to get subtly
 * wrong and every way of getting them wrong is silent — see `repeatRows.test.ts`.
 */

export type RepeatRow = Record<string, unknown>;

/**
 * Insert a copy of `rows[index]` directly BELOW it.
 *
 * `clears` names fields the copy must not inherit (the repeat group's
 * `duplicate_clears`). 事務所閉鎖時の申請 uses it for 担当者: each row carries one
 * 代休 answer for one person, so the whole point of copying a row is to enter the
 * NEXT person — inheriting the name would silently produce two rows claiming the
 * same one, which is what 一行につき担当者一人まで exists to prevent.
 *
 * Returns the original array unchanged when the group is already at `maxRows`, or
 * when `index` is out of range, so the caller never has to guard.
 */
export function duplicateRowAt(
  rows: RepeatRow[],
  index: number,
  clears: string[] = [],
  maxRows = Infinity,
): RepeatRow[] {
  if (index < 0 || index >= rows.length) return rows;
  if (rows.length >= maxRows) return rows;

  /* structuredClone, not { ...row }: a shallow copy would share any nested array or
     object (a nested repeat_group's rows, a multi-file value) between the original
     and the copy, so editing one row would silently edit the other. */
  const copy: RepeatRow = structuredClone(rows[index]);
  for (const name of clears) copy[name] = '';

  return [...rows.slice(0, index + 1), copy, ...rows.slice(index + 1)];
}
