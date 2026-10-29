/**
 * PDFで保存 — the printed application, as a document rather than a screenshot of the
 * screen. Rendered `hidden print:block` by ApplicationDetail, which hides everything
 * else on paper, so the screen layout and the paper layout can never fight.
 *
 * Contents, by requirement:
 *   · 承認欄 per phase — final round only, approver + 承認日時 only, no 差し戻し, no
 *     comments (utils/printApprovals.ts, pinned by its test);
 *   · 申請内容 / 精算内容 as 項目・内容 tables, through the same DetailFieldGrid every read
 *     view uses, so the PDF cannot show a field the detail page hides (or vice versa).
 * Deliberately NOT printed: comments, the 差分 marks, the duplicate-date warning.
 */
import DetailFieldGrid from '../forms/DetailFieldGrid';
import { printApprovals, type PrintBox, type PrintStep } from '../../utils/printApprovals';

export interface PrintableApp {
  application_number: string | null;
  template_name: string;
  applicant_name: string;
  applicant_department?: string | null;
  status: string;
  created_at: string;
  form_data: Record<string, any>;
  settlement_data: Record<string, any> | null;
  schema_definition: { fields: any[] };
  settlement_schema: { fields: any[] } | null;
  steps: PrintStep[];
  transfer_date?: string | null;
}

const OVERRIDE_LABEL: Record<string, { ja: string; en: string }> = {
  PROXY:       { ja: '代理', en: 'Proxy' },
  ADMIN:       { ja: '管理者代行', en: 'Admin' },
  APPROVE_ALL: { ja: '全社承認', en: 'Company-wide' },
};

function Stamp({ head, name, dept, at, note, locale }: {
  head: string; name: string; dept?: string | null; at?: string | null; note?: string | null;
  locale: string;
}) {
  const d = at ? new Date(at) : null;
  return (
    <div className="border-r border-b border-warmgray-300 break-inside-avoid">
      <div className="bg-mustard-50 border-b border-warmgray-300 px-2 py-1 text-center text-[9px] font-bold tracking-widest text-ringo-700">
        {head}
      </div>
      <div className="px-2 py-2 text-center leading-snug min-h-[18mm] flex flex-col justify-center">
        <p className="text-[11px] font-bold text-warmgray-900">{name}</p>
        {dept && <p className="text-[8.5px] text-warmgray-500 mt-0.5">{dept}</p>}
        {d && (
          <p className="text-[8.5px] text-warmgray-700 tabular-nums mt-1">
            {d.toLocaleDateString(locale, { year: 'numeric', month: '2-digit', day: '2-digit' })}
            {' '}
            {d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}
          </p>
        )}
        {note && <p className="text-[8px] font-bold text-ringo-600 mt-0.5">{note}</p>}
      </div>
    </div>
  );
}

function ApprovalRow({ title, boxes, applicant, en, locale }: {
  title: string; boxes: PrintBox[]; applicant?: { name: string; dept?: string | null; at: string };
  en: boolean; locale: string;
}) {
  if (boxes.length === 0 && !applicant) return null;
  return (
    <section className="mt-4 break-inside-avoid">
      <h2 className="text-[10px] font-bold tracking-widest text-warmgray-500 mb-1.5">{title}</h2>
      {/* 6 boxes a line, wrapping — routes run to 承認1..6 + 確認必須1..3. */}
      <div className="grid grid-cols-6 border-l border-t border-warmgray-300">
        {applicant && (
          <Stamp head={en ? 'Applicant' : '申請者'} name={applicant.name} dept={applicant.dept}
            at={applicant.at} locale={locale} />
        )}
        {boxes.map((b) => (
          <Stamp
            key={b.key}
            head={b.ack ? `${b.label}（${en ? 'Ack' : '確認'}）` : b.label}
            name={b.name}
            dept={b.department}
            at={b.at}
            note={b.override ? (en ? OVERRIDE_LABEL[b.override]?.en : OVERRIDE_LABEL[b.override]?.ja) ?? b.override : null}
            locale={locale}
          />
        ))}
      </div>
    </section>
  );
}

export default function ApplicationPrint({ app, statusLabel, printedAt, lang }: {
  app: PrintableApp;
  statusLabel: string;
  printedAt: Date | null;
  lang: string;
}) {
  const en = lang === 'en';
  const locale = en ? 'en-US' : 'ja-JP';
  const ringi = printApprovals(app.steps ?? [], 'RINGI');
  const settle = printApprovals(app.steps ?? [], 'SETTLEMENT');
  const hasSettlement = !!app.settlement_data && !!app.settlement_schema?.fields?.length;
  const meta: Array<[string, string]> = [
    [en ? 'No.' : '申請番号', app.application_number ?? '—'],
    [en ? 'Status' : '状態', statusLabel],
    [en ? 'Submitted' : '申請日', new Date(app.created_at).toLocaleDateString(locale)],
    ...(app.transfer_date ? [[en ? 'Transfer date' : '振込日', app.transfer_date.replace(/-/g, '/')] as [string, string]] : []),
  ];

  return (
    <article className="hidden print:block print-doc text-warmgray-900">
      {/* Masthead — brand on the left, the record's identity on the right. */}
      <header className="flex items-start justify-between gap-6 pb-3 border-b-[3px] border-ringo-500">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-ringo-600">
            <img src="/ringo-mark.svg" alt="" className="w-4 h-4" />
            <span className="text-[9px] font-bold tracking-[0.25em]">RINGO</span>
          </div>
          <h1 className="text-[20px] font-bold leading-tight mt-1.5">{app.template_name}</h1>
        </div>
        <dl className="grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5 text-[9.5px] shrink-0">
          {meta.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-warmgray-500 text-right">{k}</dt>
              <dd className="font-semibold tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
      </header>

      <ApprovalRow
        title={en ? 'APPROVAL' : '承認欄'}
        boxes={ringi}
        applicant={{ name: app.applicant_name, dept: app.applicant_department, at: app.created_at }}
        en={en}
        locale={locale}
      />

      <section className="mt-6">
        <h2 className="print-section">{en ? 'Application details' : '申請内容'}</h2>
        <DetailFieldGrid schemaFields={app.schema_definition?.fields} data={app.form_data} view="table" dense />
      </section>

      {hasSettlement && (
        <>
          <ApprovalRow title={en ? 'SETTLEMENT APPROVAL' : '精算 承認欄'} boxes={settle} en={en} locale={locale} />
          <section className="mt-6">
            <h2 className="print-section">{en ? 'Settlement details' : '精算内容'}</h2>
            <DetailFieldGrid schemaFields={app.settlement_schema!.fields} data={app.settlement_data} view="table" dense settlement />
          </section>
        </>
      )}

      <footer className="mt-8 pt-2 border-t border-warmgray-300 flex justify-between text-[8.5px] text-warmgray-500">
        <span>RINGO 稟議・精算管理</span>
        {printedAt && <span className="tabular-nums">{en ? 'Printed' : '出力日時'}: {printedAt.toLocaleString(locale)}</span>}
      </footer>
    </article>
  );
}
