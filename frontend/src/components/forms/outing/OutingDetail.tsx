/**
 * 外出届 read view — what approvers, the preview, the admin modal and print show.
 *
 * Desktop: ONE grouped table (the mockup's 承認画面): a band per 訪問日, the 外出 cell
 * spanning its rows with its 区分, one row per leg, then the day's 交通費小計 / 日当 /
 * 日別合計, and the grand total. Columns nobody used (定期, 証左 at 申請) are dropped, so
 * the table stays as narrow as the application allows.
 * Phone (< md): a 900px table is unusable, so the same content becomes stacked day
 * cards with one line per leg.
 *
 * 精算 with `diff` (outingDiff.ts): the same 変更 / 新規 pills as every other form
 * (DiffMarks.MarkBadge), a changed cell turns amber with 「⟵ 稟議: …」 under it, and 稟議
 * items that are gone are listed under the table. `diffOnly` keeps only marked days /
 * 外出 — with their original numbers, so 外出② is still 外出②.
 */
import { Fragment } from 'react';
import { useLang } from '../../../context/LanguageContext';
import Icon from '../../common/Icon';
import { DownloadButton } from '../../common/FileDownload';
import { parseEvidence } from '../../../utils/evidenceValue';
import type { KotDay } from '../../common/KotAttendance';
import { kotLine, type KotLine } from './outingKot';
import {
  modeMeta, placeLabel, category, companionNames, legFare, totals, dayLabel, yen, otherCost,
  type OutingData, type Outing, type Leg, type Phase,
} from './outingModel';
import { isFreeLeg, singleEnd } from '../transit/transitModel';
import { MarkBadge } from '../DiffMarks';
import { dayMarked, outingMarked, type OutingDiff } from './outingDiff';

interface Row { outing: Outing; oi: number; si: number; leg: Leg | null; first: boolean; segFirst: boolean; segRows: number; outingRows: number }

function rowsOf(o: Outing, oi: number): Row[] {
  const rows: Row[] = [];
  const outingRows = o.segments.reduce((n, s) => n + Math.max(1, s.legs.length), 0);
  o.segments.forEach((s, si) => {
    const legs = s.legs.length ? s.legs : [null];
    legs.forEach((leg, li) => rows.push({ outing: o, oi, si, leg, first: rows.length === 0, segFirst: li === 0, segRows: legs.length, outingRows }));
  });
  return rows;
}

const legRoute = (l: Leg | null, en: boolean) =>
  (!l || (!l.from && !l.to) ? (en ? 'Not entered' : '未入力') : singleEnd(l) ? l.from : `${l.from || '—'} → ${l.to || '—'}`);

function PassText({ l, en }: { l: Leg | null; en: boolean }) {
  if (!l || !modeMeta(l.mode).pass || l.pass.use === 'none') return <span className="text-warmgray-400">{en ? 'None' : 'なし'}</span>;
  if (l.pass.use === 'all') return <span><span className="font-semibold text-teal-700">{en ? 'Whole leg' : '全区間'}</span>{isFreeLeg(l) && <span className="block text-[11px] text-warmgray-500">{en ? 'no cost' : '費用なし'}</span>}</span>;
  return <span><span className="font-semibold text-teal-700">{en ? 'Part' : '一部区間'}</span><span className="block text-[11px] text-warmgray-500">{l.pass.from} → {l.pass.to}</span></span>;
}

function Evidence({ value, en }: { value: string | undefined; en: boolean }) {
  const items = parseEvidence(value);
  if (!items.length) return <span className="text-[11px] text-warmgray-400">{en ? 'None' : '未添付'}</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {items.map((it, i) => (
        <span key={i} className="inline-flex items-center gap-0.5">
          <a href={it.value} title={it.label} target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-md border border-surface-200 bg-white px-1.5 py-0.5 text-[11px] font-semibold text-ringo-600 hover:border-ringo-300">
            <Icon name="file" className="w-3 h-3" />{i + 1}
          </a>
          <DownloadButton url={it.value} name={it.label} className="!h-5 !w-5 !rounded-md" />
        </span>
      ))}
    </span>
  );
}

function ModeCell({ l, en }: { l: Leg | null; en: boolean }) {
  if (!l) return <span className="text-warmgray-400">—</span>;
  const m = modeMeta(l.mode);
  const flags = [
    l.shinkansen && (en ? 'Shinkansen' : '新幹線'), l.express && (en ? 'Ltd. exp.' : '特急'),
    l.highway_bus && (en ? 'Hwy bus' : '高速バス'), l.highway && (en ? 'Expressway' : '高速'),
    l.mode === 'airplane' && (en ? 'Approval' : '要承認'),
  ].filter(Boolean) as string[];
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className={`whitespace-nowrap ${l.mode ? '' : 'text-warmgray-400 italic'}`}>{en ? m.en : m.ja}</span>
      {flags.map((f) => <span key={f} className="badge-pending !text-[10px] !px-1.5 !py-0">{f}</span>)}
      {l.highway && (l.ic_in || l.ic_out) && <span className="block w-full text-[11px] text-warmgray-500">{l.ic_in} → {l.ic_out}</span>}
    </span>
  );
}

const hasExtras = (o: Outing) => otherCost(o) > 0 || !!o.note?.trim() || !!o.receipt;

/** One line of KOT facts for a 訪問日, with advisory hint chips. */
function KotStrip({ line, en }: { line: KotLine; en: boolean }) {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-warmgray-600">
      <span className="font-bold text-warmgray-500">KOT</span>
      {line.clockIn && <span className="tabular-nums">{en ? 'In' : '出勤'} {line.clockIn}</span>}
      {line.clockOut && <span className="tabular-nums">{en ? 'Out' : '退勤'} {line.clockOut}</span>}
      {line.schedule && <span>{en ? 'Request' : '申請'}: {line.schedule}</span>}
      {line.workday && <span className="text-warmgray-400">{line.workday}</span>}
      {line.note && <span className="text-warmgray-400">{en ? line.note.en : line.note.ja}</span>}
      {line.hints.map((h, i) => <span key={i} className="badge-pending !text-[10px] !px-1.5 !py-0 animate-scale-in">{en ? h.en : h.ja}</span>)}
    </span>
  );
}

const CHANGED_CELL = 'bg-amber-50/60 text-amber-800 font-bold';

export default function OutingDetail({ data, phase, rateFor, compact = false, kot, diff, diffOnly = false }: {
  data: OutingData;
  phase: Phase;
  rateFor: (date: string) => number | null;
  /** Preview / modal: no outer card chrome. */
  compact?: boolean;
  /** KOT days by date, once the approver pressed 「KOT取得」 (shared with the KOT panel). */
  kot?: Record<string, KotDay>;
  /** 申請／精算の差分 (精算 tab of the detail page). */
  diff?: OutingDiff;
  /** 差分のみ表示 */
  diffOnly?: boolean;
}) {
  const { lang } = useLang();
  const en = lang === 'en';
  const settle = phase === 'settlement';
  const t = totals(data, phase, rateFor);
  const legs = data.days.flatMap((d) => d.outings.flatMap((o) => o.segments.flatMap((s) => s.legs)));
  const showPass = legs.some((l) => modeMeta(l.mode).pass && l.pass.use !== 'none');
  const showEvidence = settle || legs.some((l) => parseEvidence(l.evidence).length > 0);
  const cols = 5 + (showPass ? 1 : 0) + (showEvidence ? 1 : 0);
  const range = data.days.map((d) => d.date).filter(Boolean).sort();

  /* ── 差分 helpers (all no-ops without `diff`) ── */
  const Was = ({ children }: { children: React.ReactNode }) => (
    <span className="mt-0.5 block text-[11px] font-medium text-amber-500 normal-case">⟵ {en ? 'Application' : '稟議'}: {children}</span>
  );
  const dayMark = (id: string) => diff?.days.get(id);
  const outMark = (id: string) => diff?.outings.get(id);
  const legMark = (l: Leg | null) => (l ? diff?.legs.get(l.id) : undefined);
  const hideDay = (d: (typeof data.days)[number]) => !!diff && diffOnly && !dayMarked(diff, d);
  const hideOuting = (d: (typeof data.days)[number], o: Outing) =>
    !!diff && diffOnly && !dayMark(d.id) && !outingMarked(diff, o);

  const destination = (o: Outing, si: number) => {
    const v = o.visits[si];
    const vm = v ? diff?.visits.get(v.id) : undefined;
    return v
      ? <>
          <span className="flex items-baseline justify-between gap-2">
            <span className="font-semibold text-warmgray-800">{v.name || '—'}{vm && <span className="ml-1.5 align-middle"><MarkBadge kind={vm.mark} lang={lang} /></span>}</span>
            {v.appointment && <time className="shrink-0 text-[11px] tabular-nums text-warmgray-500">{v.appointment}</time>}
          </span>
          <span className="block text-[11px] text-warmgray-500">{v.purpose}</span>
          {vm?.was && <Was>{vm.was}</Was>}
        </>
      : <span className="font-semibold text-warmgray-700">{en ? 'Return: ' : '帰着：'}{placeLabel(o.end, en)}</span>;
  };

  return (
    <div className={compact ? 'space-y-3' : 'space-y-3'}>
      {/* Meta strip */}
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-warmgray-600">
        <span><span className="text-warmgray-400 mr-1.5">{en ? 'Period' : '対象期間'}</span>{range.length ? `${range[0]}${range.length > 1 ? ` 〜 ${range[range.length - 1]}` : ''}` : '—'}</span>
        <span><span className="text-warmgray-400 mr-1.5">{en ? 'Days' : '訪問日数'}</span>{data.days.length}{en ? '' : '日'}</span>
        <span><span className="text-warmgray-400 mr-1.5">{en ? 'Outings' : '外出'}</span>{data.days.reduce((n, d) => n + d.outings.length, 0)}{en ? '' : '件'}</span>
      </div>

      {/* ── Desktop: grouped table ── */}
      <div className="hidden md:block overflow-x-auto rounded-xl border border-warmgray-200 bg-white/80">
        <table className="w-full text-sm border-collapse">
          <thead>
            <tr className="bg-surface-100/80 text-left text-[11px] font-semibold text-warmgray-500">
              <th className="px-3 py-2 w-[11%]">{en ? 'Outing' : '外出・区分'}</th>
              <th className="px-3 py-2 w-[20%] leading-snug">{en ? <>Visit · time<br />Purpose</> : <>訪問先・アポイント時刻<br />訪問目的</>}</th>
              <th className="px-3 py-2">{en ? 'Mode' : '手段'}</th>
              <th className="px-3 py-2">{en ? 'From → to / details' : '乗車 → 降車／内容'}</th>
              {showPass && <th className="px-3 py-2">{en ? 'Pass' : '定期券'}</th>}
              <th className="px-3 py-2 text-right">{settle ? (en ? 'Settled' : '精算額') : (en ? 'Estimate' : '申請額')}</th>
              {showEvidence && <th className="px-3 py-2">{en ? 'Evidence' : '証左（ファイル・URL）'}</th>}
            </tr>
          </thead>
          {data.days.map((d, di) => hideDay(d) ? null : (
            <tbody key={d.id}>
              <tr className="bg-ringo-50/60 border-t-2 border-ringo-200">
                <th colSpan={cols} className="px-3 py-2 text-left">
                  <span className="text-sm font-bold text-ringo-700">{en ? 'Date ' : '訪問日　'}{dayLabel(d.date, en)}</span>
                  {dayMark(d.id) && <span className="ml-2 align-middle"><MarkBadge kind={dayMark(d.id)!.mark} lang={lang} /></span>}
                  {dayMark(d.id)?.was && <span className="ml-2 text-[11px] font-medium text-amber-500">⟵ {en ? 'Application' : '稟議'}: {dayMark(d.id)!.was}</span>}
                  <span className="ml-3 text-xs font-normal text-warmgray-500">
                    {en ? `${d.outings.length} outing(s)` : `外出 ${d.outings.length}回`}
                  </span>
                  {companionNames(d) && (
                    <span className="ml-3 text-xs font-normal text-warmgray-600">{en ? 'With: ' : '同行者：'}{companionNames(d)}</span>
                  )}
                  {kot && <span className="mt-1 block font-normal"><KotStrip line={kotLine(d, kot[d.date])} en={en} /></span>}
                </th>
              </tr>
              {d.outings.map((o, oi) => hideOuting(d, o) ? [] : rowsOf(o, oi).map((r, ri) => (
                <tr key={`${o.id}-${ri}`} className={`align-top ${r.first && oi > 0 ? 'border-t-2 border-warmgray-200' : 'border-t border-warmgray-100'}`}>
                  {r.first && (
                    <th rowSpan={r.outingRows + (hasExtras(o) ? 1 : 0)} className="px-3 py-2.5 text-left font-semibold text-warmgray-800 border-r border-warmgray-100 bg-white">
                      {en ? `Outing ${oi + 1}` : `外出${'①②③④⑤⑥⑦⑧⑨⑩'[oi] ?? oi + 1}`}
                      {outMark(o.id) && <span className="ml-1.5 align-middle"><MarkBadge kind={outMark(o.id)!.mark} lang={lang} /></span>}
                      <span className="mt-1 block"><span className="badge-teal !text-[10px] whitespace-nowrap">{category(o, en)}</span></span>
                      {outMark(o.id)?.was && <Was>{outMark(o.id)!.was}</Was>}
                    </th>
                  )}
                  {r.segFirst && <td rowSpan={r.segRows} className="px-3 py-2.5 [word-break:keep-all]">{destination(o, r.si)}</td>}
                  <td className={`px-3 py-2.5 ${legMark(r.leg)?.was?.mode ? CHANGED_CELL : ''}`}>
                    <ModeCell l={r.leg} en={en} />
                    {legMark(r.leg)?.mark === 'new' && <span className="ml-1.5 align-middle"><MarkBadge kind="new" lang={lang} /></span>}
                    {legMark(r.leg)?.mark === 'changed' && !legMark(r.leg)?.was?.mode && <span className="ml-1.5 align-middle"><MarkBadge kind="changed" lang={lang} /></span>}
                    {legMark(r.leg)?.was?.mode && <Was>{legMark(r.leg)!.was!.mode}</Was>}
                  </td>
                  <td className={`px-3 py-2.5 [word-break:keep-all] ${legMark(r.leg)?.was?.route ? CHANGED_CELL : r.leg && (r.leg.from || r.leg.to) ? '' : 'text-warmgray-400 italic'}`}>
                    {legRoute(r.leg, en)}
                    {legMark(r.leg)?.was?.route && <Was>{legMark(r.leg)!.was!.route}</Was>}
                  </td>
                  {showPass && <td className="px-3 py-2.5 whitespace-nowrap"><PassText l={r.leg} en={en} /></td>}
                  <td className={`px-3 py-2.5 text-right tabular-nums whitespace-nowrap ${legMark(r.leg)?.was?.fare ? CHANGED_CELL : ''}`}>
                    {r.leg ? (r.leg.fare === '' && !isFreeLeg(r.leg) ? <span className="text-warmgray-400">—</span> : yen(legFare(r.leg))) : <span className="text-warmgray-400">—</span>}
                    {legMark(r.leg)?.was?.fare && <Was>{legMark(r.leg)!.was!.fare}</Was>}
                  </td>
                  {showEvidence && <td className="px-3 py-2.5">{r.leg && <Evidence value={r.leg.evidence} en={en} />}</td>}
                </tr>
              )).concat(hasExtras(o) ? [(
                /* その他費用 / 備考 of this 外出 — one quiet row under its legs. */
                <tr key={`${o.id}-extra`} className="align-top border-t border-dashed border-warmgray-200 bg-surface-50/50">
                  <td colSpan={cols - 2 - (showEvidence ? 1 : 0)} className="px-3 py-2 text-xs text-warmgray-700 [word-break:keep-all]">
                    <span className="font-semibold text-warmgray-600 mr-2">{en ? 'Other costs' : 'その他費用'}</span>
                    {o.note?.trim() && <><span className="text-warmgray-400 mr-1.5">{en ? 'Note' : '備考'}</span>{o.note}</>}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{otherCost(o) > 0 ? yen(otherCost(o)) : <span className="text-warmgray-400">—</span>}</td>
                  {showEvidence && <td className="px-3 py-2">{otherCost(o) > 0 || o.receipt ? <Evidence value={o.receipt} en={en} /> : null}</td>}
                </tr>
              )] : []))}
              <tr className="bg-surface-100/70 border-t border-warmgray-200">
                <td colSpan={cols} className="px-3 py-2">
                  <div className="flex flex-wrap justify-end gap-x-6 gap-y-1 text-xs text-warmgray-600 tabular-nums">
                    <span>{en ? 'Transport' : '交通費小計'}<strong className="ml-2 text-sm text-warmgray-800">{yen(t.days[di].transport)}</strong></span>
                    {settle && <span>{en ? 'Allowance' : '日当'}<strong className="ml-2 text-sm text-warmgray-800">{yen(t.days[di].allowance)}</strong></span>}
                    <span>{settle ? (en ? 'Day total' : '日別精算額') : (en ? 'Day total' : '日別申請額')}<strong className="ml-2 text-sm text-warmgray-900">{yen(t.days[di].total)}</strong></span>
                  </div>
                </td>
              </tr>
            </tbody>
          ))}
        </table>
      </div>

      {/* ── Phone: stacked day cards ── */}
      <div className="md:hidden space-y-3">
        {data.days.map((d, di) => hideDay(d) ? null : (
          <section key={d.id} className="rounded-xl border border-warmgray-200 bg-white/80 overflow-hidden">
            <header className="flex items-center justify-between bg-ringo-50/60 px-3 py-2 border-b border-ringo-100">
              <span className="text-sm font-bold text-ringo-700">
                {dayLabel(d.date, en)}
                {dayMark(d.id) && <span className="ml-1.5 align-middle"><MarkBadge kind={dayMark(d.id)!.mark} lang={lang} /></span>}
                {dayMark(d.id)?.was && <Was>{dayMark(d.id)!.was}</Was>}
              </span>
              <span className="text-sm font-bold tabular-nums text-warmgray-800">{yen(t.days[di].total)}</span>
            </header>
            {companionNames(d) && (
              <div className="px-3 py-1.5 border-b border-warmgray-100 text-xs text-warmgray-600">{en ? 'With: ' : '同行者：'}{companionNames(d)}</div>
            )}
            {kot && <div className="px-3 py-1.5 border-b border-warmgray-100 bg-surface-50/60"><KotStrip line={kotLine(d, kot[d.date])} en={en} /></div>}
            {d.outings.map((o, oi) => hideOuting(d, o) ? null : (
              <div key={o.id} className="px-3 py-2.5 border-b border-warmgray-100 last:border-b-0 space-y-1.5">
                <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-warmgray-800">
                  {en ? `Outing ${oi + 1}` : `外出${'①②③④⑤⑥⑦⑧⑨⑩'[oi] ?? oi + 1}`}
                  <span className="badge-teal !text-[10px] whitespace-nowrap">{category(o, en)}</span>
                  {outMark(o.id) && <MarkBadge kind={outMark(o.id)!.mark} lang={lang} />}
                </p>
                {outMark(o.id)?.was && <Was>{outMark(o.id)!.was}</Was>}
                {o.segments.map((s, si) => (
                  <Fragment key={s.id}>
                    {(s.legs.length ? s.legs : [null]).map((l, li) => (
                      <div key={l?.id ?? li} className={`flex items-start justify-between gap-2 text-xs ${legMark(l)?.mark === 'changed' ? 'rounded bg-amber-50/70 px-1 -mx-1' : ''}`}>
                        <span className="min-w-0 text-warmgray-700">
                          {legMark(l) && <span className="mr-1 align-middle"><MarkBadge kind={legMark(l)!.mark} lang={lang} /></span>}
                          <span className="text-warmgray-500 mr-1">{l ? (en ? modeMeta(l.mode).en : modeMeta(l.mode).ja) : '—'}</span>
                          {legRoute(l, en)}
                          {l && l.pass.use !== 'none' && modeMeta(l.mode).pass && <span className="ml-1 text-teal-700">[{l.pass.use === 'all' ? (en ? 'pass' : '定期') : (en ? 'part pass' : '定期一部')}]</span>}
                          {l && (l.shinkansen || l.express || l.highway_bus || l.highway || l.mode === 'airplane') && <span className="ml-1 text-amber-700">[{en ? 'approval' : '要承認'}]</span>}
                          {legMark(l)?.was && <Was>{[legMark(l)!.was!.mode, legMark(l)!.was!.route, legMark(l)!.was!.fare].filter(Boolean).join(' ・ ')}</Was>}
                        </span>
                        <span className="shrink-0 tabular-nums font-semibold">{l ? yen(legFare(l)) : '—'}</span>
                      </div>
                    ))}
                    <div className="pl-2 text-xs">{destination(o, si)}</div>
                  </Fragment>
                ))}
                {hasExtras(o) && (
                  <div className="flex items-start justify-between gap-2 border-t border-dashed border-warmgray-200 pt-1.5 text-xs">
                    <span className="min-w-0 text-warmgray-600">{en ? 'Other' : 'その他'}{o.note?.trim() && <span className="ml-1 text-warmgray-500">— {o.note}</span>}</span>
                    <span className="shrink-0 tabular-nums font-semibold">{yen(otherCost(o))}</span>
                  </div>
                )}
              </div>
            ))}
            <footer className="flex justify-end gap-4 bg-surface-100/70 px-3 py-1.5 text-[11px] text-warmgray-600 tabular-nums">
              <span>{en ? 'Transport' : '交通費'} {yen(t.days[di].transport)}</span>
              {settle && <span>{en ? 'Allowance' : '日当'} {yen(t.days[di].allowance)}</span>}
            </footer>
          </section>
        ))}
      </div>

      {diff && diff.removed.length > 0 && (
        <div className="rounded-xl border border-rose-200 bg-rose-50/50 px-3 py-2 text-xs">
          <p className="font-bold text-rose-700">{en ? 'Removed from the application' : '稟議から削除'}</p>
          <ul className="mt-1 space-y-0.5 text-rose-700">
            {diff.removed.map((r, i) => <li key={i} className="line-through decoration-rose-300">{en ? r.en : r.ja}</li>)}
          </ul>
        </div>
      )}

      <div className="flex items-baseline justify-end gap-3 pt-1">
        <span className="text-sm text-warmgray-500">{settle ? (en ? 'Settlement total' : '精算額合計') : (en ? 'Estimated total' : '申請額合計')}</span>
        <strong className={`text-xl tabular-nums ${settle ? 'text-teal-700' : 'text-ringo-600'}`}>{yen(t.grand)}</strong>
      </div>
    </div>
  );
}
