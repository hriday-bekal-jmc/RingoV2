import { Link } from 'react-router-dom';
import { useLang } from '../../context/LanguageContext';

/**
 * 重複している申請の一覧 — shared by the applicant's submit dialog and the approver's
 * notice on the detail page.
 *
 * One component because the two must say the same thing. A warning the applicant read
 * and clicked through, shown differently (or not at all) to the approver, is worse than
 * neither: the approver cannot tell whether it was considered.
 *
 * ── WHY IT SHOWS 件名 AND 金額, NOT JUST "A DUPLICATE EXISTS" ────────────────
 * Date alone cannot decide this. An Osaka business trip and a separate evening client
 * visit in Tokyo legitimately claim the same day. So the date is the trigger and these
 * details are the answer: 「大阪出張 ¥12,400」 beside 「東京・A社訪問 ¥880」 settles it
 * at a glance, where a bare "duplicate found" would send someone hunting.
 *
 * The summary is `row_preview`, the same one the application lists already render
 * (backend services/rowPreview.ts) — not a second idea of what an application looks
 * like.
 */

export interface DuplicateHit {
  id: string;
  application_number: string | null;
  template_name: string;
  status: string;
  overlaps: { from: string; to: string }[];
  row_preview?: {
    text?: { value: string } | null;
    chips?: { value: string }[];
    numbers?: { value: number | null }[];
  } | null;
}

/** A single day prints as the day; a span prints as a span. */
const spanLabel = (o: { from: string; to: string }) =>
  o.from === o.to ? o.from : `${o.from} 〜 ${o.to}`;

/* A heavy filer can genuinely clash with a dozen applications — real data here has one
   application overlapping 19 others. Past a handful the list stops informing and starts
   burying the confirm button, so show the first few and count the rest. */
const MAX_SHOWN = 5;

export default function DuplicateList({ hits }: { hits: DuplicateHit[] }) {
  const { lang } = useLang();
  const en = lang === 'en';
  if (hits.length === 0) return null;

  const shown = hits.slice(0, MAX_SHOWN);
  const rest  = hits.length - shown.length;

  return (
    <ul className="space-y-1.5">
      {shown.map((h) => {
        const subject = h.row_preview?.text?.value || h.row_preview?.chips?.[0]?.value || '';
        const amount  = h.row_preview?.numbers?.find((n) => n.value != null)?.value ?? null;
        return (
          <li key={h.id} className="rounded-lg border border-amber-200 bg-white/70 px-2.5 py-2">
            <div className="flex items-baseline gap-2 flex-wrap text-[11px]">
              <span className="font-bold text-amber-800">
                {h.overlaps.map(spanLabel).join(', ')}
              </span>
              <span className="font-semibold text-warmgray-700">{h.template_name}</span>
              {h.application_number && (
                <span className="font-mono text-warmgray-500">{h.application_number}</span>
              )}
            </div>
            <div className="flex items-baseline gap-2 flex-wrap mt-0.5">
              {/* A subject is free text and one real row is 1,000+ characters long —
                  clamped so a single application cannot push everything else off screen. */}
              {subject && (
                <span className="text-xs text-warmgray-700 min-w-0 break-words line-clamp-2">
                  {subject}
                </span>
              )}
              {amount != null && (
                <span className="text-xs font-bold tabular-nums text-warmgray-700">
                  ¥{amount.toLocaleString('ja-JP')}
                </span>
              )}
              {/* Opens in a new tab on purpose: from the submit dialog, navigating away
                  would throw away a form the applicant has just filled in.
                  The label SAYS so, with the conventional ↗ — 「開く」 gave no warning, so
                  a new tab appeared unannounced and its 戻る could only reach the
                  dashboard (a fresh tab has no history), which read as being thrown out
                  of the page they were on. */}
              <Link
                to={`/applications/${h.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="ml-auto text-[11px] font-semibold text-ringo-600 hover:text-ringo-700 underline shrink-0 whitespace-nowrap"
              >
                {en ? 'Open in new tab ↗' : '新しいタブで開く ↗'}
              </Link>
            </div>
          </li>
        );
      })}
      {rest > 0 && (
        <li className="text-[11px] text-warmgray-500 pl-1">
          {en ? `and ${rest} more` : `ほか ${rest} 件`}
        </li>
      )}
    </ul>
  );
}
