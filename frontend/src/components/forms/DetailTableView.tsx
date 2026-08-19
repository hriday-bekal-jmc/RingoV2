/**
 * 表形式表示 — the table renderer for a record's detail.
 *
 * Draws whatever buildDetailView produced: 項目 / 内容 tables for ordinary fields, and each
 * repeat_group as its own row table. It owns no decisions — which is why the decisions are
 * testable elsewhere.
 *
 * Repeat groups delegate to RepeatGroupDisplay with the table mode forced on, rather than a
 * second table implementation living here. One table style, one place to fix.
 */
import { useLang } from '../../context/LanguageContext';
import { fieldLabel } from '../../i18n';
import { FieldValueContent } from './FieldValueDisplay';
import RepeatGroupDisplay from './RepeatGroupDisplay';
import { buildDetailView } from './detailView';

export default function DetailTableView({
  schemaFields,
  data,
  settlement = false,
  dense = false,
}: {
  schemaFields: any[] | undefined | null;
  data: Record<string, any> | undefined | null;
  /** highlight computed totals, same as the field view */
  settlement?: boolean;
  /** approval modal — tighter padding, smaller type */
  dense?: boolean;
}) {
  const { lang } = useLang();
  const record = data ?? {};
  const blocks = buildDetailView(schemaFields, record);

  if (blocks.length === 0) return <p className="text-xs text-warmgray-300">—</p>;

  const pad = dense ? 'px-2 py-1.5' : 'px-3 py-2';

  return (
    <div className="space-y-4">
      {blocks.map((block, bi) => {
        if (block.kind === 'repeat') {
          const f = block.fields[0];
          return (
            <div key={bi} className="space-y-1.5">
              <p className="text-[11px] font-bold uppercase tracking-widest text-warmgray-400">
                {fieldLabel(f, lang)}
              </p>
              {/* display_mode is forced rather than read: in table view the reader has asked for
                  tables, so a group left on the default card layout would be the one block that
                  ignored the switch. */}
              <RepeatGroupDisplay field={{ ...f, display_mode: 'table' }} value={record[f.name]} compact={dense} />
            </div>
          );
        }

        return (
          <div key={bi} className="overflow-x-auto rounded-xl border border-white/80 bg-white/70">
            <table className="w-full border-collapse text-sm">
              <tbody>
                {block.fields.map((f: any) => (
                  <tr key={f.name} className="border-b border-warmgray-100/70 last:border-0 align-top">
                    {/* Fixed-width label column: a ragged first column is what makes a
                        key/value table harder to scan than the boxes it replaces. */}
                    <th
                      scope="row"
                      className={`${pad} text-left align-top font-bold text-warmgray-500 bg-warmgray-50/60
                                  w-[34%] sm:w-[26%] break-words [overflow-wrap:anywhere]
                                  ${dense ? 'text-[10px]' : 'text-[11px]'} uppercase tracking-widest`}
                    >
                      {fieldLabel(f, lang)}
                    </th>
                    <td
                      className={`${pad} text-warmgray-800 break-words [overflow-wrap:anywhere] ${
                        settlement && f.computed ? 'text-teal-800 font-bold bg-teal-50/40' : ''}`}
                    >
                      <FieldValueContent
                        field={f}
                        value={record[f.name]}
                        renderRepeat={(field, value) => <RepeatGroupDisplay field={field} value={value} compact={dense} />}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}
