/**
 * PDFで保存 — the printed application, as a document rather than a screenshot of the
 * screen. Rendered `hidden print:block` by ApplicationDetail, which hides everything
 * else on paper, so the screen layout and the paper layout can never fight.
 *
 * Contents, by requirement:
 *   · 決裁結果 — how it ended (承認 / 却下 / 取り消し / 完了): who, which step, when, and
 *     for 却下 / 取り消し the reason. Final outcome only, never a 差し戻し round; no box
 *     while the application is still in progress (utils/printApprovals.ts finalDecision);
 *   · 承認欄 per phase — final round only, approver + 承認日時 only, no 差し戻し, no
 *     comments (utils/printApprovals.ts, pinned by its test), each with a 日付印-style seal
 *     (the step that rejected it is stamped 却下);
 *   · 申請内容 / 精算内容 as 項目・内容 tables, through the same DetailFieldGrid every read
 *     view uses, so the PDF cannot show a field the detail page hides (or vice versa);
 *   · 添付ファイル一覧 — paper cannot open a file, so the names are listed;
 *   · 受領欄 — blank 受領日 / 受領者氏名 / 押印 for cash handed over (祝い金, migration 156).
 *     Only where the form sets schema.print.receipt (builder: PDFに受領欄を印刷), and only
 *     once 稟議 is approved — a receipt box on an unapproved application invites a payout;
 *   · a QR to the live record. It is only the page URL: opening it still needs login and
 *     the normal read permission (assertCanReadApp), so it grants nothing.
 * Deliberately NOT printed: comments, the 差分 marks, the duplicate-date warning.
 * Table styling lives in index.css under `.print-doc` (print only).
 */
import { useMemo } from 'react';
import QRCode from 'qrcode';
import DetailFieldGrid from '../forms/DetailFieldGrid';
import { customFormFor } from '../forms/custom/registry';
import {
  printApprovals, sealName, collectAttachments, finalDecision,
  type PrintBox, type PrintStep, type PrintFile, type Attachment, type FinalDecision,
} from '../../utils/printApprovals';

export interface PrintableApp {
  id: string;
  application_number: string | null;
  template_name: string;
  applicant_name: string;
  applicant_department?: string | null;
  status: string;
  created_at: string;
  form_data: Record<string, any>;
  settlement_data: Record<string, any> | null;
  schema_definition: { fields: any[]; print?: { receipt?: boolean } };
  component_type?: string | null;
  applicant_daily_rate?: number | null;
  settlement_schema: { fields: any[] } | null;
  steps: PrintStep[];
  transfer_date?: string | null;
  files?: PrintFile[];
  completed_at?: string | null;
  cancelled_at?: string | null;
  cancel_reason?: string | null;
  cancelled_by_name?: string | null;
  settlement_waived_at?: string | null;
  settlement_waive_reason?: string | null;
  settlement_waived_by_name?: string | null;
}

const OVERRIDE_LABEL: Record<string, { ja: string; en: string }> = {
  PROXY:       { ja: '代理', en: 'Proxy' },
  ADMIN:       { ja: '管理者代行', en: 'Admin' },
  APPROVE_ALL: { ja: '全社承認', en: 'Company-wide' },
};

const SEAL_RED = '#ED3A33'; // ringo-500

const DECISION: Record<FinalDecision['kind'], { ja: string; en: string; tone: string }> = {
  APPROVED:            { ja: '承認',       en: 'Approved',            tone: 'text-emerald-700 border-emerald-600' },
  SETTLEMENT_APPROVED: { ja: '精算承認',   en: 'Settlement approved', tone: 'text-emerald-700 border-emerald-600' },
  COMPLETED:           { ja: '完了',       en: 'Completed',           tone: 'text-emerald-700 border-emerald-600' },
  REJECTED:            { ja: '却下',       en: 'Rejected',            tone: 'text-red-700 border-red-600' },
  CANCELLED:           { ja: '取り消し',   en: 'Cancelled',           tone: 'text-warmgray-600 border-warmgray-500' },
};

/** 決裁結果 — the outcome in one framed box, under the masthead. */
function DecisionBox({ d, en, locale }: { d: FinalDecision; en: boolean; locale: string }) {
  const k = DECISION[d.kind];
  const outcome = d.waived ? (en ? 'Closed without settlement' : '未精算のまま完了') : en ? k.en : k.ja;
  const when = d.at ? new Date(d.at) : null;
  const stage = d.stage === 'RINGI' ? (en ? 'Approval' : '稟議') : d.stage === 'SETTLEMENT' ? (en ? 'Settlement' : '精算') : null;
  const override = d.override ? (en ? OVERRIDE_LABEL[d.override]?.en : OVERRIDE_LABEL[d.override]?.ja) ?? d.override : null;
  const reasonLabel = d.kind === 'REJECTED' ? (en ? 'Reason for rejection' : '却下理由')
    : d.kind === 'CANCELLED' ? (en ? 'Reason for cancellation' : '取り消し理由') : (en ? 'Reason' : '理由');
  const byLabel = d.kind === 'CANCELLED' ? (en ? 'Cancelled by' : '取り消した人')
    : d.kind === 'REJECTED' ? (en ? 'Rejected by' : '却下した人') : (en ? 'Decided by' : '決裁者');
  const rows: Array<[string, string]> = [
    ...(d.by ? [[byLabel, [d.by, override && `（${override}）`].filter(Boolean).join('')] as [string, string]] : []),
    ...(stage || d.step ? [[en ? 'Step' : '決裁段階', [stage, d.step].filter(Boolean).join(' · ')] as [string, string]] : []),
    ...(when ? [[en ? 'Date' : '決裁日時', `${when.toLocaleDateString(locale, { year: 'numeric', month: '2-digit', day: '2-digit' })} ${when.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}`] as [string, string]] : []),
    ...(d.transfer_date ? [[en ? 'Transfer date' : '振込日', d.transfer_date.replace(/-/g, '/')] as [string, string]] : []),
  ];
  return (
    <section className="mt-4 break-inside-avoid">
      <h2 className="print-section">{en ? 'Final decision' : '決裁結果'}</h2>
      <div className="flex items-stretch border border-warmgray-300">
        <div className={`flex items-center justify-center px-4 border-r border-warmgray-300 bg-mustard-50`}>
          <span className={`border-2 rounded px-2 py-0.5 text-[14px] font-bold tracking-wider ${k.tone}`}>{outcome}</span>
        </div>
        <div className="flex-1 min-w-0 px-3 py-2 text-[9.5px]">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            {rows.map(([dt, dd]) => (
              <div key={dt} className="contents">
                <dt className="text-warmgray-500">{dt}</dt>
                <dd className="font-semibold tabular-nums">{dd}</dd>
              </div>
            ))}
            {(d.kind === 'REJECTED' || d.kind === 'CANCELLED' || d.waived) && (
              <div className="contents">
                <dt className="text-warmgray-500">{reasonLabel}</dt>
                <dd className="whitespace-pre-wrap break-words">{d.reason ?? (en ? '(none given)' : '（記載なし）')}</dd>
              </div>
            )}
          </dl>
        </div>
      </div>
    </section>
  );
}

/**
 * 日付印 — the round date seal a paper 稟議書 is stamped with: role on top, date across
 * the middle band, surname below. Inline SVG, so it is vector-sharp in the PDF and needs
 * no font or image request.
 */
function Seal({ role, name, at }: { role: string; name: string; at: string | null }) {
  const d = at ? new Date(at) : null;
  const date = d
    ? `${String(d.getFullYear()).slice(2)}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
    : '';
  const surname = sealName(name);
  const len = Array.from(surname).length;
  const nameSize = len <= 2 ? 21 : len <= 3 ? 17 : 13;
  return (
    <svg viewBox="0 0 100 100" className="w-[15mm] h-[15mm] -rotate-6" aria-hidden="true">
      <g fill="none" stroke={SEAL_RED} opacity="0.92">
        <circle cx="50" cy="50" r="46" strokeWidth="3.5" />
        <line x1="8" y1="38" x2="92" y2="38" strokeWidth="2" />
        <line x1="8" y1="62" x2="92" y2="62" strokeWidth="2" />
      </g>
      <g fill={SEAL_RED} opacity="0.92" textAnchor="middle" fontWeight="700"
         fontFamily="'Noto Sans JP', sans-serif">
        <text x="50" y="31" fontSize="14">{role}</text>
        <text x="50" y="55" fontSize="13" letterSpacing="0.5">{date}</text>
        <text x="50" y="84" fontSize={nameSize}
              {...(len > 4 ? { textLength: 66, lengthAdjust: 'spacingAndGlyphs' } : {})}>
          {surname}
        </text>
      </g>
    </svg>
  );
}

function StampBox({ head, role, name, dept, at, note, locale }: {
  head: string; role: string; name: string; dept?: string | null; at: string | null;
  note?: string | null; locale: string;
}) {
  const d = at ? new Date(at) : null;
  return (
    <div className="border-r border-b border-warmgray-300 break-inside-avoid">
      <div className="bg-mustard-50 border-b border-warmgray-300 px-1.5 py-1 text-center text-[8.5px] font-bold tracking-wider text-ringo-700 truncate">
        {head}
      </div>
      <div className="px-1.5 pt-2 pb-1.5 flex flex-col items-center text-center leading-snug">
        <Seal role={role} name={name} at={at} />
        <p className="text-[9.5px] font-bold text-warmgray-900 mt-1.5">{name}</p>
        {dept && <p className="text-[7.5px] text-warmgray-500">{dept}</p>}
        {d && (
          <p className="text-[7.5px] text-warmgray-600 tabular-nums mt-0.5">
            {d.toLocaleDateString(locale, { year: 'numeric', month: '2-digit', day: '2-digit' })}
            {' '}
            {d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}
          </p>
        )}
        {note && <p className="text-[7.5px] font-bold text-ringo-600">{note}</p>}
      </div>
    </div>
  );
}

/* 稟議 approved: the statuses after the last 承認 step (pattern 1 ends at APPROVED). */
const RECEIPT_STATUSES = new Set(['APPROVED', 'PENDING_SETTLEMENT', 'SETTLEMENT_APPROVED', 'COMPLETED']);

/** 受領欄 — printed blank, filled in by hand when the money is handed over. */
function ReceiptBox({ en }: { en: boolean }) {
  const line = 'border-b border-warmgray-400 flex-1 min-w-0 h-5';
  return (
    <section className="mt-4 break-inside-avoid">
      <h2 className="print-section">{en ? 'Receipt' : '受領欄'}</h2>
      <div className="flex border border-warmgray-300">
        <div className="flex-1 px-4 py-3 space-y-4 text-[11px]">
          <div className="flex items-end gap-3">
            <span className="w-20 shrink-0 text-warmgray-600">{en ? 'Received on' : '受領日'}</span>
            <span className="flex-1 tracking-[0.5em] text-right pr-2">
              {en ? '      /      /      ' : '　　　年　　　月　　　日'}
            </span>
          </div>
          <div className="flex items-end gap-3">
            <span className="w-20 shrink-0 text-warmgray-600">{en ? 'Recipient' : '受領者氏名'}</span>
            <span className={line} />
          </div>
        </div>
        <div className="w-28 shrink-0 border-l border-warmgray-300 flex flex-col items-center justify-center py-2">
          <span className="text-[9px] text-warmgray-500">{en ? 'Seal' : '押印'}</span>
          <span className="mt-1 w-14 h-14 rounded-full border border-dashed border-warmgray-400 flex items-center justify-center text-[10px] text-warmgray-300">
            {en ? 'seal' : '印'}
          </span>
        </div>
      </div>
    </section>
  );
}

function ApprovalRow({ title, boxes, applicant, en, locale }: {
  title: string; boxes: PrintBox[]; applicant?: { name: string; dept?: string | null; at: string };
  en: boolean; locale: string;
}) {
  if (boxes.length === 0 && !applicant) return null;
  return (
    <section className="mt-4 break-inside-avoid">
      <h2 className="print-section">{title}</h2>
      {/* 6 boxes a line, wrapping — routes run to 承認1..6 + 確認必須1..3. */}
      <div className="grid grid-cols-6 border-l border-t border-warmgray-300">
        {applicant && (
          <StampBox head={en ? 'Applicant' : '申請者'} role={en ? 'APPLY' : '申請'}
            name={applicant.name} dept={applicant.dept} at={applicant.at} locale={locale} />
        )}
        {boxes.map((b) => (
          <StampBox
            key={b.key}
            head={b.ack ? `${b.label}（${en ? 'Ack' : '確認'}）` : b.label}
            role={b.rejected ? (en ? 'NG' : '却下') : b.ack ? (en ? 'ACK' : '確認') : (en ? 'OK' : '承認')}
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

/** QR of the live record's URL, drawn from the module matrix as one SVG path. */
function RecordQr({ url }: { url: string }) {
  const path = useMemo(() => {
    const { modules } = QRCode.create(url, { errorCorrectionLevel: 'M' });
    let d = '';
    for (let y = 0; y < modules.size; y++) {
      for (let x = 0; x < modules.size; x++) {
        if (modules.get(y, x)) d += `M${x} ${y}h1v1h-1z`;
      }
    }
    return { d, size: modules.size };
  }, [url]);
  return (
    <svg viewBox={`-1 -1 ${path.size + 2} ${path.size + 2}`} className="w-[17mm] h-[17mm]"
         shapeRendering="crispEdges" aria-hidden="true">
      <path d={path.d} fill="#3d342b" />
    </svg>
  );
}

function AttachmentTable({ title, rows, en }: { title: string; rows: Attachment[]; en: boolean }) {
  if (rows.length === 0) return null;
  const size = (n: number | null) =>
    n == null ? '—' : n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
  /* 領収書番号 column only when some file in the table is a numbered receipt. */
  const hasReceiptNo = rows.some((a) => a.receipt_no);
  return (
    <div className="mt-2">
      {title && <p className="text-[9px] font-bold text-warmgray-500 mb-1">{title}</p>}
      <table className="print-attachments">
        <thead>
          <tr>
            <th className="w-[10mm]">No.</th>
            {hasReceiptNo && <th className="w-[34mm]">{en ? 'Receipt No.' : '領収書番号'}</th>}
            <th className="w-[30%]">{en ? 'Field' : '項目'}</th>
            <th>{en ? 'File name' : 'ファイル名'}</th>
            <th className="w-[18mm]">{en ? 'Size' : 'サイズ'}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.no}>
              <td className="tabular-nums text-center">{a.no}</td>
              {hasReceiptNo && <td className="tabular-nums whitespace-nowrap">{a.receipt_no ?? '—'}</td>}
              <td>{a.field}</td>
              <td className="break-all">{a.name ?? (en ? '(name unavailable)' : '（ファイル名不明）')}</td>
              <td className="tabular-nums text-right">{size(a.size)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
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
  const custom = customFormFor(app.component_type);
  const CustomDetail = custom?.Form ? custom.Detail : undefined;
  const BodyDetail = custom?.Body ? custom.Detail : undefined;
  const ringi = printApprovals(app.steps ?? [], 'RINGI');
  const settle = printApprovals(app.steps ?? [], 'SETTLEMENT');
  const hasSettlement = !!app.settlement_data && !!app.settlement_schema?.fields?.length;
  const decision = finalDecision(app);

  const label = (f: any) => (en ? f?.label_en || f?.label : f?.label) || f?.name || '';
  const rowLabel = (g: string, r: number) => (en ? `${g} — row ${r}` : `${g} ${r}行目`);
  const ringiFiles = collectAttachments(app.schema_definition?.fields, app.form_data, app.files, label, rowLabel);
  /* Numbering continues into 精算; a file already listed under 申請 is not listed twice. */
  const seen = new Set(ringiFiles.map((a) => a.id));
  const settleFiles = hasSettlement
    ? collectAttachments(app.settlement_schema!.fields, app.settlement_data, app.files, label, rowLabel)
        .filter((a) => !seen.has(a.id))
        .map((a, i) => ({ ...a, no: ringiFiles.length + i + 1 }))
    : [];

  const recordUrl = `${window.location.origin}/applications/${app.id}`;

  const meta: Array<[string, string]> = [
    [en ? 'No.' : '申請番号', app.application_number ?? '—'],
    [en ? 'Status' : '状態', statusLabel],
    [en ? 'Applicant' : '申請者', app.applicant_name],
    [en ? 'Submitted' : '申請日', new Date(app.created_at).toLocaleDateString(locale)],
    ...(app.transfer_date ? [[en ? 'Transfer date' : '振込日', app.transfer_date.replace(/-/g, '/')] as [string, string]] : []),
  ];

  return (
    <article className="hidden print:block print-doc text-warmgray-900">
      {/* Masthead — brand + title left; identity + QR right. */}
      <header className="flex items-start justify-between gap-5 pb-3 border-b-[3px] border-ringo-500">
        <div className="min-w-0 pt-0.5">
          <div className="flex items-center gap-1.5 text-ringo-600">
            <img src="/ringo-mark.svg" alt="" className="w-4 h-4" />
            <span className="text-[9px] font-bold tracking-[0.25em]">RINGO</span>
          </div>
          <h1 className="text-[21px] font-bold leading-tight mt-2">{app.template_name}</h1>
        </div>
        <div className="flex items-start gap-4 shrink-0">
          <dl className="grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5 text-[9px] pt-0.5">
            {meta.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-warmgray-500 text-right">{k}</dt>
                <dd className="font-semibold tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          <figure className="flex flex-col items-center">
            <RecordQr url={recordUrl} />
            <figcaption className="text-[7px] text-warmgray-500 mt-0.5">{en ? 'Open record' : '原本を開く'}</figcaption>
          </figure>
        </div>
      </header>

      {decision && <DecisionBox d={decision} en={en} locale={locale} />}

      <ApprovalRow
        title={en ? 'Approval' : '承認欄'}

        boxes={ringi}
        applicant={{ name: app.applicant_name, dept: app.applicant_department, at: app.created_at }}
        en={en}
        locale={locale}
      />

      {app.schema_definition?.print?.receipt && RECEIPT_STATUSES.has(app.status) && <ReceiptBox en={en} />}

      <section className="mt-6">
        <h2 className="print-section">{en ? 'Application details' : '申請内容'}</h2>
        {/* Custom-renderer forms print their own read view — the field grid has no 明細
            for their data shape (交通費精算's entries[] printed empty). */}
        {CustomDetail
          ? <CustomDetail formData={app.form_data} schema={app.schema_definition} dailyAllowanceRate={app.applicant_daily_rate} />
          : <DetailFieldGrid schemaFields={app.schema_definition?.fields} data={app.form_data} view="table" dense />}
        {BodyDetail && <div className="mt-3"><BodyDetail formData={app.form_data} phase="ringi" compact /></div>}
      </section>

      {hasSettlement && (
        <>
          <ApprovalRow title={en ? 'Settlement approval' : '精算 承認欄'} boxes={settle} en={en} locale={locale} />
          <section className="mt-6">
            <h2 className="print-section">{en ? 'Settlement details' : '精算内容'}</h2>
            <DetailFieldGrid schemaFields={app.settlement_schema!.fields} data={app.settlement_data} view="table" dense settlement />
            {BodyDetail && app.settlement_data && <div className="mt-3"><BodyDetail formData={app.settlement_data} phase="settlement" compact /></div>}
          </section>
        </>
      )}

      {(ringiFiles.length > 0 || settleFiles.length > 0) && (
        <section className="mt-6 break-inside-avoid">
          <h2 className="print-section">{en ? 'Attachments' : '添付ファイル一覧'}</h2>
          <AttachmentTable title={settleFiles.length ? (en ? 'Application' : '申請') : ''} rows={ringiFiles} en={en} />
          <AttachmentTable title={en ? 'Settlement' : '精算'} rows={settleFiles} en={en} />
        </section>
      )}

      <footer className="mt-8 pt-2 border-t border-warmgray-300 flex justify-between gap-4 text-[8px] text-warmgray-500">
        <span>{en ? 'Issued by RINGO · the record is at' : 'RINGO 稟議・精算管理より出力 · 原本'}: <span className="tabular-nums">{recordUrl}</span></span>
        {printedAt && <span className="tabular-nums shrink-0">{en ? 'Printed' : '出力日時'}: {printedAt.toLocaleString(locale)}</span>}
      </footer>
    </article>
  );
}
