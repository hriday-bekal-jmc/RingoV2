/**
 * 表形式表示 — the view model behind the detail page's 通常表示 / 表形式 switch.
 *
 * WHY A MODEL AND NOT A TABLE COMPONENT
 * The hard part of this feature is not drawing a table, it is deciding WHAT the table is: which
 * fields become rows, which stay as blocks, and which can never be a cell. Kept as a pure
 * function, that decision is testable without a DOM, and the same output can later feed CSV,
 * print, or a PDF without touching the renderer.
 *
 * WHAT A TABLE VIEW IS HERE
 * Not "one big grid". A record is a sequence of blocks:
 *   - a repeat_group renders as its own table (rows = entries) — 作業予定 is exactly this
 *   - every run of ordinary fields collapses into one 項目 / 内容 table
 * so a form with a group plus a few plain fields reads as "summary table, then detail table",
 * which is how the paper form it replaces is laid out.
 *
 * THE RULE THAT MATTERS
 * Both views must show the SAME fields. Table mode reuses showOnDetail, so a field can never be
 * visible in one view and missing from the other — a view that quietly drops data is a
 * correctness bug, not a style preference. detailView.test.ts asserts that parity.
 */
import { showOnDetail } from './fieldVisibility';

/** How a form offers the table view. Stored in schema_definition.view.table. */
export type TableViewMode = 'off' | 'optional' | 'default';

/** The user-facing modes. */
export type DetailViewMode = 'fields' | 'table';

export interface DetailBlock {
  kind: 'table' | 'repeat' | 'fields';
  /** Heading above the block; null for the leading block, which needs no title. */
  title: string | null;
  fields: any[];
}

/** Read the admin's setting off a schema, tolerating every shape an old row can have. */
export function tableViewMode(schema: any): TableViewMode {
  const v = schema?.view?.table;
  return v === 'default' || v === 'optional' ? v : 'off';
}

/** Does this form offer the switch at all? */
export const offersTableView = (schema: any): boolean => tableViewMode(schema) !== 'off';

/** What the page opens in before the reader has expressed a preference. */
export const defaultViewMode = (schema: any): DetailViewMode =>
  tableViewMode(schema) === 'default' ? 'table' : 'fields';

/**
 * Split the visible fields into blocks for table mode.
 *
 * A repeat_group is its own block because it is already a table of rows; everything else is
 * accumulated into 項目 / 内容 blocks. Order is preserved — the schema's order is the order the
 * form was designed in, and reshuffling it to group all the tables together would break the
 * reading flow the admin built.
 *
 * NOTE this walks the TOP level only. field_group children are flattened by the caller today;
 * pivoting a group (経路①②③ into rows) is a separate adapter and deliberately not guessed at
 * here — inferring it from field-name prefixes breaks the first time someone adds `route_note`.
 */
export function buildDetailView(schemaFields: any[] | null | undefined, data: Record<string, any> | null | undefined): DetailBlock[] {
  const record = data ?? {};
  const blocks: DetailBlock[] = [];
  let run: any[] = [];

  const flushRun = () => {
    if (run.length === 0) return;
    blocks.push({ kind: 'fields', title: null, fields: run });
    run = [];
  };

  for (const f of schemaFields ?? []) {
    // A field_group is a visual wrapper: its children are the real fields, and they belong in
    // the surrounding run so the table does not fragment into one block per group.
    const items = f?.type === 'field_group' ? (f.fields ?? []) : [f];
    for (const item of items) {
      if (!showOnDetail(item, record)) continue;
      if (item.type === 'repeat_group') {
        flushRun();
        blocks.push({ kind: 'repeat', title: item.label ?? null, fields: [item] });
      } else {
        run.push(item);
      }
    }
  }
  flushRun();

  // Mark the first 'fields' block as the summary table — it is the one that reads as the
  // record's header, so it gets no title while later ones keep theirs.
  return blocks.map((b) => (b.kind === 'fields' ? { ...b, kind: 'table' as const } : b));
}

/** Every field either view would show — the parity check both renderers must satisfy. */
export function visibleFieldNames(schemaFields: any[] | null | undefined, data: Record<string, any> | null | undefined): string[] {
  return buildDetailView(schemaFields, data).flatMap((b) =>
    b.kind === 'repeat' ? b.fields.map((f) => f.name) : b.fields.map((f) => f.name));
}

/** localStorage key — per template, so a preference on one form says nothing about another. */
export const viewPrefKey = (templateCode: string | null | undefined): string =>
  `ringo_view_${templateCode ?? 'unknown'}`;
