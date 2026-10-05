/**
 * Which 交通費精算 entry fields fall through to the generic renderer.
 *
 * `TransportationDetail` positions a handful of fields itself — the date and
 * destination in the card header, 用務, the route table, 日当, the subtotal — and
 * everything else is rendered in one loop underneath.
 *
 * Extracted so that loop's membership can be checked without rendering, because
 * getting it wrong is SILENT. 領収書 (`type: "file"`) belongs in this bucket and
 * was in it all along; what was broken was the loop printing values as strings,
 * so an uploaded receipt showed as 「領収書等（任意）：/api/files/af11d8…」 with no
 * way to open it. If someone later "tidies" the exclusion list and adds `file`,
 * receipts would vanish from the page entirely — equally silent, and worse.
 */

export interface ExtraField {
  name: string;
  type: string;
}

/** Field types this component lays out itself, so they must not be repeated. */
const POSITIONED_TYPES = ['date', 'route_entry', 'allowance_days', 'number'];

export function extraEntryFields<T extends ExtraField>(
  entryFields: T[],
  positionedNames: Set<string>,
): T[] {
  return entryFields.filter(
    (f) => !POSITIONED_TYPES.includes(f.type) && !positionedNames.has(f.name),
  );
}
