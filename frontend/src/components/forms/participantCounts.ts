/**
 * Splitting a user_picker's people into 社内 / 社外 / 合計.
 *
 * The distinction is an implicit property of how UserPickerInput stores them and is
 * written down nowhere else: someone chosen from the employee directory is saved as
 * `{ id, name, … }`, while a name typed into 「+ 外部追加」 is saved as `{ name }`
 * with no id. So 社内 = has an id, 社外 = does not. No extra input is needed.
 *
 * Pure and shared so the rule has one definition and one test — レクリエーション's
 * 補助申請額 is 人数 × 2000, which makes a miscount a money error.
 */

export interface PickedLike {
  id?: string | null;
  name?: string;
}

export interface ParticipantCounts {
  total:    number;
  internal: number;
  external: number;
}

const ZERO: ParticipantCounts = { total: 0, internal: 0, external: 0 };

/** True only for a real directory id — `''` and `null` are 外部追加 entries. */
const isInternal = (u: PickedLike): boolean =>
  typeof u?.id === 'string' && u.id.trim() !== '';

/**
 * Accepts what the field actually holds: the JSON string react-hook-form stores, an
 * already-parsed array, or nothing at all. Anything unrecognisable yields three
 * zeros rather than NaN — a NaN would propagate into 補助申請額 and render blank,
 * which reads as "no subsidy" instead of as a fault.
 */
export function participantCounts(raw: unknown): ParticipantCounts {
  let list: unknown = raw;

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { ...ZERO };
    try { list = JSON.parse(trimmed); } catch { return { ...ZERO }; }
  }

  if (!Array.isArray(list)) return { ...ZERO };

  const people = list.filter((u): u is PickedLike => typeof u === 'object' && u !== null);
  const internal = people.filter(isInternal).length;

  /* external is the remainder, never counted independently — that keeps
     internal + external === total true by construction. */
  return { total: people.length, internal, external: people.length - internal };
}
